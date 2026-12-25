//! The review pane (`Review.ts`): the diff of a thread's change beside its chat, and the comments
//! on its lines, which wait here and on this Mac until the agent gets them as one message.

use std::hash::{DefaultHasher, Hash, Hasher};

use rune::{TextEdit, Tx};
use serde::{Deserialize, Serialize};

use crate::app::{Route, State, Update, now_ms, run_job};
use crate::generated::contract::{
    BranchDiff, DiffScope, DiffSide, Finding, GetThreadDiff, GetThreadDiffPayload, Num, ReviewComment, SendReview,
    SendReviewPayload, ThreadDiff, ThreadKind, ThreadSummary,
};
use crate::reviews::open_findings;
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

pub struct Pane {
    pub thread_id: String,
    /// Which change of a thread with several; none: its only one.
    pub repository: Option<String>,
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
    pub sending: bool,
    pub notice: Option<String>,
    opened_at: u64,
}

/// What a job of the pane brought back.
pub enum News {
    /// The answer to this question.
    Read(u64, Result<ThreadDiff, ()>),
    /// The review of this place reached the agent, or not.
    Sent(String, bool),
}

/// What the waiting comments belong to: a thread, or one of its changes (`placeOf`).
fn place(thread_id: &str, repository: Option<&str>) -> String {
    repository.map_or_else(|| thread_id.to_owned(), |repository| format!("{thread_id}:{repository}"))
}

impl Pane {
    fn new(thread_id: String, repository: Option<String>, scope: DiffScope, waiting: Waiting) -> Self {
        Self {
            thread_id,
            repository,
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

    fn place(&self) -> String {
        place(&self.thread_id, self.repository.as_deref())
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
        let place = self.place();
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

/// Whether the thread has something to review: a change, or a branch before there is one.
pub fn can_open(thread: &ThreadSummary) -> bool {
    thread.kind == ThreadKind::Worker && (has_change(thread) || thread.branch.is_some())
}

/// Puts the pane beside the chat, with its diff still to read.
fn put(s: &mut State, repository: Option<String>) -> bool {
    let Route::Thread(_, thread_id) = &s.route else { return false };
    let Some(thread) = &s.data.thread else { return false };
    let waiting = crate::config::read_reviews().remove(&place(thread_id, repository.as_deref())).unwrap_or_default();
    // Before there is a change, only the last turn can show something.
    let scope = if has_change(thread) { DiffScope::All } else { DiffScope::Turn };
    let pane = Pane::new(thread_id.clone(), repository, scope, waiting);
    close(s);
    s.review = Some(Box::new(pane));
    true
}

pub fn open(s: &mut State, repository: Option<String>) {
    if put(s, repository) {
        read(s);
    }
}

/// `open` with the diff read before it returns, for headless scenes.
pub fn show_now(s: &mut State, client: &Client, scope: DiffScope) {
    if put(s, None)
        && let Some(pane) = &mut s.review
    {
        pane.scope = scope;
        let answer = ask(client, &pane.thread_id, None, scope);
        take(s, News::Read(0, answer));
    }
}

/// ⌘\: opens the pane on the thread's first open change, or closes it.
pub fn toggle(s: &mut State) {
    if s.review.is_some() {
        close(s);
    } else if let Some(thread) = s.data.thread.as_ref().filter(|thread| can_open(thread)) {
        // A thread with one change does not name its repository.
        let several = crate::changes::of(thread).len() > 1;
        let first = crate::changes::main_of(thread).filter(|_| several).map(|change| change.repository);
        open(s, first);
    }
}

/// Opens the pane that the person asked for with the thread, once the thread is here.
pub fn open_asked(s: &mut State) {
    let Some(thread) = &s.data.thread else { return };
    let Some((asked, repository)) = s.changes_of.take() else { return };
    if s.review.is_some() || asked != thread.id {
        return;
    }
    // The names of repositories are the same in any case.
    let is_asked = |name: &String| repository.as_ref().is_some_and(|asked| asked.eq_ignore_ascii_case(name));
    match repositories(thread).into_iter().find(is_asked) {
        Some(name) => open(s, Some(name)),
        None => toggle(s),
    }
}

pub fn close(s: &mut State) {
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

fn ask(client: &Client, thread_id: &str, repository: Option<String>, scope: DiffScope) -> Result<ThreadDiff, ()> {
    let payload = GetThreadDiffPayload {
        thread_id: thread_id.to_owned(),
        repository: repository.map(Some),
        scope: Some(Some(scope)),
    };
    client.call::<GetThreadDiff>(&payload).map_err(drop)
}

/// Reads the diff, for the first time or after the agent pushed.
pub fn read(s: &mut State) {
    let Some(pane) = &mut s.review else { return };
    pane.reading = true;
    pane.asked += 1;
    let (asked, thread_id, repository, scope) =
        (pane.asked, pane.thread_id.clone(), pane.repository.clone(), pane.scope);
    run_job(s, move |client| Update::Review(News::Read(asked, ask(client, &thread_id, repository, scope))));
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

/// Opens the comment box on the line of `comment`, with the comment that waits there.
pub fn edit(s: &mut State, tx: &mut Tx, comment: ReviewComment) {
    let key = s.at("review-comment");
    let Some(pane) = &mut s.review else { return };
    let saved = pane.comments.iter().find(|item| same_line(item, &comment));
    let text = saved.map(|item| item.text.clone()).unwrap_or_default();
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
    let of_change = |repository: &String| pane.repository.as_ref().is_none_or(|own| own == repository);
    let reviews = s.data.reviews.iter().filter(|review| of_change(&review.repository));
    reviews
        .flat_map(|review| open_findings(review).into_iter().map(|finding| (review.agent_name.as_str(), finding)))
        .collect()
}

pub fn send(s: &mut State) {
    let Some(pane) = s.review.as_mut().filter(|pane| pane.is_ready()) else { return };
    pane.sending = true;
    pane.notice = None;
    let place = pane.place();
    let payload = SendReviewPayload {
        thread_id: pane.thread_id.clone(),
        request_id: pane.request_id(),
        comments: pane.comments.clone(),
        note: pane.note.text.clone(),
        repository: pane.repository.clone().map(Some),
    };
    run_job(s, move |client| Update::Review(News::Sent(place, client.call::<SendReview>(&payload).is_ok())));
}

/// Applies what a job of the pane on show brought back.
pub fn take(s: &mut State, news: News) {
    let Some(pane) = &mut s.review else { return };
    match news {
        News::Read(asked, answer) if asked == pane.asked => {
            pane.reading = false;
            pane.shown = match answer {
                Err(()) => Shown::Failed,
                Ok(ThreadDiff { diff: None, problem }) => Shown::Nothing(problem),
                Ok(ThreadDiff { diff: Some(diff), .. }) => {
                    let rows = diff.files.iter().map(|file| rows_of(file.patch.as_deref().unwrap_or_default()));
                    let rows = rows.collect();
                    Shown::Diff(diff, rows)
                }
            };
        }
        // The review shows in the chat, so the pane gives the room back.
        News::Sent(place, true) if place == pane.place() => {
            pane.comments.clear();
            pane.note = TextEdit::default();
            close(s);
            s.pulls = false;
        }
        News::Sent(place, false) if place == pane.place() => {
            pane.sending = false;
            pane.notice = Some("The review was not sent. Try again.".into());
        }
        News::Read(..) | News::Sent(..) => {}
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
        let pane = Pane::new("t".into(), None, DiffScope::All, Waiting::default());
        let mut s = State { review: Some(Box::new(pane)), ..State::default() };
        let closed = |s: &State, rows| s.review.as_ref().is_some_and(|pane| pane.is_closed("a", rows));
        assert_eq!((closed(&s, 10), closed(&s, 801)), (false, true));
        toggle_file(&mut s, "a");
        assert_eq!((closed(&s, 10), closed(&s, 801)), (true, false));
    }
}
