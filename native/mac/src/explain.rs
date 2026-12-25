//! Pages that explain a change (`Explain.ts`): the newest one for each change of the thread on show.

use crate::app::{State, Update, run_jobs};
use crate::changes;
use crate::generated::contract::{
    ExplainChange, ExplainChangePayload, Explanation, ListExplanations, ListExplanationsPayload, ThreadChange,
    ThreadState, ThreadSummary,
};
use crate::integrations::error_text;
use crate::rpc::Client;

/// The lines on the change's card.
#[derive(Default)]
pub struct Card {
    pub notice: Option<String>,
    /// A call runs: the buttons wait.
    pub busy: bool,
}

/// What a job brought back.
pub enum News {
    /// The pages of the thread on show.
    Listed(Vec<Explanation>),
    /// The thread was asked for a page, or why it was not.
    Asked(Result<(), String>),
}

/// One change of a thread.
pub struct Target {
    /// The repository, for a thread with changes in several.
    pub repository: Option<String>,
    pub head: Option<String>,
    pub open: bool,
}

/// The changes of a thread. Only one of several has the name of its repository.
pub fn targets(thread: &ThreadSummary) -> Vec<Target> {
    let changes = changes::of(thread);
    let several = changes.len() > 1;
    let target = |change: &ThreadChange| Target {
        repository: several.then(|| change.repository.clone()),
        head: change.head.clone(),
        open: change.head.is_some() && changes::is_open(change) && thread.state != ThreadState::Resolved,
    };
    changes.iter().map(target).collect()
}

pub fn list(client: &Client, project_id: &str, thread_id: &str) -> Option<Vec<Explanation>> {
    let payload = ListExplanationsPayload { project_id: project_id.to_owned(), thread_id: Some(thread_id.to_owned()) };
    client.call::<ListExplanations>(&payload).ok()
}

/// Applies what a job of the screen on show brought back.
pub fn take(s: &mut State, news: News) {
    match news {
        News::Listed(now) => s.data.explanations = now,
        News::Asked(result) => {
            s.explain.busy = false;
            s.explain.notice = result.err();
        }
    }
}

/// Asks the thread that made a change for a page about its newest commit.
pub fn ask(s: &mut State, thread_id: String, repository: Option<String>) {
    if s.explain.busy {
        return;
    }
    s.explain.busy = true;
    s.explain.notice = None;
    run_jobs(s, move |client, send| {
        let result = client
            .call::<ExplainChange>(&ExplainChangePayload { thread_id, repository })
            .map_err(|e| error_text(e, "The thread did not get the message. Try again."));
        send(Update::Explain(News::Asked(result)));
    });
}

/// Opens the page beside the chat, where the diff may be on show.
pub fn open(s: &mut State, artifact_id: String) {
    crate::review::close(s);
    crate::page::show_listed(s, artifact_id);
}
