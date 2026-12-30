//! What the tab with the changes of a thread reads while it is on show (`GetChangeAbout` and
//! `ListPullRequestChecks` in `Rpc.ts`): the text, the commits and the files of each change, and the
//! checks on its Git host. It reads them again by itself, so a check that ended stops counting.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use rune::Tx;

use crate::app::{State, Update, now_ms, run_job};
use crate::changes;
use crate::generated::contract::{
    CheckState, GetPreview, GetPreviewPayload, GetThreadDiff, GetThreadDiffPayload, ListPullRequestChecks,
    ListPullRequestChecksPayload, Preview, PullRequestCheck, ThreadChange, ThreadDiff, ThreadState, ThreadSummary,
};
use crate::rpc::Client;

/// As often as the web app.
const EVERY_MS: f64 = 30_000.0;

/// What was read, for the thread that it is about.
pub struct News {
    thread_id: String,
    /// By repository; an error is a change that could not be read.
    abouts: Vec<(String, Result<ThreadDiff, ()>)>,
    /// None: the thread has none, or they could not be read.
    checks: Option<Vec<PullRequestCheck>>,
    /// The previews of the open changes, by repository. A change that is not in it could not be read.
    previews: Vec<(String, Option<Preview>)>,
}

/// Which changes these are, and how they stand: other marks need a new answer.
type Marks = (String, ThreadState, Vec<(String, Option<String>, bool)>);

#[derive(Default)]
pub struct Page {
    /// What the last question was about.
    marks: Option<Marks>,
    reading: bool,
    read_at: f64,
    /// The thread that `abouts` is about: beside a reviewer's chat it is the one that it checks.
    thread_id: String,
    abouts: HashMap<String, Result<ThreadDiff, ()>>,
    previews: HashMap<String, Option<Preview>>,
    /// The long lists that a person opened.
    pub whole: HashSet<String>,
}

impl Page {
    /// What is known of the change to `repository`. `None`: it was not read yet.
    pub fn about(&self, thread: &ThreadSummary, repository: &str) -> Option<&Result<ThreadDiff, ()>> {
        self.abouts.get(repository).filter(|_| self.thread_id == thread.id)
    }

    /// Where the change to `repository` runs. `None`: nowhere, or it was not read yet.
    pub fn preview(&self, thread: &ThreadSummary, repository: &str) -> Option<&Preview> {
        self.previews.get(repository).filter(|_| self.thread_id == thread.id)?.as_ref()
    }
}

fn marks_of(thread: &ThreadSummary) -> Marks {
    let one = |change: &crate::generated::contract::ThreadChange| {
        (change.repository.clone(), change.head.clone(), changes::is_open(change))
    };
    (thread.id.clone(), thread.state, changes::of(thread).iter().map(one).collect())
}

fn ask(client: &Client, thread: &ThreadSummary) -> News {
    let all = changes::of(thread);
    let read = |repository: &str| {
        let payload = GetThreadDiffPayload {
            thread_id: thread.id.clone(),
            repository: (all.len() > 1).then(|| Some(repository.to_owned())),
            change: None,
            scope: None,
            about: Some(Some(true)),
        };
        client.call::<GetThreadDiff>(&payload).map_err(drop)
    };
    let abouts = all.iter().map(|change| (change.repository.clone(), read(&change.repository))).collect();
    let payload = ListPullRequestChecksPayload { thread_id: thread.id.clone() };
    let on_host = thread.pr_url.is_some();
    let checks = on_host.then(|| client.call::<ListPullRequestChecks>(&payload).ok()).flatten();
    let preview = |change: &ThreadChange| {
        let payload =
            GetPreviewPayload { thread_id: thread.id.clone(), repository: Some(Some(change.repository.clone())) };
        Some((change.repository.clone(), client.call::<GetPreview>(&payload).ok()?))
    };
    let runs = |change: &&ThreadChange| changes::is_open(change) && thread.state != ThreadState::Resolved;
    let previews = all.iter().filter(runs).filter_map(preview).collect();
    News { thread_id: thread.id.clone(), abouts, checks, previews }
}

/// Each poll: reads the changes on show when they are new, and again after a while.
pub fn track(s: &mut State, tx: &mut Tx) {
    if !s.pulls {
        return;
    }
    let Some(thread) = crate::reviews::subject(s).filter(|thread| !changes::of(thread).is_empty()).cloned() else {
        return;
    };
    let marks = marks_of(&thread);
    let left = s.change_page.read_at + EVERY_MS - now_ms();
    if s.change_page.reading {
        return;
    }
    if s.change_page.marks.as_ref() == Some(&marks) && left > 0.0 {
        tx.wake_after(Duration::from_millis(left as u64 + 10));
        return;
    }
    s.change_page.marks = Some(marks);
    s.change_page.reading = true;
    run_job(s, move |client| Update::Pulls(ask(client, &thread)));
}

/// `track` for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client) {
    s.pulls = true;
    if let Some(thread) = crate::reviews::subject(s).cloned() {
        take(s, ask(client, &thread));
    }
}

pub fn take(s: &mut State, news: News) {
    s.change_page.reading = false;
    s.change_page.read_at = now_ms();
    if s.change_page.thread_id != news.thread_id {
        s.change_page.abouts.clear();
        s.change_page.previews.clear();
        s.change_page.thread_id = news.thread_id;
    }
    for (repository, about) in news.abouts {
        // What is on show stays when it could not be read again.
        if about.is_ok() || !matches!(s.change_page.abouts.get(&repository), Some(Ok(_))) {
            s.change_page.abouts.insert(repository, about);
        }
    }
    s.change_page.previews.extend(news.previews);
    if let Some(checks) = news.checks {
        s.data.checks = checks;
    }
}

/// The screen loads again, so the answers to earlier jobs do not come.
pub fn read_again(s: &mut State) {
    s.change_page.reading = false;
    s.change_page.marks = None;
}

/// A check on show runs, so its time counts up.
pub fn counts(s: &State) -> bool {
    let runs = |state: CheckState| state == CheckState::Pending;
    s.pulls
        && (s.data.checks.iter().any(|check| runs(check.state) && check.started_at.is_some())
            || s.data
                .change_checks
                .iter()
                .flat_map(|found| &found.checks)
                .any(|check| runs(check.state) && check.started_at.is_some()))
}

/// Reads the changes again after one did not load.
pub fn try_again(s: &mut State) {
    s.change_page.abouts.retain(|_, about| about.is_ok());
    read_again(s);
}
