//! Documents of agents in the page panel (`Document.ts` in the web app): the text, the comments on
//! it, and the person's own edits, which are Markdown here. An edit that is not saved stays on this
//! Mac in `documents.json`.

use rune::{TextEdit, Tx};
use serde::{Deserialize, Serialize};

use crate::app::{State, Update, now_ms, run_job};
use crate::generated::contract::{
    ArtifactFormat, ArtifactView, ChangeDocumentComment, ChangeDocumentCommentPayload, CommentChange, CommentChangeV0,
    CommentChangeV0Op, CommentChangeV1, CommentChangeV1Op, CommentChangeV2, CommentChangeV2Op, CommentChangeV3,
    CommentChangeV3Op, DocumentComment, ListDocumentComments, ListDocumentCommentsPayload, SaveDocument,
    SaveDocumentPayload, SaveDocumentSuccess, SendDocumentComments, SendDocumentCommentsPayload,
};
use crate::generated::num::Num;
use crate::integrations::error_text;
use crate::rpc::Client;

/// `COMMENT_TEXT_LIMIT`.
pub const TEXT_LIMIT: usize = 4000;
/// `COMMENT_QUOTE_LIMIT`, in UTF-16 units as in JavaScript.
const QUOTE_LIMIT: usize = 400;
/// How often a change of the text is written to the disk while the person types.
const KEEP_MS: f64 = 1000.0;

/// What a comment that the person writes is about.
#[derive(Debug, Clone, PartialEq)]
pub enum About {
    /// This part of the text, by its place, and the passage that names it.
    Part(usize, String, usize),
    Whole,
    /// An answer to this comment.
    Comment(String),
}

/// The text while the person edits it, and the version they started from.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    pub markdown: String,
    pub base: f64,
}

pub struct Edit {
    pub text: TextEdit,
    pub base: f64,
}

/// What the panel holds of the document on show.
#[derive(Default)]
pub struct Pane {
    /// `None`: not read yet.
    pub comments: Option<Vec<DocumentComment>>,
    pub writing: Option<(About, TextEdit)>,
    pub edit: Option<Edit>,
    /// The resolved comments show too.
    pub resolved: bool,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
    /// How many changes were made: a list that was read before one is old.
    pub changes: u64,
    restored: bool,
    kept_at: f64,
}

/// What a job of the panel brought back.
pub enum News {
    /// The comments after a change. `true`: it was what the person wrote in the box.
    Comments(Result<Vec<DocumentComment>, String>, bool),
    /// The text that was saved, unless somebody saved another version in the meantime.
    Saved(String, Result<Box<SaveDocumentSuccess>, String>),
}

/// The text of a document. A page has none.
pub fn text_of(view: &ArtifactView) -> Option<&str> {
    let is_document = view.summary.format == Some(ArtifactFormat::Markdown);
    view.current.markdown.as_deref().filter(|_| is_document)
}

pub fn read_comments(client: &Client, project_id: &str, artifact_id: &str) -> Option<Vec<DocumentComment>> {
    let payload =
        ListDocumentCommentsPayload { project_id: project_id.to_owned(), artifact_id: artifact_id.to_owned() };
    client.call::<ListDocumentComments>(&payload).ok()
}

/// The comments that the next message to the agent takes along (`waitingComments`).
pub fn waiting(comments: &[DocumentComment]) -> usize {
    comments.iter().filter(|comment| comment.waiting && !comment.resolved).count()
}

fn same_text(one: &str, other: &str) -> bool {
    one.trim_end() == other.trim_end()
}

impl Edit {
    /// Starts at the top of the text, where the person reads from.
    fn new(markdown: String, base: f64) -> Self {
        let mut text = TextEdit::new(markdown);
        (text.anchor, text.focus) = (0, 0);
        Self { text, base }
    }

    pub fn is_changed(&self, saved: &str) -> bool {
        !same_text(&self.text.text, saved)
    }

    /// Somebody saved a version after the one that the person started from.
    pub fn is_behind(&self, view: &ArtifactView) -> bool {
        view.current.version.0 > self.base
    }
}

/* ---------- Passages ---------- */

/// Where a passage starts, each time that it is there.
fn starts_of(text: &str, quote: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut from = 0;
    while let Some(found) = text[from..].find(quote) {
        starts.push(from + found);
        from += found + quote.chars().next().map_or(1, char::len_utf8);
    }
    starts
}

/// The whole text on one line, and where each part starts in it.
fn flat(parts: &[String]) -> (String, Vec<usize>) {
    let mut text = String::new();
    let mut starts = Vec::new();
    for part in parts {
        if !text.is_empty() && !part.is_empty() {
            text.push(' ');
        }
        starts.push(text.len());
        text.push_str(part);
    }
    (text, starts)
}

/// A part of the document as a comment names it (`passageAt`): its words, and which one it is of
/// those that are the same.
pub fn passage(parts: &[String], index: usize) -> Option<(String, usize)> {
    let mut units = 0;
    let fits = |letter: &char| {
        units += letter.len_utf16();
        units <= QUOTE_LIMIT
    };
    let quote = parts.get(index)?.chars().take_while(fits).collect::<String>().trim().to_owned();
    if quote.is_empty() {
        return None;
    }
    let (text, starts) = flat(parts);
    let nth = starts_of(&text, &quote).iter().position(|start| *start == starts[index]).unwrap_or(0);
    Some((quote, nth))
}

/// The part that holds the start of a comment's passage, and which one it is in that part
/// (`findPassages`). `None`: the text does not have it any more.
pub fn place_of(parts: &[String], comment: &DocumentComment) -> Option<(usize, usize)> {
    if comment.quote.is_empty() {
        return None;
    }
    let (text, starts) = flat(parts);
    let found = starts_of(&text, &comment.quote);
    let start = *found.get(comment.nth.0 as usize).or(found.last())?;
    let part = starts.iter().rposition(|at| *at <= start)?;
    Some((part, found.iter().filter(|at| **at >= starts[part] && **at < start).count()))
}

/* ---------- Edits that are not saved ---------- */

fn key(project_id: &str, artifact_id: &str) -> String {
    format!("{project_id}:{artifact_id}")
}

impl Pane {
    /// Opens the edit that an earlier run or an earlier look at this document left.
    pub fn restore(&mut self, view: &ArtifactView) {
        let Some(saved) = text_of(view).filter(|_| !self.restored) else { return };
        self.restored = true;
        let draft = crate::config::read_documents().remove(&key(&view.summary.project_id, &view.summary.id));
        if let Some(draft) = draft.filter(|draft| !same_text(&draft.markdown, saved)) {
            self.edit = Some(Edit::new(draft.markdown, draft.base));
        }
    }

    /// Writes the edit to the disk, or takes it away there.
    fn keep(&self, view: &ArtifactView) {
        let Some(saved) = text_of(view).filter(|_| self.restored) else { return };
        let edit = self.edit.as_ref().filter(|edit| edit.is_changed(saved));
        let now = edit.map(|edit| Draft { markdown: edit.text.text.clone(), base: edit.base });
        let mut all = crate::config::read_documents();
        let key = key(&view.summary.project_id, &view.summary.id);
        if all.get(&key) == now.as_ref() {
            return;
        }
        match now {
            Some(draft) => drop(all.insert(key, draft)),
            None => drop(all.remove(&key)),
        }
        if let Err(e) = crate::config::write_documents(&all) {
            eprintln!("Farstep: could not keep the document's text: {e}");
        }
    }

    /// `keep` while the person types, now and then.
    pub fn keep_sometimes(&mut self, view: &ArtifactView, tx: &mut Tx) {
        if self.edit.is_none() {
            return;
        }
        if now_ms() - self.kept_at >= KEEP_MS {
            self.kept_at = now_ms();
            self.keep(view);
        }
        tx.wake_after(std::time::Duration::from_millis(KEEP_MS as u64));
    }
}

/* ---------- What the person does ---------- */

/// The document on show and its panel.
fn on_show(s: &mut State) -> Option<(&mut ArtifactView, &mut Pane)> {
    let frame = s.page.frame.as_mut()?;
    Some((frame.view.as_mut()?.as_mut()?, &mut frame.document))
}

/// The box that the person types a comment in.
pub fn typed(s: &mut State) -> &mut TextEdit {
    let writing = s.page.frame.as_mut().and_then(|frame| frame.document.writing.as_mut());
    writing.map_or(&mut s.unused_edit, |(_, text)| text)
}

/// The field that the person edits the Markdown in.
pub fn edited(s: &mut State) -> &mut TextEdit {
    let edit = s.page.frame.as_mut().and_then(|frame| frame.document.edit.as_mut());
    edit.map_or(&mut s.unused_edit, |edit| &mut edit.text)
}

pub fn write(s: &mut State, tx: &mut Tx, about: About) {
    let Some((_, pane)) = on_show(s) else { return };
    pane.writing = Some((about, TextEdit::default()));
    pane.notice = None;
    tx.focus("doc-comment", false);
}

pub fn stop_writing(s: &mut State) {
    if let Some((_, pane)) = on_show(s) {
        pane.writing = None;
    }
}

pub fn toggle_resolved(s: &mut State) {
    if let Some((_, pane)) = on_show(s) {
        pane.resolved = !pane.resolved;
    }
}

pub fn edit(s: &mut State, tx: &mut Tx) {
    let Some((view, pane)) = on_show(s) else { return };
    let Some(text) = text_of(view).map(str::to_owned) else { return };
    pane.notice = None;
    pane.edit = Some(Edit::new(text, view.current.version.0));
    tx.focus("doc-markdown", false);
}

/// Drops the edit: the text is the newest version again.
pub fn stop_editing(s: &mut State) {
    let Some((view, pane)) = on_show(s) else { return };
    pane.edit = None;
    pane.notice = None;
    pane.keep(view);
}

/// Runs one change at a time. Its news come back only while this document is on show.
fn run(s: &mut State, job: impl FnOnce(&Client, String, String) -> News + Send + 'static) {
    let Some((view, pane)) = on_show(s).filter(|(_, pane)| !pane.busy) else { return };
    let (project_id, artifact_id) = (view.summary.project_id.clone(), view.summary.id.clone());
    pane.busy = true;
    pane.notice = None;
    pane.changes += 1;
    run_job(s, move |client| {
        let news = job(client, project_id, artifact_id.clone());
        Update::Document(artifact_id, news)
    });
}

fn change(s: &mut State, change: CommentChange, written: bool) {
    run(s, move |client, project_id, artifact_id| {
        let payload = ChangeDocumentCommentPayload { project_id, artifact_id, change };
        let done = client.call::<ChangeDocumentComment>(&payload);
        News::Comments(done.map_err(|e| error_text(e, "The comment was not saved. Try again.")), written)
    });
}

/// Adds the comment or the answer in the box.
pub fn submit(s: &mut State) {
    let Some((view, pane)) = on_show(s) else { return };
    let Some((about, text)) = &pane.writing else { return };
    let text = text.text.trim().to_owned();
    if text.is_empty() {
        return;
    }
    let add = |quote: String, nth: usize, text: String| {
        CommentChange::V0(CommentChangeV0 {
            op: CommentChangeV0Op::Add,
            quote,
            nth: Num(nth as f64),
            text,
            version: view.current.version,
        })
    };
    let made = match about.clone() {
        About::Part(_, quote, nth) => add(quote, nth, text),
        About::Whole => add(String::new(), 0, text),
        About::Comment(id) => CommentChange::V1(CommentChangeV1 { op: CommentChangeV1Op::Reply, id, text }),
    };
    change(s, made, true);
}

pub fn resolve(s: &mut State, id: String, resolved: bool) {
    change(s, CommentChange::V2(CommentChangeV2 { op: CommentChangeV2Op::Resolve, id, resolved }), false);
}

pub fn delete(s: &mut State, id: String) {
    change(s, CommentChange::V3(CommentChangeV3 { op: CommentChangeV3Op::Delete, id }), false);
}

/// Gives the comments that wait to the agent, as one message.
pub fn send(s: &mut State) {
    run(s, |client, project_id, artifact_id| {
        let request_id = format!("mac-document-{artifact_id}-{}", now_ms() as u64);
        let done =
            client.call::<SendDocumentComments>(&SendDocumentCommentsPayload { project_id, artifact_id, request_id });
        News::Comments(done.map_err(|e| error_text(e, "The comments were not sent. Try again.")), false)
    });
}

/// Saves the text over the newest version that the panel shows.
pub fn save(s: &mut State) {
    let Some((view, pane)) = on_show(s) else { return };
    let Some(edit) = &pane.edit else { return };
    let (markdown, base) = (edit.text.text.clone(), view.current.version);
    if text_of(view).is_some_and(|saved| !edit.is_changed(saved)) {
        stop_editing(s);
        return;
    }
    run(s, move |client, project_id, artifact_id| {
        let payload = SaveDocumentPayload { project_id, artifact_id, markdown: markdown.clone(), base };
        let done = client.call::<SaveDocument>(&payload).map(Box::new);
        News::Saved(markdown, done.map_err(|e| error_text(e, "Your changes were not saved. Try again.")))
    });
}

/// Applies what a job brought back, when its document is still on show.
pub fn take(s: &mut State, artifact_id: &str, news: News) {
    let Some((view, pane)) = on_show(s).filter(|(view, _)| view.summary.id == artifact_id) else { return };
    pane.busy = false;
    pane.changes += 1;
    match news {
        News::Comments(Ok(now), written) => {
            pane.comments = Some(now);
            if written {
                pane.writing = None;
            }
        }
        News::Saved(text, Ok(done)) if done.saved => {
            view.current.version = done.summary.version;
            view.current.at = done.summary.updated_at;
            view.current.markdown = Some(text);
            view.summary = done.summary;
            pane.edit = None;
            pane.keep(view);
        }
        // An agent saved in the same moment. The panel reads that version, and then says so.
        News::Saved(..) if matches!(&news, News::Saved(_, Ok(_))) => crate::page::read_again(s),
        News::Comments(Err(reason), _) | News::Saved(_, Err(reason)) => pane.notice = Some(reason),
        News::Saved(..) => {}
    }
}

/// Writes the edit of the document on show, before the app or the page goes.
pub fn keep(s: &State) {
    if let Some(frame) = &s.page.frame
        && let Some(Some(view)) = &frame.view
    {
        frame.document.keep(view);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::prose::parts;

    const TEXT: &str = "# Plan\n\nUse a **local\nqueue**.\n\n| A | B |\n| - | - |\n| 1 week | 1 week |\n\n- [x] Done `now`\n- Next\n\nNext\n";

    fn texts() -> Vec<String> {
        parts(TEXT).iter().map(|part| part.text()).collect()
    }

    fn comment(quote: &str, nth: f64) -> DocumentComment {
        serde_json::from_value(serde_json::json!({
            "id": "c", "quote": quote, "nth": nth, "text": "Why?", "version": 1, "at": 0,
            "replies": [], "waiting": true, "resolved": false,
        }))
        .unwrap()
    }

    #[test]
    fn a_comment_names_a_part_by_the_words_that_the_web_app_reads() {
        let texts = texts();
        assert_eq!(texts, ["Plan", "Use a local queue.", "A B 1 week 1 week", "Done now", "Next", "Next"]);
        assert_eq!(passage(&texts, 1), Some(("Use a local queue.".into(), 0)));
        assert_eq!(passage(&texts, 5), Some(("Next".into(), 1)));
    }

    #[test]
    fn a_passage_is_found_again_or_not_at_all() {
        let texts = texts();
        assert_eq!(place_of(&texts, &comment("Next", 1.0)), Some((5, 0)));
        assert_eq!(place_of(&texts, &comment("1 week", 1.0)), Some((2, 1)));
        // One of two went away: the last one that is there counts.
        assert_eq!(place_of(&texts, &comment("Next", 4.0)), Some((5, 0)));
        assert_eq!(place_of(&texts, &comment("Gone", 0.0)), None);
        assert_eq!(place_of(&texts, &comment("", 0.0)), None);
    }
}
