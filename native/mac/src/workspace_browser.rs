//! The browser in a thread's workspace (`Browser.ts` in the web app): its screen beside the chat,
//! and comments on parts of the page, which wait here and on this Mac until the agent gets them as
//! one message. To take the browser over is only in the web app.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Arc, Weak};
use std::time::Duration;

use rune::{Image, ImageCache, TextEdit, Tx};

use crate::app::{State, Update, now_ms, run_job, run_jobs, thread_on_show};
use crate::generated::contract::{
    BrowserComment, BrowserElement, BrowserFrame, BrowserPoint, BrowserState, GetBrowser, GetBrowserFrame,
    GetBrowserFramePayload, GetBrowserPayload, SendReview, SendReviewPayload, StartBrowser, StartBrowserPayload,
};
use crate::generated::num::Num;
use crate::integrations::error_text;
use crate::rpc::Client;

/// `MAX_BROWSER_COMMENTS` and `MAX_BROWSER_COMMENT`.
const MAX_COMMENTS: usize = 30;
pub const MAX_TEXT: usize = 4000;

const NO_ANSWER: &str = "The page did not say what is there. Try again.";

/// A picture of the page, with the size of the page.
pub struct Shot {
    pub image: Image,
    pub size: (f32, f32),
    pub url: String,
    pub title: String,
}

pub struct Pane {
    pub thread_id: String,
    /// None: the first answer has not come.
    pub state: Option<BrowserState>,
    pub shot: Option<Shot>,
    pub starting: bool,
    /// A press on the page picks an element for a comment.
    pub commenting: bool,
    /// Where the pointer is on the page, in page pixels.
    at: Option<(f64, f64)>,
    /// The element under the pointer.
    under: Option<BrowserElement>,
    /// The server looks for it. `moved`: the pointer went on after that.
    looking: bool,
    moved: bool,
    pub comments: Vec<BrowserComment>,
    /// The element whose comment box is open, and the text in the box.
    pub open: Option<(BrowserElement, TextEdit)>,
    pub sending: bool,
    /// The agent got the comments.
    pub sent: bool,
    pub notice: Option<String>,
    opened_at: u64,
    /// The job that reads the screen ends when this is gone.
    watched: Arc<()>,
}

/// What a job of the pane brought back.
pub enum News {
    State(BrowserState),
    Shot(Shot),
    Started(Result<BrowserState, String>),
    /// What is at a point. True: for a comment, and not only for the outline.
    Found(bool, Result<Option<BrowserElement>, String>),
    Sent(bool),
}

impl Pane {
    fn new(thread_id: String, comments: Vec<BrowserComment>) -> Self {
        Self {
            thread_id,
            state: None,
            shot: None,
            starting: false,
            commenting: !comments.is_empty(),
            at: None,
            under: None,
            looking: false,
            moved: false,
            comments,
            open: None,
            sending: false,
            sent: false,
            notice: None,
            opened_at: now_ms() as u64,
            watched: Arc::new(()),
        }
    }

    /// The comments that wait, with the one that is open and has words.
    pub fn waiting(&self) -> Vec<BrowserComment> {
        let mut all = self.comments.clone();
        let Some((element, text)) = &self.open else { return all };
        let text = text.text.trim().to_owned();
        if text.is_empty() {
            return all;
        }
        match all.iter_mut().find(|comment| comment.element.id == element.id) {
            Some(comment) => comment.text = text,
            None => all.push(BrowserComment { element: element.clone(), text }),
        }
        all
    }

    /// The element with an outline: the one with the open comment, else the one under the pointer.
    /// None once the browser went to another page.
    pub fn outlined(&self) -> Option<&BrowserElement> {
        let element = self.open.as_ref().map(|(element, _)| element).or(self.under.as_ref());
        element.filter(|element| self.commenting && self.shot.as_ref().is_some_and(|shot| shot.url == element.url))
    }

    fn save(&self) {
        let mut all = crate::config::read_browser_comments();
        if self.comments.is_empty() {
            all.remove(&self.thread_id);
        } else {
            all.insert(self.thread_id.clone(), self.comments.clone());
        }
        if let Err(e) = crate::config::write_browser_comments(&all) {
            eprintln!("Farstep: could not save the comments: {e}");
        }
    }

    /// The same for each try of the same comments, so that the agent does not get them twice.
    fn request_id(&self) -> String {
        let mut hasher = DefaultHasher::new();
        for comment in &self.comments {
            (&comment.element.id, &comment.text).hash(&mut hasher);
        }
        format!("mac-browser-{}-{:x}", self.opened_at, hasher.finish())
    }
}

/// The bytes of standard base64 text (`audio::base64` the other way).
fn from_base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut count) = (0u32, 0);
    for byte in text.trim_end_matches('=').bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        bits = bits << 6 | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
        }
    }
    Some(out)
}

/// Decodes a picture here, off the UI thread, so that the one before stays until it is ready.
fn shot_of(frame: BrowserFrame) -> Option<Shot> {
    let image = ImageCache::new(Arc::new(|| {})).load(from_base64(&frame.jpeg)?);
    image.wait().ok()?;
    let (width, height) = image.pixels().size();
    (width > 0 && height > 0).then(|| Shot {
        image,
        size: (width as f32, height as f32),
        url: frame.url,
        title: frame.title,
    })
}

fn state_of(client: &Client, thread_id: &str) -> Option<BrowserState> {
    client.call::<GetBrowser>(&GetBrowserPayload { thread_id: thread_id.to_owned(), at: None }).ok()
}

fn frame_of(client: &Client, thread_id: &str, after: f64) -> Option<BrowserFrame> {
    let payload = GetBrowserFramePayload { thread_id: thread_id.to_owned(), after: Num(after) };
    client.call::<GetBrowserFrame>(&payload).ok().flatten()
}

/// Puts the pane beside the chat on show.
fn put(s: &mut State) -> bool {
    let Some(thread_id) = thread_on_show(s) else { return false };
    crate::review::close(s);
    crate::page::close(s);
    let comments = crate::config::read_browser_comments().remove(&thread_id).unwrap_or_default();
    s.browser = Some(Box::new(Pane::new(thread_id, comments)));
    true
}

pub fn toggle(s: &mut State) {
    if s.browser.is_some() {
        close(s);
    } else if put(s) {
        watch(s);
    }
}

pub fn close(s: &mut State) {
    s.browser = None;
}

/// The pane with its first picture, and a comment on the element at `at`, for headless scenes.
pub fn show_now(s: &mut State, client: &Client) {
    if !put(s) {
        return;
    }
    let Some(pane) = &mut s.browser else { return };
    pane.state = state_of(client, &pane.thread_id);
    pane.shot = frame_of(client, &pane.thread_id, 0.0).and_then(shot_of);
}

/// Reads the screen while the pane is open. The server holds each request until the page changes.
fn watch(s: &mut State) {
    let Some(pane) = &mut s.browser else { return };
    // The job before this one ends, if there is one.
    pane.watched = Arc::new(());
    let (alive, thread_id): (Weak<()>, _) = (Arc::downgrade(&pane.watched), pane.thread_id.clone());
    run_jobs(s, move |client, send| {
        let mut seen = 0.0;
        while alive.strong_count() > 0 {
            let state = state_of(client, &thread_id);
            let running = state.as_ref().is_some_and(|state| state.running);
            if state.is_some_and(|state| !send(Update::Browser(News::State(state)))) {
                return;
            }
            while running && alive.strong_count() > 0 {
                let Some(frame) = frame_of(client, &thread_id, seen) else { break };
                if frame.seq.0 != seen {
                    seen = frame.seq.0;
                    if shot_of(frame).is_some_and(|shot| !send(Update::Browser(News::Shot(shot)))) {
                        return;
                    }
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

/// The screen loads again, so the answers to earlier jobs do not come.
pub fn read_again(s: &mut State) {
    if let Some(pane) = &mut s.browser {
        (pane.looking, pane.sending, pane.starting) = (false, false, false);
        watch(s);
    }
}

/// Starts the browser in a workspace that runs.
pub fn start(s: &mut State) {
    let Some(pane) = s.browser.as_mut().filter(|pane| !pane.starting) else { return };
    (pane.starting, pane.notice) = (true, None);
    let payload = StartBrowserPayload { thread_id: pane.thread_id.clone() };
    run_job(s, move |client| {
        let answer = client.call::<StartBrowser>(&payload);
        Update::Browser(News::Started(answer.map_err(|e| error_text(e, "The browser could not start."))))
    });
}

pub fn toggle_comments(s: &mut State) {
    let Some(pane) = &mut s.browser else { return };
    pane.commenting = !pane.commenting;
    (pane.under, pane.open, pane.notice, pane.sent) = (None, None, None, false);
}

/// Asks what is at the pointer.
fn look(s: &mut State, keep: bool) {
    let Some(pane) = &mut s.browser else { return };
    let Some((x, y)) = pane.at else { return };
    if !keep {
        // One question at a time for the outline. A press does not wait for it.
        pane.moved = pane.looking;
        if pane.looking {
            return;
        }
        pane.looking = true;
    }
    let at = Some(Some(BrowserPoint { x: Num(x), y: Num(y), keep }));
    let payload = GetBrowserPayload { thread_id: pane.thread_id.clone(), at };
    run_job(s, move |client| {
        let answer = match client.call::<GetBrowser>(&payload) {
            Ok(BrowserState { element: Some(element), .. }) => Ok(element),
            Ok(_) => Err("Update Farstep to comment on the page.".to_owned()),
            Err(e) => Err(error_text(e, NO_ANSWER)),
        };
        Update::Browser(News::Found(keep, answer))
    });
}

/// The pointer is at this part of the picture, from 0 to 1.
pub fn point(s: &mut State, (x, y): (f32, f32)) {
    let Some(pane) = s.browser.as_mut().filter(|pane| pane.commenting) else { return };
    let Some((width, height)) = pane.shot.as_ref().map(|shot| shot.size) else { return };
    let at = (f64::from(x * width).round(), f64::from(y * height).round());
    if pane.at != Some(at) {
        pane.at = Some(at);
        look(s, false);
    }
}

pub fn point_away(s: &mut State) {
    if let Some(pane) = &mut s.browser {
        (pane.under, pane.moved) = (None, false);
    }
}

/// Opens a comment on the element at the pointer.
pub fn pick(s: &mut State) {
    let Some(pane) = s.browser.as_mut().filter(|pane| pane.commenting) else { return };
    pane.sent = false;
    look(s, true);
}

pub fn edit(s: &mut State, tx: &mut Tx, comment: &BrowserComment) {
    let key = s.at("browser-comment");
    let Some(pane) = &mut s.browser else { return };
    pane.open = Some((comment.element.clone(), TextEdit::new(comment.text.clone())));
    tx.focus(key, false);
}

pub fn add_comment(s: &mut State) {
    let Some(pane) = &mut s.browser else { return };
    if pane.open.as_ref().is_none_or(|(_, text)| text.text.trim().is_empty()) {
        return;
    }
    pane.comments = pane.waiting();
    (pane.open, pane.under) = (None, None);
    pane.save();
}

pub fn remove_comment(s: &mut State, id: &str) {
    let Some(pane) = &mut s.browser else { return };
    pane.comments.retain(|comment| comment.element.id != id);
    pane.save();
}

pub fn send(s: &mut State) {
    let Some(pane) = s.browser.as_mut().filter(|pane| !pane.sending) else { return };
    let comments = pane.waiting();
    if comments.is_empty() {
        return;
    }
    if comments.len() > MAX_COMMENTS {
        pane.notice = Some(format!("Send at most {MAX_COMMENTS} comments at once."));
        return;
    }
    pane.comments = comments;
    (pane.open, pane.notice, pane.sending) = (None, None, true);
    pane.save();
    let payload = SendReviewPayload {
        thread_id: pane.thread_id.clone(),
        request_id: pane.request_id(),
        comments: Vec::new(),
        note: String::new(),
        repository: None,
        change: None,
        page: Some(Some(pane.comments.clone())),
    };
    run_job(s, move |client| Update::Browser(News::Sent(client.call::<SendReview>(&payload).is_ok())));
}

/// Applies what a job of the pane on show brought back.
pub fn take(s: &mut State, tx: &mut Tx, news: News) {
    let key = s.at("browser-comment");
    let Some(pane) = &mut s.browser else { return };
    match news {
        News::State(state) => {
            if !state.running {
                pane.shot = None;
            }
            pane.state = Some(state);
        }
        News::Shot(shot) => pane.shot = Some(shot),
        News::Started(answer) => {
            pane.starting = false;
            match answer {
                Ok(state) => {
                    pane.notice = (!state.running).then(|| state.reason.clone());
                    pane.state = Some(state);
                    watch(s);
                }
                Err(reason) => pane.notice = Some(reason),
            }
        }
        News::Found(true, Ok(Some(element))) if pane.commenting => {
            // A press on another element keeps what was written on the one before.
            pane.comments = pane.waiting();
            (pane.open, pane.notice) = (Some((element, TextEdit::default())), None);
            pane.save();
            tx.focus(key, false);
        }
        News::Found(true, Ok(_)) => {}
        News::Found(true, Err(reason)) => pane.notice = Some(reason),
        News::Found(false, answer) => {
            pane.looking = false;
            match answer {
                Ok(element) => pane.under = element,
                Err(reason) => {
                    (pane.under, pane.notice, pane.moved) = (None, Some(reason), false);
                }
            }
            if std::mem::take(&mut pane.moved) {
                look(s, false);
            }
        }
        News::Sent(true) => {
            pane.comments.clear();
            (pane.sending, pane.commenting, pane.sent, pane.under) = (false, false, true, None);
            pane.save();
        }
        News::Sent(false) => {
            (pane.sending, pane.notice) = (false, Some("The comments were not sent. Try again.".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_comes_back() {
        for bytes in [&b""[..], b"a", b"ab", b"abc", &[0, 255, 254, 62, 63]] {
            assert_eq!(from_base64(&crate::audio::base64(bytes)).as_deref(), Some(bytes));
        }
        assert_eq!(from_base64("a b"), None);
    }

    #[test]
    fn the_open_comment_waits_with_the_others_once() {
        let element = |id: &str| BrowserElement {
            id: id.into(),
            url: String::new(),
            label: String::new(),
            selector: String::new(),
            source: None,
            x: Num(0.0),
            y: Num(0.0),
            width: Num(1.0),
            height: Num(1.0),
            page_width: Num(1.0),
            page_height: Num(1.0),
        };
        let mut pane = Pane::new("t".into(), vec![BrowserComment { element: element("a"), text: "old".into() }]);
        let words = |pane: &Pane| pane.waiting().into_iter().map(|comment| comment.text).collect::<Vec<_>>();
        pane.open = Some((element("a"), TextEdit::new("new ".to_owned())));
        assert_eq!(words(&pane), ["new"]);
        pane.open = Some((element("b"), TextEdit::new("more".to_owned())));
        assert_eq!(words(&pane), ["old", "more"]);
        pane.open = Some((element("b"), TextEdit::new("  ".to_owned())));
        assert_eq!(words(&pane), ["old"]);
    }
}
