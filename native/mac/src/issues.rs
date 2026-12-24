//! The Issues tab of the project chat (`Issues.ts`): the project's issues. What the panel holds, and the calls that change it.

use rune::{TextEdit, Tx};

use crate::app::{Route, State, Update, run_jobs};
use crate::generated::contract::{
    ChangeRequestState, CheckSummary, CommitRef, DeleteIssue, DeleteIssuePayload, GetProjectPayload, Issue, IssueState,
    ListChecks, ListChecksPayload, ListIssues, SaveIssue, SaveIssuePayload, SetIssueState, SetIssueStatePayload,
    StartIssue, StartIssuePayload, ThreadKind, ThreadState, ThreadSummary,
};
use crate::integrations::error_text;
use crate::rpc::Client;

/// The form of an issue: the issue it changes (`None`: a new one), its title and description.
pub struct Form {
    pub id: Option<String>,
    pub title: TextEdit,
    pub body: TextEdit,
}

#[derive(Default)]
pub struct Panel {
    /// The Issues tab is on show in place of the threads.
    pub open: bool,
    /// `None`: not read yet.
    pub issues: Option<Vec<Issue>>,
    /// The issue whose row is open.
    pub expanded: Option<String>,
    pub show_closed: bool,
    pub form: Option<Form>,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

/// What a job of the panel brought back.
pub enum News {
    Listed(Option<Vec<Issue>>),
    /// A change ended: why it failed, and the issues as they are now. `true`: the form's own change.
    Changed(Result<(), String>, Option<Vec<Issue>>, bool),
    /// A thread took an issue: show it. The flag says if there is room beside the chat.
    Started(String, bool),
}

/// Where an issue is, in the words the list shows (`issueStatus`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Status {
    Open,
    InProgress,
    Ready,
    Closed,
}

pub fn status(issue: &Issue, thread: Option<&ThreadSummary>) -> Status {
    if issue.state == IssueState::Closed {
        return Status::Closed;
    }
    match thread.map(|thread| thread.state) {
        None | Some(ThreadState::Resolved) => Status::Open,
        Some(ThreadState::ReadyForReview) => Status::Ready,
        Some(_) => Status::InProgress,
    }
}

/// Whether a thread has a change that is not merged yet (`hasOpenChange`).
/// An old thread has only the address of its pull request.
pub fn has_open_change(thread: &ThreadSummary) -> bool {
    thread.state != ThreadState::Resolved
        && match (&thread.changes, &thread.change) {
            (Some(changes), _) => {
                changes.iter().any(|change| change.state == ChangeRequestState::Open && change.closed != Some(true))
            }
            (None, Some(change)) => change.state == ChangeRequestState::Open,
            (None, None) => thread.pr_url.is_some(),
        }
}

/// Where the change that the page shows is, in a word (`changeWord`).
pub fn change_word(thread: &ThreadSummary) -> &'static str {
    let shown = thread.changes.iter().flatten().find(|change| change.url == thread.pr_url);
    let merged = |state: ChangeRequestState| state == ChangeRequestState::Merged;
    if shown.is_some_and(|change| change.closed == Some(true)) {
        return "Closed";
    }
    if shown.is_some_and(|change| merged(change.state)) || thread.change.as_ref().is_some_and(|c| merged(c.state)) {
        return "Merged";
    }
    match thread.state {
        ThreadState::Landing => "Merging",
        ThreadState::Resolved => "Merged",
        _ => "Open",
    }
}

/// The checks of the project's open change requests, for the Threads panel (`changeCommits`).
pub fn change_checks(client: &Client, project_id: &str, threads: &[ThreadSummary]) -> Vec<CheckSummary> {
    let commits: Vec<CommitRef> = threads
        .iter()
        .filter(|thread| thread.kind == ThreadKind::Worker && has_open_change(thread))
        .filter_map(|thread| {
            let change = thread.change.as_ref()?;
            Some(CommitRef { repository: change.repository.clone(), sha: change.head.clone()? })
        })
        .collect();
    if commits.is_empty() {
        return Vec::new();
    }
    client.call::<ListChecks>(&ListChecksPayload { project_id: project_id.to_owned(), commits }).unwrap_or_default()
}

/// Why an issue cannot be saved (`issueProblem`).
fn problem(title: &str, body: &str) -> Option<&'static str> {
    if title.trim().is_empty() {
        Some("Give the issue a title.")
    } else if title.trim().chars().count() > 200 {
        Some("Keep the title under 200 characters.")
    } else if body.chars().count() > 20_000 {
        Some("Keep the description under 20000 characters.")
    } else {
        None
    }
}

fn list(client: &Client, project_id: &str) -> Option<Vec<Issue>> {
    client.call::<ListIssues>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

fn project(s: &State) -> Option<String> {
    s.route.project_id().map(str::to_owned)
}

/// Shows the Issues tab, and reads the issues again.
pub fn show(s: &mut State) {
    s.panel_hidden = false;
    s.context.open = false;
    s.issues.open = true;
    s.page.open = None;
    let Some(id) = project(s) else { return };
    run_jobs(s, move |client, send| {
        let now = list(client, &id);
        send(Update::Issues(id, News::Listed(now)));
    });
}

/// `show` for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client, expanded: Option<&str>) {
    s.issues.open = true;
    let Some(id) = project(s) else { return };
    s.issues.issues = list(client, &id);
    s.issues.expanded = expanded.map(str::to_owned);
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route != Route::Project(project_id.to_owned()) {
        return;
    }
    match news {
        News::Listed(Some(now)) => s.issues.issues = Some(now),
        News::Listed(None) => {
            if s.issues.issues.is_none() {
                s.issues.notice = Some("The issues could not be read. Open the tab again.".into());
            }
        }
        News::Changed(result, now, form) => {
            s.issues.busy = false;
            if now.is_some() {
                s.issues.issues = now;
            }
            match result {
                Ok(()) if form => s.issues.form = None,
                Ok(()) => {}
                // What the person wrote stays in its form.
                Err(reason) => s.issues.notice = Some(reason),
            }
        }
        News::Started(thread_id, room) => {
            crate::beside::open_thread(s, room, project_id.to_owned(), thread_id);
        }
    }
}

/// Runs one change at a time, then reads the issues again.
fn change(s: &mut State, form: bool, job: impl FnOnce(&Client, &str) -> Result<(), String> + Send + 'static) {
    let Some(id) = project(s).filter(|_| !s.issues.busy) else { return };
    s.issues.busy = true;
    s.issues.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, &id);
        let now = list(client, &id);
        send(Update::Issues(id, News::Changed(result, now, form)));
    });
}

pub fn new_issue(s: &mut State, tx: &mut Tx) {
    s.issues.form = Some(Form { id: None, title: TextEdit::default(), body: TextEdit::default() });
    s.issues.notice = None;
    tx.focus("issue-title", false);
}

pub fn edit(s: &mut State, tx: &mut Tx, id: &str) {
    let Some(issue) = s.issues.issues.iter().flatten().find(|issue| issue.id == id) else { return };
    s.issues.form = Some(Form {
        id: Some(issue.id.clone()),
        title: TextEdit::new(issue.title.clone()),
        body: TextEdit::new(issue.body.clone()),
    });
    s.issues.notice = None;
    tx.focus("issue-title", false);
}

pub fn close_form(s: &mut State) {
    s.issues.form = None;
    s.issues.notice = None;
}

pub fn save(s: &mut State) {
    let Some(form) = &s.issues.form else { return };
    let (issue_id, title, body) = (form.id.clone(), form.title.text.clone(), form.body.text.clone());
    if let Some(problem) = problem(&title, &body) {
        s.issues.notice = Some(problem.into());
        return;
    }
    change(s, true, move |client, id| {
        let payload = SaveIssuePayload { project_id: id.to_owned(), issue_id, title, body };
        client.call::<SaveIssue>(&payload).map(drop).map_err(|e| error_text(e, "Could not save. Try again."))
    });
}

pub fn toggle(s: &mut State, id: &str) {
    s.issues.expanded = if s.issues.expanded.as_deref() == Some(id) { None } else { Some(id.to_owned()) };
}

pub fn set_state(s: &mut State, issue_id: String, state: IssueState) {
    change(s, false, move |client, id| {
        let payload = SetIssueStatePayload { project_id: id.to_owned(), issue_id, state };
        client.call::<SetIssueState>(&payload).map(drop).map_err(|e| error_text(e, "Could not save. Try again."))
    });
}

pub fn delete(s: &mut State, issue_id: String) {
    s.issues.expanded = None;
    change(s, false, move |client, id| {
        let payload = DeleteIssuePayload { project_id: id.to_owned(), issue_id };
        client.call::<DeleteIssue>(&payload).map_err(|e| error_text(e, "It was not deleted. Try again."))
    });
}

/// Starts a thread on the issue, then shows that thread.
pub fn start(s: &mut State, issue_id: String, room: bool) {
    let Some(id) = project(s).filter(|_| !s.issues.busy) else { return };
    s.issues.busy = true;
    s.issues.notice = None;
    run_jobs(s, move |client, send| {
        let payload = StartIssuePayload { project_id: id.clone(), issue_id };
        let started = client.call::<StartIssue>(&payload);
        let now = list(client, &id);
        let thread = started.as_ref().ok().and_then(|issue| issue.thread_id.clone());
        let result = started.map(drop).map_err(|e| error_text(e, "Could not start the thread. Try again."));
        if send(Update::Issues(id.clone(), News::Changed(result, now, false)))
            && let Some(thread_id) = thread
        {
            send(Update::Issues(id, News::Started(thread_id, room)));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_is_needed() {
        assert_eq!(problem("  ", ""), Some("Give the issue a title."));
        assert_eq!(problem("Fix sign-in", ""), None);
    }
}
