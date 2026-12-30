//! Messages on their way to the server. Each shows at once at the end of its chat, until the server
//! sends it back: in the transcript, or with those that wait for the agent (`sendingMessages` in
//! `ThreadPage.ts`). The first message of a new conversation is in `first.rs`.

use std::cell::RefCell;
use std::sync::mpsc::TryRecvError;
use std::time::Duration;

use rune::Tx;

use crate::app::{
    Inbox, Route, State, Update, deliver, entry_id, now_ms, put_back, request_id, run_jobs, thread_on_show,
};
use crate::files::Staged;
use crate::folders::{self, Chosen};
use crate::generated::contract::{Attachment, Entry};
use crate::generated::num::Num;
use crate::preview::staged_key;
use crate::replies::Answering;

#[derive(Clone)]
pub struct Sending {
    pub thread_id: String,
    pub request_id: String,
    pub text: String,
    /// The files as they show here, and those of them that are still only on this Mac.
    pub attachments: Vec<Attachment>,
    pub files: Vec<Staged>,
    pub answering: Option<Answering>,
    /// It starts a thread in this folder on this Mac.
    pub folder: Option<Chosen>,
    /// The newest entry of the chat when it was sent.
    after: u64,
    /// The server has it.
    delivered: bool,
}

/// What the job that sends a message brought back.
pub enum News {
    /// It goes out only now: the message that it takes the place of had to go first.
    Started(Box<Sending>),
    Delivered,
    /// The thread of the project that it started.
    Began(Route, Route),
    /// Why not, and the chat that gets its text back.
    Failed(Route, String),
}

impl Sending {
    pub fn new(s: &State, thread_id: String, text: String) -> Self {
        let after = s.data.entries.iter().filter_map(number).max().unwrap_or_default();
        Self {
            thread_id,
            request_id: request_id(),
            text,
            attachments: Vec::new(),
            files: Vec::new(),
            answering: None,
            folder: None,
            after,
            delivered: false,
        }
    }

    /// Whether `entry` is this message. A server from before the id of a message leaves it out:
    /// there the same words, sent later, are the message.
    fn is(&self, entry: &Entry) -> bool {
        let Entry::User { text, request_id, .. } = entry else { return false };
        match request_id {
            Some(id) => *id == self.request_id,
            None => self.delivered && *text == self.text && number(entry).is_some_and(|id| id > self.after),
        }
    }
}

fn number(entry: &Entry) -> Option<u64> {
    entry_id(entry).parse().ok()
}

/// Shows the message and sends it.
pub fn start(
    s: &mut State,
    project_id: String,
    thread_id: String,
    text: String,
    files: Vec<Staged>,
    answering: Option<Answering>,
    folder: Option<Chosen>,
) {
    let mut message = Sending::new(s, thread_id, text);
    message.attachments = files
        .iter()
        .map(|file| Attachment {
            path: staged_key(file),
            name: file.name.clone(),
            content_type: file.content_type.clone(),
            size: Num(file.size as f64),
        })
        .collect();
    message.files = files;
    message.answering = answering;
    message.folder = folder;
    // Their pictures are here already, and storage does not have them under these names.
    s.thumbs_asked.extend(message.files.iter().map(staged_key));
    s.sending.push(message.clone());
    s.now = now_ms();
    let route = s.route.clone();
    run_jobs(s, move |client, send| {
        let Sending { thread_id, request_id, text, files, answering, folder, .. } = message;
        if let Some(folder) = folder {
            let began = folders::start(client, &folder, &project_id, &thread_id, &request_id, &text, &files);
            let news = match began {
                Ok(thread) => News::Began(route, Route::Thread(project_id, thread)),
                Err(reason) => News::Failed(route, reason),
            };
            send(Update::Sending(request_id, news));
            return;
        }
        let sent = deliver(client, &project_id, thread_id, request_id.clone(), &text, &files, answering.as_ref());
        send(Update::Sending(request_id, self::sent(route, sent)));
    });
}

pub fn sent(route: Route, result: Result<(), String>) -> News {
    result.map_or_else(|reason| News::Failed(route, reason), |()| News::Delivered)
}

/// Applies what the job brought back, whatever is on show now.
pub fn take(s: &mut State, id: &str, news: News) {
    if let News::Started(message) = news {
        s.sending.push(*message);
        return;
    }
    // The transcript can have it before the job says so.
    let Some(index) = s.sending.iter().position(|message| message.request_id == id) else { return };
    let (route, reason) = match news {
        News::Failed(route, reason) => (route, reason),
        News::Began(from, to) => {
            s.sending.remove(index);
            if s.route == from {
                crate::beside::go(s, to);
            }
            return;
        }
        News::Started(_) | News::Delivered => {
            s.sending[index].delivered = true;
            return;
        }
    };
    let Sending { text, files, answering, folder, .. } = s.sending.remove(index);
    folders::put_back(s, &route, folder);
    if route == s.route {
        put_back(s, reason, text, files, answering);
    } else {
        crate::drafts::keep(s, &route, text, files, answering);
    }
}

/// What a side or a window sent and does not know the end of when it closes.
struct Closed {
    /// `Deployment::id`.
    deployment: Option<String>,
    sending: Vec<Sending>,
    inboxes: Vec<Inbox>,
}

thread_local! {
    static CLOSED: RefCell<Vec<Closed>> = const { RefCell::new(Vec::new()) };
}

/// How often the results for closed windows are looked at: their jobs wake no window.
const LOOK: Duration = Duration::from_millis(500);

/// The side or the window `s` closes. The messages on their way go to the next one that shows their
/// thread (`adopt`), or back to its draft when they are not sent (`poll_closed`).
pub fn leave(s: &mut State, deployment: Option<String>) {
    let sending = std::mem::take(&mut s.sending).into_iter().filter(|message| !message.delivered).collect();
    let mut inboxes = std::mem::take(&mut s.left);
    inboxes.push(s.live.give_inbox());
    CLOSED.with_borrow_mut(|closed| closed.push(Closed { deployment, sending, inboxes }));
}

/// The person signed out: nothing of it is kept.
pub fn forget_closed() {
    CLOSED.take();
}

/// Whether a message of a closed side or window is on its way.
pub fn any_closed() -> bool {
    CLOSED.with_borrow(|closed| closed.iter().any(|one| !one.sending.is_empty()))
}

/// The news about messages in `inbox`. The rest was for the page that closed. Returns whether more
/// can come.
fn read(inbox: &Inbox, news: &mut Vec<(String, News)>) -> bool {
    loop {
        match inbox.try_recv() {
            Ok((_, Update::Sending(id, one))) => news.push((id, one)),
            Ok(_) => {}
            Err(end) => return end == TryRecvError::Empty,
        }
    }
}

/// Takes over the messages of the thread on show that a closed side or window sent.
fn adopt(s: &mut State) {
    if !any_closed() {
        return;
    }
    let Some(shown) = thread_on_show(s) else { return };
    let here = crate::config::read().here.id;
    CLOSED.with_borrow_mut(|closed| {
        let is_shown =
            |one: &Closed| one.deployment == here && one.sending.iter().any(|message| message.thread_id == shown);
        while let Some(index) = closed.iter().position(is_shown) {
            let one = closed.remove(index);
            s.sending.extend(one.sending);
            s.left.extend(one.inboxes);
        }
    });
}

/// Each poll of a side or a window: the results for what it took over.
pub fn poll_left(s: &mut State) -> bool {
    adopt(s);
    let mut news = Vec::new();
    s.left.retain(|inbox| read(inbox, &mut news));
    let changed = !news.is_empty();
    for (id, one) in news {
        take(s, &id, one);
    }
    changed
}

/// Each poll of the main window, after its sides: the results for threads that are not on show.
pub fn poll_closed(s: &mut State, tx: &mut Tx) -> bool {
    if s.alone.is_some() || CLOSED.with_borrow(Vec::is_empty) {
        return false;
    }
    let here = crate::config::read().here.id;
    let mut lost = Vec::new();
    CLOSED.with_borrow_mut(|closed| {
        closed.retain_mut(|one| {
            // The drafts of another deployment are not here now.
            if one.deployment != here {
                return true;
            }
            let mut news = Vec::new();
            one.inboxes.retain(|inbox| read(inbox, &mut news));
            for (id, news) in news {
                if let News::Started(message) = news {
                    one.sending.push(*message);
                    continue;
                }
                let Some(index) = one.sending.iter().position(|message| message.request_id == id) else { continue };
                let message = one.sending.remove(index);
                if let News::Failed(route, _) = news {
                    lost.push((route, message));
                }
            }
            !one.inboxes.is_empty()
        });
    });
    if any_closed() {
        tx.wake_after(LOOK);
    }
    let changed = !lost.is_empty();
    for (route, Sending { text, files, answering, folder, .. }) in lost {
        folders::put_back(s, &route, folder);
        crate::drafts::keep(s, &route, text, files, answering);
    }
    changed
}

/// Drops the messages that the server has sent back. Runs after each change of the data.
pub fn settle(s: &mut State) {
    if s.sending.is_empty() {
        return;
    }
    let shown = thread_on_show(s);
    let State { sending, data, thumbs, thumbs_asked, .. } = s;
    let waiting = data.thread.as_ref().and_then(|thread| thread.waiting.as_deref()).unwrap_or_default();
    sending.retain(|message| {
        // A chat that opens again gets it from the server.
        if shown.as_ref() != Some(&message.thread_id) {
            return !message.delivered;
        }
        let stored = data.entries.iter().rev().find(|entry| message.is(entry)).map(|entry| match entry {
            Entry::User { attachments, .. } => attachments.as_deref().unwrap_or_default(),
            _ => &[],
        });
        let queued = || waiting.iter().find(|one| one.request_id == message.request_id).map(|one| &one.attachments[..]);
        let Some(attachments) = stored.or_else(queued) else { return true };
        // The same pictures under their names in storage: they do not load again.
        for (here, there) in message.attachments.iter().zip(attachments) {
            if let Some(image) = thumbs.get(&here.path).cloned() {
                thumbs_asked.insert(there.path.clone());
                thumbs.insert(there.path.clone(), image);
            }
        }
        false
    });
}

/// The messages of the chat on show that the server has not sent back.
pub fn on_show(s: &State) -> Vec<&Sending> {
    let shown = thread_on_show(s);
    s.sending.iter().filter(|message| Some(&message.thread_id) == shown.as_ref()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(id: &str, text: &str, request_id: Option<&str>) -> Entry {
        let mut entry = json!({ "_tag": "User", "id": id, "at": 1, "text": text });
        if let Some(request_id) = request_id {
            entry["requestId"] = json!(request_id);
        }
        serde_json::from_value(entry).unwrap()
    }

    #[test]
    fn a_sent_message_shows_once_and_is_never_lost() {
        let route = Route::Thread("p".into(), "t".into());
        let mut s = State { route: route.clone(), ..State::default() };
        s.data.entries = vec![entry("1", "Go on", None)];
        let message = Sending::new(&s, "t".into(), "Go on".into());
        let id = message.request_id.clone();
        s.sending.push(message.clone());

        // The same words from before are another message, also once the server has this one.
        take(&mut s, &id, News::Delivered);
        settle(&mut s);
        assert_eq!(on_show(&s).len(), 1);
        s.data.entries.push(entry("2", "Go on", Some(&id)));
        settle(&mut s);
        assert!(s.sending.is_empty());

        // A server from before the id sends the words alone.
        s.data.entries.truncate(1);
        s.sending.push(Sending { delivered: true, ..message.clone() });
        s.data.entries.push(entry("2", "Go on", None));
        settle(&mut s);
        assert!(s.sending.is_empty());

        // One that was not sent goes back to the message box.
        s.sending.push(message);
        s.set_draft("now".into());
        take(&mut s, &id, News::Failed(route, "Not sent.".into()));
        assert_eq!((s.draft.text.as_str(), s.sending.len()), ("Go on\n\nnow", 0));
    }

    #[test]
    fn a_message_that_fails_after_its_side_closed_is_not_lost() {
        let route = Route::Thread("p".into(), "closed".into());
        let page = || State { route: Route::Project("p".into()), ..State::default() };
        let close_while_sending = |s: &mut State| {
            let mut side = State { right: true, route: route.clone(), ..State::default() };
            let message = Sending::new(&side, "closed".into(), "Go on".into());
            let id = message.request_id.clone();
            side.sending.push(message);
            side.live.tell(Update::Sending(id, News::Failed(route.clone(), "Not sent.".into())));
            s.beside = Some(Box::new(side));
            crate::beside::close(s);
        };

        // The thread opens again before the news comes: it says so there.
        let mut s = page();
        close_while_sending(&mut s);
        let mut again = State { route: route.clone(), ..State::default() };
        poll_left(&mut again);
        assert_eq!((again.draft.text.as_str(), again.send_error.as_deref()), ("Go on", Some("Not sent.")));

        // It stays closed: the text waits in its draft.
        close_while_sending(&mut s);
        poll_closed(&mut s, &mut Tx::default());
        crate::drafts::swap(&mut s, &route);
        assert_eq!(s.draft.text, "Go on");
    }
}
