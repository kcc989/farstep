//! What a thread changed (`changesOf`). A thread keeps its changes in one list. One from before it
//! could have several keeps a single one in other fields, so read a thread's changes only here.

use std::borrow::Cow;

use crate::generated::contract::{
    ChangeRequestState, CheckSummary, CheckSummaryState, Num, Review, ThreadChange, ThreadState, ThreadSummary,
};

/// The thread's changes, also of a thread from before it could have several.
pub fn of(thread: &ThreadSummary) -> Cow<'_, [ThreadChange]> {
    if let Some(changes) = &thread.changes {
        return Cow::Borrowed(changes);
    }
    if let Some(change) = &thread.change {
        return Cow::Owned(vec![ThreadChange {
            repository: change.repository.clone(),
            branch: change.branch.clone(),
            base: change.base.clone(),
            head: change.head.clone(),
            commits: change.commits,
            files: change.files,
            insertions: change.insertions,
            deletions: change.deletions,
            state: change.state,
            base_state: change.base_state,
            patch: change.patch.clone(),
            url: None,
            closed: None,
        }]);
    }
    let pull = thread.pr_url.as_ref().map(|url| ThreadChange {
        repository: repository_at(url).unwrap_or_default().to_owned(),
        branch: thread.branch.clone().unwrap_or_default(),
        base: String::new(),
        head: thread.pr_head.clone(),
        commits: Num(0.0),
        files: Num(0.0),
        insertions: Num(0.0),
        deletions: Num(0.0),
        state: ChangeRequestState::Open,
        base_state: None,
        patch: None,
        url: Some(url.clone()),
        closed: None,
    });
    Cow::Owned(pull.into_iter().collect())
}

/// The repository in the web address of a pull request (`changeAt`).
fn repository_at(url: &str) -> Option<&str> {
    let (_, path) = url.split_once("://")?.1.split_once('/')?;
    ["/pull/", "/-/merge_requests/"].iter().find_map(|mark| path.split_once(mark)).map(|(name, _)| name)
}

/// A pull request that was closed without a merge keeps the state "open".
pub fn is_open(change: &ThreadChange) -> bool {
    change.state == ChangeRequestState::Open && change.closed != Some(true)
}

/// The one change that stands for all: the first that is open, else the first (`mainChangeOf`).
pub fn main_of(thread: &ThreadSummary) -> Option<ThreadChange> {
    let changes = of(thread);
    changes.iter().find(|change| is_open(change)).or(changes.first()).cloned()
}

/// Whether a thread has a change that is not merged yet (`hasOpenChange`).
pub fn has_open(thread: &ThreadSummary) -> bool {
    thread.state != ThreadState::Resolved && of(thread).iter().any(is_open)
}

/// Where a change is, in a word (`changeWord`).
pub fn word(thread: &ThreadSummary, change: &ThreadChange) -> &'static str {
    if change.state == ChangeRequestState::Merged {
        return "Merged";
    }
    if !is_open(change) {
        return "Closed";
    }
    match thread.state {
        ThreadState::Landing => "Merging",
        ThreadState::Resolved => "Merged",
        _ => "Open",
    }
}

/// How a status reads: something is wrong, it is the person's turn, or neither.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Tone {
    Danger,
    Signal,
    Quiet,
}

/// What the Threads panel says after a thread's open change (`changeStatus`). "Ready to merge" is
/// a promise: it needs checks that passed. The checks of a pull request are on its Git host, and
/// the panel does not ask for them.
pub fn status(thread: &ThreadSummary, checks: &[CheckSummary], reviews: &[Review], now: f64) -> Option<(String, Tone)> {
    let changes = of(thread);
    let open: Vec<_> = changes.iter().filter(|change| is_open(change)).collect();
    let state_of = |change: &&ThreadChange| {
        let of = |item: &&CheckSummary| item.repository == change.repository && Some(&item.sha) == change.head.as_ref();
        checks.iter().find(of).map(|item| item.state)
    };
    let states: Vec<_> = open.iter().map(state_of).collect();
    if states.contains(&Some(CheckSummaryState::Failure)) {
        return Some(("Checks failed".into(), Tone::Danger));
    }
    if states.contains(&Some(CheckSummaryState::Pending)) {
        return Some(("Checks running".into(), Tone::Quiet));
    }
    match thread.state {
        ThreadState::Landing => return Some(("Merging".into(), Tone::Quiet)),
        ThreadState::ReadyForReview => {}
        _ => return None,
    }
    let is_own = |review: &&Review| {
        review.thread_id == thread.id && open.iter().any(|change| change.repository == review.repository)
    };
    let own: Vec<_> = reviews.iter().filter(is_own).collect();
    match own.iter().map(|review| crate::reviews::open_problems(review)).sum::<usize>() {
        0 => {}
        1 => return Some(("1 open problem".into(), Tone::Danger)),
        count => return Some((format!("{count} open problems"), Tone::Danger)),
    }
    if own.iter().any(|review| crate::reviews::is_running(review, now)) {
        return Some(("In review".into(), Tone::Quiet));
    }
    let passed = states.iter().all(|state| *state == Some(CheckSummaryState::Success));
    Some((if passed { "Ready to merge" } else { "Ready for review" }.into(), Tone::Signal))
}

/// The number at the end of a pull request's address.
pub fn number(url: &str) -> &str {
    url.rsplit('/').next().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(more: serde_json::Value) -> ThreadSummary {
        let mut all = serde_json::json!({
            "id": "t", "projectId": "p", "kind": "worker", "title": "t", "state": "Idle", "waitingReason": null,
            "reauthUrl": null, "branch": "b", "prUrl": null, "model": null, "report": null, "updatedAt": 1,
        });
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value(all).unwrap()
    }

    fn change(repository: &str, more: serde_json::Value) -> serde_json::Value {
        let mut all = serde_json::json!({
            "repository": repository, "branch": "b", "base": "main", "head": "abc", "commits": 1, "files": 1,
            "insertions": 1, "deletions": 0, "state": "open", "url": null,
        });
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        all
    }

    #[test]
    fn reads_a_thread_from_before_it_could_have_several_changes() {
        let none = serde_json::json!({});
        assert!(of(&thread(none.clone())).is_empty());

        let stored = thread(serde_json::json!({ "change": change("notes", none) }));
        assert_eq!(main_of(&stored).unwrap().repository, "notes");

        for (url, repository) in [
            ("https://github.com/acme/app/pull/3", "acme/app"),
            ("https://git.example/team/web/app/-/merge_requests/3", "team/web/app"),
        ] {
            let pull = thread(serde_json::json!({ "prUrl": url, "prHead": "abc" }));
            let main = main_of(&pull).unwrap();
            assert_eq!((main.repository.as_str(), main.head.as_deref()), (repository, Some("abc")));
            assert!(has_open(&pull));
        }
    }

    #[test]
    fn a_closed_pull_request_is_not_open() {
        let url = "https://github.com/acme/app/pull/3";
        let closed = change("acme/app", serde_json::json!({ "url": url, "closed": true }));
        let only = thread(serde_json::json!({ "prUrl": url, "changes": [closed] }));
        assert!(!has_open(&only));
        assert_eq!(word(&only, &main_of(&only).unwrap()), "Closed");

        let both = thread(serde_json::json!({ "changes": [closed, change("notes", serde_json::json!({}))] }));
        assert_eq!(main_of(&both).unwrap().repository, "notes");
    }

    #[test]
    fn says_ready_to_merge_only_when_the_checks_passed_and_no_serious_problem_is_open() {
        let says = |url: Option<&str>, state: Option<&str>, severity: &str| {
            let ready = serde_json::json!({
                "state": "ReadyForReview", "changes": [change("notes", serde_json::json!({ "url": url }))],
            });
            let checks: Vec<CheckSummary> = state
                .map(|state| {
                    serde_json::from_value(serde_json::json!({
                        "repository": "notes", "sha": "abc", "state": state, "checks": [], "pipelineId": null,
                        "updatedAt": 1,
                    }))
                    .unwrap()
                })
                .into_iter()
                .collect();
            let review: Review = serde_json::from_value(serde_json::json!({
                "id": "r", "agentId": "code", "agentName": "Code review", "threadId": "t", "reviewerId": "v",
                "repository": "notes", "head": "abc", "state": "done", "summary": "", "problem": null,
                "findings": [{
                    "id": "f", "severity": severity, "title": "", "explanation": "", "path": "a.ts", "side": "new",
                    "line": 1, "code": "", "status": "open", "note": null,
                }],
                "rounds": 1, "startedAt": 1, "endedAt": 2,
            }))
            .unwrap();
            status(&thread(ready), &checks, &[review], 2.0).unwrap().0
        };
        assert_eq!(says(None, Some("success"), "medium"), "Ready to merge");
        assert_eq!(says(None, Some("success"), "high"), "1 open problem");
        assert_eq!(says(None, Some("failure"), "medium"), "Checks failed");
        // The panel does not know the checks of a pull request.
        assert_eq!(says(Some("https://github.com/acme/notes/pull/3"), None, "medium"), "Ready for review");
    }
}
