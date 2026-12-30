//! Several attempts at one task (`Attempts.ts` in the web app): which threads they are, how the owner
//! starts them, and the choice of the one to keep.

use crate::app::{State, Update, run_job};
use crate::changes;
use crate::generated::contract::{
    ChangeRequestState, ForkThread, ForkThreadPayload, ResolveThread, ResolveThreadPayload, ThreadKind, ThreadState,
    ThreadSummary,
};
use crate::generated::num::Num;
use crate::integrations::error_text;

/// The most attempts at one task, with the first one (`ATTEMPT_LIMIT`).
pub const LIMIT: usize = 4;

/// The tab with the attempts.
#[derive(Default)]
pub struct Tab {
    /// It is on show in place of the chat.
    pub on: bool,
    /// The attempt that the person wants to keep: closing the others asks once more.
    pub asked: Option<String>,
    pub error: Option<String>,
}

/// What a job brought back.
pub enum News {
    /// The attempts work, or why there are none.
    Started(Result<(), String>),
    /// The thread that the owner kept, or why it did not work.
    Kept(Result<String, String>),
}

/// All attempts at the task of `thread`, in their order (`attemptsWith`).
pub fn with<'a>(thread: &ThreadSummary, threads: &'a [ThreadSummary]) -> Vec<&'a ThreadSummary> {
    let Some(attempt) = &thread.attempt else { return Vec::new() };
    let group = |other: &&ThreadSummary| other.attempt.as_ref().is_some_and(|other| other.group == attempt.group);
    let mut all: Vec<_> = threads.iter().filter(group).collect();
    all.sort_by(|a, b| number(a).total_cmp(&number(b)));
    all
}

pub fn number(thread: &ThreadSummary) -> f64 {
    thread.attempt.as_ref().map_or(1.0, |attempt| attempt.number.0)
}

/// If the owner kept this attempt (true) or another one (false). `None`: not decided yet.
pub fn kept(thread: &ThreadSummary) -> Option<bool> {
    thread.attempt.as_ref().and_then(|attempt| attempt.kept)
}

/// How many other attempts the owner can still keep in place of this one (`rivalsOf`).
pub fn rivals(thread: &ThreadSummary, all: &[&ThreadSummary]) -> usize {
    if thread.attempt.is_none() || kept(thread).is_some() {
        return 0;
    }
    let is_rival = |other: &&&ThreadSummary| {
        other.id != thread.id && kept(other).is_none() && other.state != ThreadState::Resolved
    };
    all.iter().filter(is_rival).count()
}

/// If an attempt still works, or waits for its start (`isTrying`).
pub fn is_trying(thread: &ThreadSummary) -> bool {
    match thread.state {
        ThreadState::Working | ThreadState::Landing => true,
        ThreadState::Idle => {
            thread.report.is_none() && thread.spend.is_none() && thread.stopped != Some(true)
        }
        _ => false,
    }
}

/// The title of the task, without the number of the attempt (`taskTitle`).
pub fn task_title(thread: &ThreadSummary) -> &str {
    let mark = format!(" (attempt {})", number(thread));
    thread.title.strip_suffix(&mark).filter(|_| thread.attempt.is_some()).unwrap_or(&thread.title)
}

/// If the task of this thread can get more attempts (`attemptsProblem`).
pub fn can_start(thread: &ThreadSummary) -> bool {
    thread.kind == ThreadKind::Worker
        && thread.attempt.is_none()
        && thread.folder.is_none()
        && !matches!(thread.state, ThreadState::Resolved | ThreadState::Landing)
        && !changes::of(thread).iter().any(|change| change.state == ChangeRequestState::Merged)
}

/// Does the task again in other threads, until there are `total` attempts at it.
pub fn start(s: &mut State, total: usize) {
    let Some(thread_id) = crate::reviews::subject_id(s) else { return };
    run_job(s, move |client| {
        let payload = ForkThreadPayload { thread_id, up_to: None, attempts: Some(Some(Num(total as f64))) };
        let done = client.call::<ForkThread>(&payload).map(|_| ());
        Update::Attempts(News::Started(done.map_err(|error| error_text(error, "Could not start the attempts."))))
    });
}

/// Keeps one attempt. The server stops the others and closes their changes.
pub fn keep(s: &mut State, thread_id: String) {
    s.attempts.asked = None;
    s.attempts.error = None;
    run_job(s, move |client| {
        let payload = ResolveThreadPayload { thread_id: thread_id.clone(), resolved: false, keep: Some(Some(true)) };
        let done = client.call::<ResolveThread>(&payload).map(|()| thread_id);
        Update::Attempts(News::Kept(done.map_err(|error| error_text(error, "Could not save. Try again."))))
    });
}

pub fn take(s: &mut State, news: News) {
    match news {
        News::Started(Ok(())) => crate::ui::show_attempts(s),
        News::Started(Err(reason)) => s.send_error = Some(reason),
        News::Kept(Ok(id)) => show_kept(s, &id),
        News::Kept(Err(reason)) => s.attempts.error = Some(reason),
    }
}

/// Shows the choice at once. The next read of the threads brings the rest.
fn show_kept(s: &mut State, id: &str) {
    let threads = &mut s.data.threads;
    let Some(group) = threads.iter().find(|thread| thread.id == id).and_then(|thread| thread.attempt.clone()) else {
        return;
    };
    for thread in threads.iter_mut().chain(&mut s.data.thread) {
        let Some(attempt) = thread.attempt.as_mut().filter(|attempt| attempt.group == group.group) else { continue };
        attempt.kept = Some(thread.id == id);
        if thread.id != id {
            thread.state = ThreadState::Resolved;
        }
    }
}
