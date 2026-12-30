//! Documents of agents in the page panel (`Document.ts` in the web app): the text, which the person
//! edits in place (`doc_text.rs`), and the comments on it. An edit that is not saved stays on this
//! Mac in `documents.json`.

use std::cell::RefCell;
use std::hash::{DefaultHasher, Hasher};
use std::rc::Rc;

use rune::{Block, Mark, TextEdit, Tx};
use serde::{Deserialize, Serialize};

use crate::app::{State, Update, now_ms, run_job};
use crate::doc_text::{self, At, Doc};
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
/// How often a change of the text is written to the disk while the person types.
const KEEP_MS: f64 = 1000.0;

/// What a comment that the person writes is about.
#[derive(Debug, Clone, PartialEq)]
pub enum About {
    /// These words of the text, and which ones they are of those that are the same.
    Passage(String, usize),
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

/// The text on show, with what the person changed in it.
pub struct Edit {
    pub doc: Doc,
    /// The version that the text started from, and its Markdown.
    base: f64,
    saved: Option<String>,
    /// The field that the person is in, or was in last: the bar works on it.
    pub at: At,
    /// The address of a link while the person writes it.
    pub link: Option<TextEdit>,
    /// The Markdown of the fields as they are, by a number for what they hold.
    markdown: RefCell<(u64, Rc<str>)>,
}

/// What the panel holds of the document on show.
#[derive(Default)]
pub struct Pane {
    /// `None`: not read yet.
    pub comments: Option<Vec<DocumentComment>>,
    pub writing: Option<(About, TextEdit)>,
    /// `None`: the document is not read yet.
    pub edit: Option<Edit>,
    /// The resolved comments show too.
    pub resolved: bool,
    /// The text shows with no comments and no marks.
    pub hidden: bool,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
    /// How many changes were made: a list that was read before one is old.
    pub changes: u64,
    kept_at: f64,
}

/// What a job of the panel brought back.
pub enum News {
    /// The comments after a change, and what the person wrote in the box for it.
    Comments(Result<Vec<DocumentComment>, String>, Option<(About, String)>),
    /// The text that was saved, unless somebody saved another version in the meantime. `true`: the
    /// comments go to the agent next.
    Saved(String, Result<Box<SaveDocumentSuccess>, String>, bool),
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
    fn new(markdown: &str, base: f64, saved: Option<String>) -> Self {
        let empty = RefCell::new((0, Rc::from("")));
        Self { doc: Doc::read(markdown), base, saved, at: At::Body, link: None, markdown: empty }
    }

    /// The text as Markdown. It is written again only when a field changed.
    pub fn markdown(&self) -> Rc<str> {
        let mut hasher = DefaultHasher::new();
        self.doc.hash_fields(&mut hasher);
        let now = hasher.finish();
        let mut last = self.markdown.borrow_mut();
        if last.0 != now || last.1.is_empty() {
            *last = (now, self.doc.markdown().into());
        }
        last.1.clone()
    }

    pub fn is_changed(&self) -> bool {
        self.saved.as_ref().is_none_or(|saved| !same_text(&self.markdown(), saved))
    }

    /// Somebody saved a version after the one that the person started from.
    pub fn is_behind(&self, view: &ArtifactView) -> bool {
        view.current.version.0 > self.base
    }

    pub fn field(&self) -> &TextEdit {
        self.doc.field(self.at).unwrap_or(&self.doc.body)
    }

    fn field_mut(&mut self) -> &mut TextEdit {
        if self.doc.field(self.at).is_none() {
            self.at = At::Body;
        }
        let at = self.at;
        self.doc.field_mut(at).expect("the text is always there")
    }

    /// The selected words, as a comment names them.
    pub fn passage(&self) -> Option<(String, usize)> {
        let (from, to) = self.field().range();
        if from == to { None } else { self.doc.flat().passage(self.at, from..to) }
    }
}

/* ---------- Edits that are not saved ---------- */

fn key(project_id: &str, artifact_id: &str) -> String {
    format!("{project_id}:{artifact_id}")
}

fn hidden_key(view: &ArtifactView) -> String {
    format!("document:{}", key(&view.summary.project_id, &view.summary.id))
}

impl Pane {
    /// Shows the text with its comments or without them, also the next time.
    fn hide(&mut self, view: &ArtifactView, hidden: bool) {
        if self.hidden != hidden {
            self.hidden = hidden;
            crate::config::hide_comments(hidden_key(view), hidden);
        }
    }

    /// Puts the version that was read on show, or the edit that an earlier look at this document
    /// left. What the person changes now stays.
    pub fn show(&mut self, view: &ArtifactView) {
        let Some(saved) = text_of(view) else { return };
        let version = view.current.version.0;
        match &mut self.edit {
            None => {
                self.hidden = crate::config::are_comments_hidden(&hidden_key(view));
                let draft = crate::config::read_documents().remove(&key(&view.summary.project_id, &view.summary.id));
                let draft = draft.filter(|draft| !same_text(&draft.markdown, saved));
                self.edit = Some(match draft {
                    Some(draft) => {
                        Edit::new(&draft.markdown, draft.base, (draft.base == version).then(|| saved.to_owned()))
                    }
                    None => Edit::new(saved, version, Some(saved.to_owned())),
                });
            }
            Some(edit) if edit.base == version => {}
            Some(edit) if same_text(&edit.markdown(), saved) => {
                (edit.base, edit.saved) = (version, Some(saved.to_owned()));
            }
            Some(edit) if edit.is_changed() => {}
            edit => *edit = Some(Edit::new(saved, version, Some(saved.to_owned()))),
        }
    }

    /// Writes the edit to the disk, or takes it away there.
    fn keep(&self, view: &ArtifactView) {
        let Some(edit) = &self.edit else { return };
        let now = edit.is_changed().then(|| Draft { markdown: edit.markdown().to_string(), base: edit.base });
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
        if !self.edit.as_ref().is_some_and(Edit::is_changed) {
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

/// The text on show, with the person's changes.
pub fn edit(s: &mut State) -> Option<&mut Edit> {
    on_show(s)?.1.edit.as_mut()
}

/// A field of the text, when it is still there.
pub fn field(s: &mut State, at: At) -> Option<&mut TextEdit> {
    edit(s)?.doc.field_mut(at)
}

pub fn write(s: &mut State, tx: &mut Tx, about: About) {
    let Some((view, pane)) = on_show(s) else { return };
    pane.hide(view, false);
    pane.writing = Some((about, TextEdit::default()));
    pane.notice = None;
    tx.focus(s.at("doc-comment"), false);
}

pub fn stop_writing(s: &mut State) {
    if let Some((_, pane)) = on_show(s) {
        pane.writing = None;
    }
}

/// The cursor goes back to the text when the field of a comment goes away.
pub fn back_to_text(s: &mut State, tx: &mut Tx) {
    if let Some(at) = edit(s).map(|edit| edit.at) {
        tx.focus(s.at(&field_key(at)), false);
    }
}

pub fn toggle_hidden(s: &mut State) {
    if let Some((view, pane)) = on_show(s) {
        pane.hide(view, !pane.hidden);
    }
}

pub fn toggle_resolved(s: &mut State) {
    if let Some((_, pane)) = on_show(s) {
        pane.resolved = !pane.resolved;
    }
}

/// Drops the edit: the text is the newest version again.
pub fn stop_editing(s: &mut State) {
    let Some((view, pane)) = on_show(s) else { return };
    let Some(text) = text_of(view) else { return };
    pane.edit = Some(Edit::new(text, view.current.version.0, Some(text.to_owned())));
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

fn change(s: &mut State, change: CommentChange, written: Option<(About, String)>) {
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
    let written = (about.clone(), text.text.clone());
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
        About::Passage(quote, nth) => add(quote, nth, text),
        About::Whole => add(String::new(), 0, text),
        About::Comment(id) => CommentChange::V1(CommentChangeV1 { op: CommentChangeV1Op::Reply, id, text }),
    };
    change(s, made, Some(written));
}

pub fn resolve(s: &mut State, id: String, resolved: bool) {
    change(s, CommentChange::V2(CommentChangeV2 { op: CommentChangeV2Op::Resolve, id, resolved }), None);
}

pub fn delete(s: &mut State, id: String) {
    change(s, CommentChange::V3(CommentChangeV3 { op: CommentChangeV3Op::Delete, id }), None);
}

/// Gives the comments that wait to the agent, as one message.
pub fn send(s: &mut State) {
    // The agent reads the document for each comment, so it must be the text that they see.
    if edit(s).is_some_and(|edit| edit.is_changed()) {
        return save_and(s, true);
    }
    send_now(s);
}

fn send_now(s: &mut State) {
    run(s, |client, project_id, artifact_id| {
        let request_id = format!("mac-document-{artifact_id}-{}", now_ms() as u64);
        let done =
            client.call::<SendDocumentComments>(&SendDocumentCommentsPayload { project_id, artifact_id, request_id });
        News::Comments(done.map_err(|e| error_text(e, "The comments were not sent. Try again.")), None)
    });
}

/// Saves the text over the newest version that the panel shows.
pub fn save(s: &mut State) {
    save_and(s, false);
}

fn save_and(s: &mut State, send: bool) {
    let Some((view, pane)) = on_show(s) else { return };
    let Some(edit) = pane.edit.as_ref().filter(|edit| edit.is_changed()) else { return };
    let (markdown, base) = (edit.markdown().to_string(), view.current.version);
    run(s, move |client, project_id, artifact_id| {
        let payload = SaveDocumentPayload { project_id, artifact_id, markdown: markdown.clone(), base };
        let done = client.call::<SaveDocument>(&payload).map(Box::new);
        News::Saved(markdown, done.map_err(|e| error_text(e, "Your changes were not saved. Try again.")), send)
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
            // The person can write something else meanwhile.
            let same = |(about, text): &(About, TextEdit)| written == Some((about.clone(), text.text.clone()));
            if pane.writing.as_ref().is_some_and(same) {
                pane.writing = None;
            }
        }
        News::Saved(text, Ok(done), sends) if done.saved => {
            view.current.version = done.summary.version;
            view.current.at = done.summary.updated_at;
            // What the person typed in the meantime is a new change.
            if let Some(edit) = &mut pane.edit {
                (edit.base, edit.saved) = (view.current.version.0, Some(text.clone()));
            }
            view.current.markdown = Some(text);
            view.summary = done.summary;
            pane.keep(view);
            if sends {
                send_now(s);
            }
        }
        // An agent saved in the same moment. The panel reads that version, and then says so.
        News::Saved(..) if matches!(&news, News::Saved(_, Ok(_), _)) => crate::page::read_again(s),
        News::Comments(Err(reason), _) | News::Saved(_, Err(reason), _) => pane.notice = Some(reason),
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

/// `keep` for each side, and for the page under a window.
pub fn keep_all(s: &State) {
    keep(s);
    for other in [&s.beside, &s.under].into_iter().flatten() {
        keep_all(other);
    }
}

/* ---------- The bar ---------- */

/// What a button of the bar does with the selected text.
#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    Block(Block),
    Tasks,
    Bold,
    Italic,
    Strike,
    Code,
}

impl Format {
    pub fn mark(self) -> Option<Mark> {
        match self {
            Self::Bold => Some(Mark::Bold),
            Self::Italic => Some(Mark::Italic),
            Self::Strike => Some(Mark::Strike),
            Self::Code => Some(Mark::Code),
            _ => None,
        }
    }

    /// The selected text has it now.
    pub fn is_on(self, field: &TextEdit) -> bool {
        match self {
            Self::Tasks => doc_text::has_tasks(field),
            Self::Block(Block::Bullet(_)) if doc_text::has_tasks(field) => false,
            Self::Block(block) => field.active_block().same_kind(block),
            // A heading is bold with no mark of its own.
            Self::Bold if field.active_block().is_heading() => {
                let (from, to) = field.range();
                field.marks().iter().any(|mark| mark.mark == Mark::Bold && mark.start <= from && mark.end >= to)
            }
            _ => self.mark().is_some_and(|mark| field.active_marks().contains(&mark)),
        }
    }
}

pub fn format(s: &mut State, format: Format) {
    let Some(edit) = edit(s) else { return };
    let field = edit.field_mut();
    match format {
        Format::Block(block) => doc_text::toggle_block(field, block),
        Format::Tasks => doc_text::toggle_tasks(field),
        _ => format.mark().into_iter().for_each(|mark| field.toggle_mark(mark)),
    }
}

/// What a button does with the table that the cursor is in.
#[derive(Clone, Copy)]
pub enum TableChange {
    AddRow,
    AddColumn,
    RemoveRow,
    RemoveColumn,
    Remove,
}

pub fn change_table(s: &mut State, tx: &mut Tx, change: TableChange) {
    let Some(edit) = edit(s) else { return };
    let At::Cell(island, row, column) = edit.at else { return };
    let Some(table) = edit.doc.table_mut(island) else { return };
    let (rows, columns) = (table.rows.len(), table.columns());
    let (row, column) = match change {
        TableChange::AddRow => {
            table.add_row(row + 1);
            (row + 1, column)
        }
        TableChange::AddColumn => {
            table.add_column(column + 1);
            (row, column + 1)
        }
        // The first row is the head, which a table must have.
        TableChange::RemoveRow if row > 0 => {
            table.rows.remove(row);
            (row.min(rows - 2), column)
        }
        TableChange::RemoveColumn if columns > 1 => {
            table.remove_column(column);
            (row, column.min(columns - 2))
        }
        TableChange::Remove => {
            edit.doc.remove_island(island);
            edit.at = At::Body;
            tx.focus(s.at(&field_key(At::Body)), false);
            return;
        }
        _ => return,
    };
    go_to(s, tx, At::Cell(island, row, column));
}

pub fn add_table(s: &mut State, tx: &mut Tx) {
    let Some(edit) = edit(s) else { return };
    let island = edit.doc.insert_table();
    go_to(s, tx, At::Cell(island, 0, 0));
}

/// The next cell of the table, or the one before. After the last one comes a new row.
pub fn next_cell(s: &mut State, tx: &mut Tx, back: bool) {
    let Some(edit) = edit(s) else { return };
    let At::Cell(island, row, column) = edit.at else { return };
    let Some(table) = edit.doc.table_mut(island) else { return };
    let columns = table.columns();
    let now = row * columns + column;
    let next = if back { now.saturating_sub(1) } else { now + 1 };
    if next / columns >= table.rows.len() {
        table.add_row(table.rows.len());
    }
    go_to(s, tx, At::Cell(island, next / columns, next % columns));
}

fn go_to(s: &mut State, tx: &mut Tx, at: At) {
    if let Some(edit) = edit(s) {
        edit.at = at;
        if let Some(field) = edit.doc.field_mut(at) {
            field.set_selection(0, field.text.len());
        }
    }
    tx.focus_when_shown(s.at(&field_key(at)), false);
}

/// The name of a field, which `State::at` makes the name on one side.
pub fn field_key(at: At) -> String {
    match at {
        At::Body => "doc-body".into(),
        At::Cell(island, row, column) => format!("doc-cell-{island}-{row}-{column}"),
    }
}

/// Opens the field for the address of a link on the selected text.
pub fn start_link(s: &mut State, tx: &mut Tx) {
    let Some(edit) = edit(s) else { return };
    let now = edit.field().active_link().unwrap_or_default().to_owned();
    if edit.field().range().0 == edit.field().range().1 && now.is_empty() {
        return;
    }
    edit.link = Some(TextEdit::new(now));
    tx.focus_when_shown(s.at("doc-link"), false);
}

/// The field for the address of a link.
pub fn link_typed(s: &mut State) -> Option<&mut TextEdit> {
    edit(s)?.link.as_mut()
}

/// Puts the address on the selected text. An empty one takes the link away.
pub fn end_link(s: &mut State, tx: &mut Tx, apply: bool) {
    let Some(edit) = edit(s) else { return };
    let Some(link) = edit.link.take() else { return };
    let url = link.text.trim();
    if apply {
        let known = ["https://", "http://", "mailto:"].iter().any(|scheme| url.starts_with(scheme));
        let url = if known || url.is_empty() { url.to_owned() } else { format!("https://{url}") };
        edit.field_mut().set_link(Some(url.as_str()).filter(|url| !url.is_empty()));
    }
    let at = edit.at;
    tx.focus(s.at(&field_key(at)), false);
}

/// Opens the box for a comment on the selected words.
pub fn comment(s: &mut State, tx: &mut Tx) {
    if let Some((quote, nth)) = edit(s).and_then(|edit| edit.passage()) {
        if let Some(edit) = edit(s) {
            let field = edit.field_mut();
            field.set_caret(field.range().1);
        }
        write(s, tx, About::Passage(quote, nth));
    }
}
