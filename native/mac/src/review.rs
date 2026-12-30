//! The review pane (`Review.ts`): the diff of a thread's change beside its chat, and the comments
//! on its lines, which wait here and on this Mac until the agent gets them as one message.

use std::hash::{DefaultHasher, Hash, Hasher};

use rune::{TextEdit, Tx};
use serde::{Deserialize, Serialize};

use crate::app::{Route, State, Update, now_ms, run_job};
use crate::generated::contract::{
    BranchDiff, DiffScope, DiffSide, Finding, GetThreadDiff, GetThreadDiffPayload, Num, ReviewComment, SendReview,
    SendReviewPayload, ThreadChange, ThreadDiff, ThreadKind, ThreadSummary,
};
use crate::reviews::{is_about, open_findings};
use crate::rpc::Client;

/// `MAX_REVIEW_COMMENTS` and `MAX_REVIEW_TEXT`.
const MAX_COMMENTS: usize = 100;
pub const MAX_TEXT: usize = 4000;

/// A file with more rows than this opens only when asked, to keep the pane fast.
const LARGE_FILE_ROWS: usize = 800;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowKind {
    Hunk,
    Context,
    Add,
    Del,
}

/// One line of a patch, with its number on each side that it is on.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub kind: RowKind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

impl Row {
    /// The side and line that a comment on this row names; none for the head of a hunk (`anchorOf`).
    pub fn anchor(&self) -> Option<(DiffSide, u32)> {
        match self.kind {
            RowKind::Hunk => None,
            RowKind::Del => self.old.map(|line| (DiffSide::Old, line)),
            RowKind::Context | RowKind::Add => self.new.map(|line| (DiffSide::New, line)),
        }
    }
}

/// Where the hunk under this line starts, before and after: `@@ -12,14 +12,19 @@`.
fn hunk_start(line: &str) -> Option<(u32, u32)> {
    let (ranges, _) = line.strip_prefix("@@ -")?.split_once(" @@")?;
    let (old, new) = ranges.split_once(" +")?;
    let first = |range: &str| range.split(',').next()?.parse().ok();
    Some((first(old)?, first(new)?))
}

/// The rows of a file's patch (`rowsOf`).
pub fn rows_of(patch: &str) -> Vec<Row> {
    let (mut before, mut after) = (0, 0);
    let mut rows = Vec::new();
    for line in patch.split('\n') {
        if let Some(start) = hunk_start(line) {
            (before, after) = start;
            rows.push(Row { kind: RowKind::Hunk, old: None, new: None, text: line.to_owned() });
            continue;
        }
        // "\ No newline at end of file" and an empty last line are not lines of the file.
        let Some((sign, text)) = line.split_at_checked(1) else { continue };
        let kind = match sign {
            "+" => RowKind::Add,
            "-" => RowKind::Del,
            " " => RowKind::Context,
            _ => continue,
        };
        let old = (kind != RowKind::Add).then_some(before);
        let new = (kind != RowKind::Del).then_some(after);
        before += u32::from(old.is_some());
        after += u32::from(new.is_some());
        rows.push(Row { kind, old, new, text: text.to_owned() });
    }
    rows
}

/// Whether a comment is on this line of the diff.
pub fn is_at(comment: &ReviewComment, path: &str, (side, line): (DiffSide, u32)) -> bool {
    comment.path == path && comment.side == side && comment.line.0 == f64::from(line)
}

fn same_line(a: &ReviewComment, b: &ReviewComment) -> bool {
    a.path == b.path && a.side == b.side && a.line == b.line
}

/// What is written and not sent: the comments, and the note for the whole review.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Waiting {
    pub comments: Vec<ReviewComment>,
    pub note: String,
}

/// What the pane shows of the change.
pub enum Shown {
    /// The first answer has not come.
    Reading,
    Failed,
    /// There is no diff, and why.
    Nothing(Option<String>),
    /// The diff, and the rows of each of its files.
    Diff(BranchDiff, Vec<Vec<Row>>),
}

/// Which change of a thread the pane shows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Place {
    /// Of a thread that changed several repositories: this one. None: its main change.
    pub repository: Option<String>,
    /// One that newer work replaced, as `changes::key` names it. None: the newest.
    pub change: Option<String>,
}

impl Place {
    pub fn of(repository: Option<String>) -> Self {
        Self { repository, change: None }
    }

    /// What the waiting comments belong to: a thread, or one of its changes (`placeOf`).
    fn name(&self, thread_id: &str) -> String {
        [Some(thread_id), self.repository.as_deref(), self.change.as_deref()]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(":")
    }
}

/// A row in the list of changes that the pane can show.
pub struct Choice {
    pub key: String,
    pub name: String,
    pub place: Place,
}

/// The changes that the pane can show, the newest first: those now, then the earlier ones
/// (`changesToRead`).
pub fn choices(thread: &ThreadSummary) -> Vec<Choice> {
    let now = crate::changes::of(thread);
    let earlier = crate::changes::earlier_of(thread);
    let first = now.iter().chain(earlier).next().map(|change| change.repository.as_str()).unwrap_or_default();
    let alone = now.iter().chain(earlier).all(|change| change.repository.eq_ignore_ascii_case(first));
    let row = |change: &ThreadChange, old: bool| {
        let key = crate::changes::key(change);
        let name = match &change.url {
            Some(url) => format!("Pull request #{}", crate::changes::number(url)),
            None => format!("Change {key}"),
        };
        let place = if alone { String::new() } else { format!(" · {}", change.repository) };
        Choice {
            name: format!("{name}{place} · {}", crate::changes::word(thread, change)),
            place: Place {
                repository: (old || now.len() > 1).then(|| change.repository.clone()),
                change: old.then(|| key.clone()),
            },
            key,
        }
    };
    // One with no number has no name to ask for it by.
    let old = earlier.iter().rev().map(|change| row(change, true)).filter(|choice| !choice.key.is_empty());
    now.iter().map(|change| row(change, false)).chain(old).collect()
}

/// The key of the change that `place` names (`pickedChange`).
pub fn picked(thread: &ThreadSummary, place: &Place) -> String {
    if let Some(key) = &place.change {
        return key.clone();
    }
    let now = crate::changes::of(thread);
    let named = place.repository.as_ref().and_then(|name| now.iter().find(|change| change.repository == *name));
    named
        .cloned()
        .or_else(|| crate::changes::main_of(thread))
        .map(|change| crate::changes::key(&change))
        .unwrap_or_default()
}

pub struct Pane {
    pub thread_id: String,
    pub place: Place,
    pub scope: DiffScope,
    pub shown: Shown,
    /// An answer is on its way.
    pub reading: bool,
    /// Tells an answer from one to an earlier question.
    asked: u64,
    pub comments: Vec<ReviewComment>,
    /// The line whose comment box is open, and the text in the box.
    pub editing: Option<(ReviewComment, TextEdit)>,
    pub note: TextEdit,
    /// Files whose head was pressed: closed, or open when large.
    toggled: Vec<String>,
    /// The diff shows with no comments: the person's, and those of the review agents.
    pub hidden: bool,
    pub sending: bool,
    pub notice: Option<String>,
    opened_at: u64,
}

/// What a job of the pane brought back.
pub enum News {
    /// The answer to this question.
    Read(u64, Box<Result<ThreadDiff, ()>>),
    /// The review of this place reached the agent, or not.
    Sent(String, bool),
}

fn hidden_key(place: &str) -> String {
    format!("review:{place}")
}

impl Pane {
    /// Shows the diff with its comments or without them, also the next time.
    fn hide(&mut self, hidden: bool) {
        if self.hidden != hidden {
            self.hidden = hidden;
            crate::config::hide_comments(hidden_key(&self.name()), hidden);
        }
    }

    fn new(thread_id: String, place: Place, scope: DiffScope, waiting: Waiting) -> Self {
        let hidden = crate::config::are_comments_hidden(&hidden_key(&place.name(&thread_id)));
        Self {
            hidden,
            thread_id,
            place,
            scope,
            shown: Shown::Reading,
            reading: false,
            asked: 0,
            comments: waiting.comments,
            editing: None,
            note: TextEdit::new(waiting.note),
            toggled: Vec::new(),
            sending: false,
            notice: None,
            opened_at: now_ms() as u64,
        }
    }

    fn name(&self) -> String {
        self.place.name(&self.thread_id)
    }

    pub fn is_closed(&self, path: &str, rows: usize) -> bool {
        self.toggled.iter().any(|file| file == path) != (rows > LARGE_FILE_ROWS)
    }

    /// The comments on lines that the diff on show does not have. They are still sent.
    pub fn orphans(&self) -> Vec<&ReviewComment> {
        let Shown::Diff(diff, rows) = &self.shown else { return Vec::new() };
        let has = |comment: &ReviewComment| {
            diff.files.iter().zip(rows).any(|(file, rows)| {
                file.path == comment.path
                    && rows.iter().filter_map(Row::anchor).any(|anchor| is_at(comment, &file.path, anchor))
            })
        };
        self.comments.iter().filter(|comment| !has(comment)).collect()
    }

    /// Whether there is something to send.
    pub fn is_ready(&self) -> bool {
        !self.sending && !(self.comments.is_empty() && self.note.text.trim().is_empty())
    }

    /// The same for each try of one review, so that the agent does not get it twice.
    fn request_id(&self) -> String {
        let mut hasher = DefaultHasher::new();
        self.note.text.hash(&mut hasher);
        for comment in &self.comments {
            (&comment.path, comment.side, comment.line.0.to_bits(), &comment.text).hash(&mut hasher);
        }
        format!("mac-review-{}-{:x}", self.opened_at, hasher.finish())
    }

    fn save(&self) {
        let mut all = crate::config::read_reviews();
        let now = Waiting { comments: self.comments.clone(), note: self.note.text.clone() };
        let place = self.name();
        if all.get(&place).cloned().unwrap_or_default() == now {
            return;
        }
        if now == Waiting::default() {
            all.remove(&place);
        } else {
            all.insert(place, now);
        }
        if let Err(e) = crate::config::write_reviews(&all) {
            eprintln!("Farstep: could not save the review: {e}");
        }
    }
}

/// The repositories that the thread changed, for a thread with more than one of them.
pub fn repositories(thread: &ThreadSummary) -> Vec<String> {
    let changes = crate::changes::of(thread);
    if changes.len() > 1 { changes.iter().map(|change| change.repository.clone()).collect() } else { Vec::new() }
}

fn has_change(thread: &ThreadSummary) -> bool {
    !crate::changes::of(thread).is_empty()
}

/// Whether the thread works on a branch (`onBranch` in `ThreadPage.ts`). Each thread has a name for one,
/// but no code is behind it in a project with no repository, or in a folder on a Mac.
pub fn on_branch(s: &State, thread: &ThreadSummary) -> bool {
    thread.branch.is_some()
        && thread.folder.is_none()
        && s.data.project.as_ref().is_some_and(|project| !project.repositories.is_empty())
}

/// Whether the thread has something to review: a change, or a branch before there is one.
pub fn can_open(s: &State, thread: &ThreadSummary) -> bool {
    thread.kind == ThreadKind::Worker && (has_change(thread) || on_branch(s, thread))
}

/// Puts the pane beside the chat, with its diff still to read.
fn put(s: &mut State, place: Place) -> bool {
    let Route::Thread(_, thread_id) = &s.route else { return false };
    let Some(thread) = &s.data.thread else { return false };
    let waiting = crate::config::read_reviews().remove(&place.name(thread_id)).unwrap_or_default();
    // Before there is a change, only the last turn can show something.
    let scope = if has_change(thread) { DiffScope::All } else { DiffScope::Turn };
    let pane = Pane::new(thread_id.clone(), place, scope, waiting);
    close(s);
    s.review = Some(Box::new(pane));
    true
}

pub fn open(s: &mut State, place: Place) {
    if put(s, place) {
        read(s);
    }
}

/// `open` with the diff read before it returns, for headless scenes.
pub fn show_now(s: &mut State, client: &Client, scope: DiffScope) {
    if put(s, Place::default())
        && let Some(pane) = &mut s.review
    {
        pane.scope = scope;
        let answer = ask(client, &pane.thread_id, Place::default(), scope);
        take(s, News::Read(0, Box::new(answer)));
    }
}

/// ⌘\: opens the pane on the thread's first open change, or closes it.
pub fn toggle(s: &mut State) {
    if s.review.is_some() {
        close(s);
    } else if let Some(thread) = s.data.thread.as_ref().filter(|thread| can_open(s, thread)) {
        // A thread with one change does not name its repository.
        let several = crate::changes::of(thread).len() > 1;
        let first = crate::changes::main_of(thread).filter(|_| several).map(|change| change.repository);
        open(s, Place::of(first));
    }
}

/// Opens the pane that the person asked for with the thread, once the thread is here.
pub fn open_asked(s: &mut State) {
    let Some(thread) = &s.data.thread else { return };
    let Some((asked, place)) = s.changes_of.take() else { return };
    if s.review.is_some() || asked != thread.id {
        return;
    }
    if place.change.is_some() {
        return open(s, place);
    }
    // The names of repositories are the same in any case.
    let is_asked = |name: &String| place.repository.as_ref().is_some_and(|asked| asked.eq_ignore_ascii_case(name));
    match repositories(thread).into_iter().find(is_asked) {
        Some(name) => open(s, Place::of(Some(name))),
        None => toggle(s),
    }
}

/// Closes the pane. The browser and the side chat give way with it: all stand in the same place.
pub fn close(s: &mut State) {
    crate::workspace_browser::close(s);
    crate::side_chat::close(s);
    if let Some(pane) = s.review.take() {
        pane.save();
    }
}

/// Saves what is written in each pane on show.
pub fn keep(s: &State) {
    if let Some(pane) = &s.review {
        pane.save();
    }
    for other in [&s.beside, &s.under].into_iter().flatten() {
        keep(other);
    }
}

fn ask(client: &Client, thread_id: &str, place: Place, scope: DiffScope) -> Result<ThreadDiff, ()> {
    let payload = GetThreadDiffPayload {
        thread_id: thread_id.to_owned(),
        repository: place.repository.map(Some),
        change: place.change.clone().map(Some),
        scope: Some(Some(scope)),
        about: None,
    };
    let answer = client.call::<GetThreadDiff>(&payload).map_err(drop)?;
    // A deployment from before `change` gives the diff of the newest one.
    let other = |diff: &BranchDiff| {
        let asked = place.change.as_deref().filter(|change| change.starts_with("http"));
        asked.is_some_and(|change| !diff.url.as_deref().is_some_and(|url| url.starts_with(&format!("{change}/"))))
    };
    if answer.diff.as_ref().is_some_and(other) {
        let problem = Some("Update Farstep to read this one here.".into());
        return Ok(ThreadDiff { diff: None, problem, about: None });
    }
    Ok(answer)
}

/// Reads the diff, for the first time or after the agent pushed.
pub fn read(s: &mut State) {
    let Some(pane) = &mut s.review else { return };
    pane.reading = true;
    pane.asked += 1;
    let (asked, thread_id, place, scope) = (pane.asked, pane.thread_id.clone(), pane.place.clone(), pane.scope);
    run_job(s, move |client| Update::Review(News::Read(asked, Box::new(ask(client, &thread_id, place, scope)))));
}

/// The screen loads again, so the answers to earlier jobs do not come.
pub fn read_again(s: &mut State) {
    if let Some(pane) = &mut s.review {
        pane.sending = false;
        read(s);
    }
}

pub fn pick_scope(s: &mut State, scope: DiffScope) {
    let Some(pane) = s.review.as_mut().filter(|pane| pane.scope != scope) else { return };
    pane.scope = scope;
    pane.editing = None;
    pane.shown = Shown::Reading;
    read(s);
}

pub fn toggle_file(s: &mut State, path: &str) {
    let Some(pane) = &mut s.review else { return };
    match pane.toggled.iter().position(|file| file == path) {
        Some(index) => drop(pane.toggled.remove(index)),
        None => pane.toggled.push(path.to_owned()),
    }
}

pub fn toggle_hidden(s: &mut State) {
    if let Some(pane) = &mut s.review {
        pane.hide(!pane.hidden);
    }
}

/// Opens the comment box on the line of `comment`, with the comment that waits there.
pub fn edit(s: &mut State, tx: &mut Tx, comment: ReviewComment) {
    let key = s.at("review-comment");
    let Some(pane) = &mut s.review else { return };
    let saved = pane.comments.iter().find(|item| same_line(item, &comment));
    let text = saved.map(|item| item.text.clone()).unwrap_or_default();
    pane.hide(false);
    pane.notice = None;
    pane.editing = Some((comment, TextEdit::new(text)));
    tx.focus(key, false);
}

pub fn add_comment(s: &mut State) {
    let Some(pane) = &mut s.review else { return };
    let Some((comment, text)) = &pane.editing else { return };
    let text = text.text.trim().to_owned();
    if text.is_empty() {
        return;
    }
    let mut comments: Vec<_> = pane.comments.iter().filter(|item| !same_line(item, comment)).cloned().collect();
    if comments.len() >= MAX_COMMENTS {
        pane.notice = Some(format!("A review holds at most {MAX_COMMENTS} comments. Send these first."));
        return;
    }
    comments.push(ReviewComment { text, ..comment.clone() });
    pane.comments = comments;
    pane.editing = None;
    pane.save();
}

pub fn remove_comment(s: &mut State, comment: &ReviewComment) {
    let Some(pane) = &mut s.review else { return };
    pane.comments.retain(|item| !same_line(item, comment));
    pane.save();
}

/// A comment on a line of the diff, with no text yet.
pub fn comment_on(path: &str, (side, line): (DiffSide, u32), code: &str) -> ReviewComment {
    ReviewComment {
        path: path.to_owned(),
        side,
        line: Num(f64::from(line)),
        code: code.to_owned(),
        text: String::new(),
    }
}

/// The open findings on the change in the pane, each with the name of its agent.
pub fn found<'a>(s: &'a State, pane: &Pane) -> Vec<(&'a str, &'a Finding)> {
    let key = s.data.thread.as_ref().map(|thread| picked(thread, &pane.place)).unwrap_or_default();
    let newest = pane.place.change.is_none();
    let reviews = s.data.reviews.iter().filter(|review| {
        pane.place.repository.as_ref().is_none_or(|own| *own == review.repository)
            && is_about(review.change.as_deref(), &key, newest)
    });
    reviews
        .flat_map(|review| open_findings(review).into_iter().map(|finding| (review.agent_name.as_str(), finding)))
        .collect()
}

pub fn send(s: &mut State) {
    let Some(pane) = s.review.as_mut().filter(|pane| pane.is_ready()) else { return };
    pane.sending = true;
    pane.notice = None;
    let place = pane.name();
    let payload = SendReviewPayload {
        page: None,
        thread_id: pane.thread_id.clone(),
        request_id: pane.request_id(),
        comments: pane.comments.clone(),
        note: pane.note.text.clone(),
        repository: pane.place.repository.clone().map(Some),
        change: pane.place.change.clone().map(Some),
    };
    run_job(s, move |client| Update::Review(News::Sent(place, client.call::<SendReview>(&payload).is_ok())));
}

/// Applies what a job of the pane on show brought back.
pub fn take(s: &mut State, news: News) {
    let Some(pane) = &mut s.review else { return };
    match news {
        News::Read(asked, answer) if asked == pane.asked => {
            pane.reading = false;
            pane.shown = match *answer {
                Err(()) => Shown::Failed,
                Ok(ThreadDiff { diff: None, problem, .. }) => Shown::Nothing(problem),
                Ok(ThreadDiff { diff: Some(diff), .. }) => {
                    let rows = diff.files.iter().map(|file| rows_of(file.patch.as_deref().unwrap_or_default()));
                    let rows = rows.collect();
                    Shown::Diff(diff, rows)
                }
            };
        }
        // The review shows in the chat, so the pane gives the room back.
        News::Sent(place, true) if place == pane.name() => {
            pane.comments.clear();
            pane.note = TextEdit::default();
            close(s);
            s.pulls = false;
            s.attempts.on = false;
            s.inspector.open = false;
        }
        News::Sent(place, false) if place == pane.name() => {
            pane.sending = false;
            pane.notice = Some("The review was not sent. Try again.".into());
        }
        News::Read(..) | News::Sent(..) => {}
    }
}

/// Reads the diff again after it did not load.
pub fn try_again(s: &mut State) {
    if let Some(pane) = &mut s.review {
        pane.shown = Shown::Reading;
        read(s);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_have_the_numbers_of_their_side() {
        let patch = "@@ -12,3 +12,3 @@ fn main() {\n a\n-b\n+c\n@@ -40 +40,2 @@\n+é\n\\ No newline at end of file\n";
        let rows = rows_of(patch);
        let seen: Vec<_> = rows.iter().map(|row| (row.text.as_str(), row.anchor())).collect();
        assert_eq!(
            seen,
            [
                ("@@ -12,3 +12,3 @@ fn main() {", None),
                ("a", Some((DiffSide::New, 12))),
                ("b", Some((DiffSide::Old, 13))),
                ("c", Some((DiffSide::New, 13))),
                ("@@ -40 +40,2 @@", None),
                ("é", Some((DiffSide::New, 40))),
            ]
        );
    }

    #[test]
    fn a_large_file_starts_closed_and_a_press_flips_it() {
        let pane = Pane::new("t".into(), Place::default(), DiffScope::All, Waiting::default());
        let mut s = State { review: Some(Box::new(pane)), ..State::default() };
        let closed = |s: &State, rows| s.review.as_ref().is_some_and(|pane| pane.is_closed("a", rows));
        assert_eq!((closed(&s, 10), closed(&s, 801)), (false, true));
        toggle_file(&mut s, "a");
        assert_eq!((closed(&s, 10), closed(&s, 801)), (true, false));
    }
}
