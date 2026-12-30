//! What a thread changed (`changesOf`). A thread keeps its changes in one list. One from before it
//! could have several keeps a single one in other fields, so read a thread's changes only here.

use std::borrow::Cow;

use crate::generated::contract::{
    ChangeRequestState, Check, CheckState, CheckSummary, InboxChange, InboxChangeTone, MergeRecord, Merges, Num,
    QueuedMerge, QueuedMergeState, Review, ThreadChange, ThreadChangeChecksState as Checks, ThreadNowKind, ThreadState,
    ThreadStatus, ThreadStatusGroup, ThreadSummary,
};
use crate::thread_menu::{is_aside, is_due};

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
            number: change.number,
            url: None,
            closed: None,
            merged_by: None,
            checks: None,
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
        number: None,
        url: Some(url.clone()),
        closed: None,
        merged_by: None,
        checks: None,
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

/// The changes that newer ones of the thread replaced, oldest first (`earlierOf`).
pub fn earlier_of(thread: &ThreadSummary) -> &[ThreadChange] {
    thread.earlier.as_deref().unwrap_or_default()
}

/// How a review names the change that it read (`changeKey`).
pub fn key(change: &ThreadChange) -> String {
    let counted = || change.number.map(|number| format!("#{}", number.0)).unwrap_or_default();
    change.url.clone().unwrap_or_else(counted)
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

/// The checks of the newest commit of a change stored in Farstep.
pub fn checks_of<'a>(checks: &'a [CheckSummary], change: &ThreadChange) -> Option<&'a CheckSummary> {
    checks.iter().find(|item| item.repository == change.repository && Some(&item.sha) == change.head.as_ref())
}

/// What a check, a list and the inbox say while a person has to approve a deploy on the Git host.
pub const WAITS_FOR_APPROVAL: &str = "Waits for approval";

/// What a pending check does when it is no running test.
#[derive(Clone, Copy, PartialEq)]
pub enum Aside {
    /// It deploys the preview. A person can look at the change and merge it meanwhile (`isDeploying`).
    Preview,
    /// It does not run: a person has to approve it on the Git host first (`isWaiting`).
    Approval,
}

/// Nothing of a commit's checks runs or failed but the deploy of its preview (`onlyPreviewLeft`).
fn only_preview_left(found: &CheckSummary) -> bool {
    let is_preview = |check: &Check| check.preview == Some(true);
    let is_fine = |check: &Check| match check.state {
        CheckState::Failure => false,
        CheckState::Pending => is_preview(check),
        _ => true,
    };
    found.state == Checks::Pending && found.checks.iter().any(is_preview) && found.checks.iter().all(is_fine)
}

/// How the checks of one change ended, each with what it is beside a test, and in a few words (`checksResult`).
pub fn checks_result(checks: &[(CheckState, Option<Aside>)]) -> (CheckState, String) {
    let pending = |aside| checks.iter().filter(|check| **check == (CheckState::Pending, Some(aside))).count();
    let waiting = pending(Aside::Approval);
    if !checks.is_empty() && pending(Aside::Preview) == checks.len() {
        return (CheckState::Pending, "Deploying preview".into());
    }
    let is_aside = |check: &(CheckState, Option<Aside>)| check.0 == CheckState::Pending && check.1.is_some();
    let count = |state: CheckState| checks.iter().filter(|check| check.0 == state && !is_aside(check)).count();
    let (failed, runs, passed) = (count(CheckState::Failure), count(CheckState::Pending), count(CheckState::Success));
    if failed > 0 {
        return (CheckState::Failure, format!("{failed} of {} failed", checks.len()));
    }
    if runs > 0 {
        return (CheckState::Pending, format!("{runs} of {} running", checks.len()));
    }
    let skipped = count(CheckState::Neutral);
    if waiting > 0 {
        let parts = [(passed, "passed"), (skipped, "skipped")].into_iter().filter(|(count, _)| *count > 0);
        let parts = parts.map(|(count, word)| format!("{count} {word}"));
        let verb = if waiting == 1 { "waits" } else { "wait" };
        let parts: Vec<_> = parts.chain([format!("{waiting} {verb} for approval")]).collect();
        return (CheckState::Pending, parts.join(", "));
    }
    match (passed, skipped) {
        (_, 0) => (CheckState::Success, format!("{passed} passed")),
        (0, skipped) => (CheckState::Neutral, format!("{skipped} skipped")),
        (_, skipped) => (CheckState::Success, format!("{passed} passed, {skipped} skipped")),
    }
}

/// Finished, and a person says what happens to the change: it is not in the merge queue yet
/// (`isForReview`).
fn is_for_review(thread: &ThreadSummary, queue: &[QueuedMerge]) -> bool {
    let queued = || queue.iter().any(|entry| entry.thread_id == thread.id);
    thread.state == ThreadState::ReadyForReview && !is_aside(thread) && has_open(thread) && !queued()
}

/// The thread has an answer to read, whatever else it needs (`isUnread`).
pub fn is_unread(thread: &ThreadSummary) -> bool {
    thread.unread.is_some() && thread.state != ThreadState::Working && !is_aside(thread)
}

/// The merge of one change of a thread, while Farstep still has its record (`recordOf`).
pub fn record_of<'a>(
    merges: Option<&'a Merges>,
    thread: &ThreadSummary,
    change: &ThreadChange,
) -> Option<&'a MergeRecord> {
    let merged = |one: &ThreadChange| one.state == ChangeRequestState::Merged;
    if !merged(change) {
        return None;
    }
    let same = |repository: &str| repository.eq_ignore_ascii_case(&change.repository);
    // An older record does not name its change, so it counts only when there is one to choose from.
    let changes = of(thread);
    let all = changes.iter().chain(earlier_of(thread));
    let alone = all.filter(|one| merged(one) && same(&one.repository)).count() == 1;
    merges?.records.iter().find(|record| {
        let its = record.change.as_ref().map_or(alone, |name| *name == key(change));
        record.thread_id == thread.id && same(&record.repository) && its
    })
}

/// Marks each change as merged that has a record of its merge (`withMerged`). The threads and the
/// merges are read at different times: without this, a change that left the queue because it merged
/// is ready to merge again until the next read of the threads. Returns whether the threads were old.
pub fn mark_merged(threads: &mut [ThreadSummary], records: &[MergeRecord]) -> bool {
    let mut old = false;
    for thread in threads {
        let own: Vec<_> = records.iter().filter(|record| record.thread_id == thread.id).collect();
        let is_in = |change: &ThreadChange| {
            let key = key(change);
            let its = |record: &&MergeRecord| {
                record.change.as_ref() == Some(&key) && record.repository.eq_ignore_ascii_case(&change.repository)
            };
            is_open(change) && !key.is_empty() && own.iter().any(its)
        };
        if own.is_empty() || !of(thread).iter().any(is_in) {
            continue;
        }
        let mut changes = of(thread).into_owned();
        for change in changes.iter_mut().filter(|change| is_in(change)) {
            change.state = ChangeRequestState::Merged;
        }
        thread.changes = Some(changes);
        old = true;
    }
    old
}

/// The reviews of a thread's open changes.
fn reviews_of<'a>(thread: &'a ThreadSummary, reviews: &'a [Review]) -> impl Iterator<Item = &'a Review> {
    reviews.iter().filter(move |review| {
        let is_its = |change: &ThreadChange| is_open(change) && change.repository == review.repository;
        review.thread_id == thread.id && of(thread).iter().any(is_its)
    })
}

/// A review of an open change runs: a merge is best left until it ends (`isInReview`).
pub fn in_review(thread: &ThreadSummary, reviews: &[Review], now: f64) -> bool {
    reviews_of(thread, reviews).any(|review| crate::reviews::is_running(review, now))
}

/// What the lists say after a thread's open change (`changeStatus`), with no tone when nobody has
/// to do anything. "Ready to merge" is a promise: it needs checks that passed. The checks of a pull
/// request come with the change itself, as last read from its Git host. While only the preview of a
/// change deploys, the change is the person's to look at.
pub fn status_of(
    thread: &ThreadSummary,
    checks: &[CheckSummary],
    reviews: &[Review],
    now: f64,
) -> Option<(String, Option<InboxChangeTone>)> {
    let changes = of(thread);
    let open: Vec<_> = changes.iter().filter(|change| is_open(change)).collect();
    let state_of = |change: &&ThreadChange| {
        let own = change.checks.as_ref().filter(|own| Some(&own.sha) == change.head.as_ref());
        own.map(|own| own.state).or_else(|| {
            // With no state it is ready to look at, but not "Ready to merge".
            checks_of(checks, change).filter(|found| !only_preview_left(found)).map(|found| found.state)
        })
    };
    let states: Vec<_> = open.iter().map(state_of).collect();
    if states.contains(&Some(Checks::Failure)) {
        return Some(("Checks failed".into(), Some(InboxChangeTone::Danger)));
    }
    // Nothing runs, and a person has to approve the rest on the Git host.
    let waits = |change: &&&ThreadChange| {
        let own = change.checks.as_ref().filter(|own| Some(&own.sha) == change.head.as_ref());
        own.is_some_and(|own| own.state == Checks::Pending && own.waits == Some(true))
    };
    let waiting = open.iter().filter(waits).count();
    if states.iter().filter(|state| **state == Some(Checks::Pending)).count() > waiting {
        return Some(("Checks running".into(), None));
    }
    match thread.state {
        ThreadState::Landing => return Some(("Merging".into(), None)),
        ThreadState::ReadyForReview => {}
        _ => return None,
    }
    match reviews_of(thread, reviews).map(crate::reviews::open_problems).sum::<usize>() {
        0 => {}
        1 => return Some(("1 open problem".into(), Some(InboxChangeTone::Danger))),
        count => return Some((format!("{count} open problems"), Some(InboxChangeTone::Danger))),
    }
    if in_review(thread, reviews, now) {
        return Some(("In review".into(), None));
    }
    if waiting > 0 {
        return Some((WAITS_FOR_APPROVAL.into(), Some(InboxChangeTone::Signal)));
    }
    let passed = states.iter().all(|state| *state == Some(Checks::Success));
    Some((if passed { "Ready to merge" } else { "Ready for review" }.into(), Some(InboxChangeTone::Signal)))
}

/// How long a finished change waits for its checks and reviews before it is the person's anyway.
const CHECK_MS: f64 = 60.0 * 60_000.0;

/// Nothing to decide yet: the change comes to the person when its checks and reviews end
/// (`isStillChecked`).
fn is_still_checked(thread: &ThreadSummary, status: Option<&str>, now: f64) -> bool {
    matches!(status, Some("Checks running" | "In review")) && now - thread.updated_at.0 < CHECK_MS
}

/// How the merge of a change in the queue goes (`MERGE_WORDS`).
fn merge_word(state: QueuedMergeState) -> &'static str {
    match state {
        QueuedMergeState::Merging => "Merging",
        QueuedMergeState::Fixing => "Fixing before merge",
        QueuedMergeState::Waiting => "Waiting to merge",
    }
}

/// The one status of a thread, in the Threads tab, at the top of the thread, in the project chat and in
/// the search (`threadStatus`). The words never say something else than the group: a change that merges
/// is not "Ready for review".
pub fn thread_status(
    thread: &ThreadSummary,
    checks: &[CheckSummary],
    reviews: &[Review],
    queue: &[QueuedMerge],
    now: f64,
) -> ThreadStatus {
    use ThreadStatusGroup::{Idle, Resolved, Waiting, Working};
    let is = |group, text: &str| ThreadStatus { group, text: text.to_owned() };
    if thread.state == ThreadState::Resolved {
        return is(Resolved, "Resolved");
    }
    let change = is_for_review(thread, queue).then(|| status_of(thread, checks, reviews, now)).flatten();
    // Set aside by the person: it asks for nothing until its reminder is due.
    let asks = !is_aside(thread) && (thread.state == ThreadState::WaitingOnYou || is_due(thread));
    match change {
        Some((text, _)) if !asks && is_still_checked(thread, Some(&text), now) => return is(Working, &text),
        // With no tone the change asks for nothing, but the thread does.
        Some((text, Some(_))) => return is(Waiting, &text),
        Some(_) => return is(Waiting, "Waiting on you"),
        None if asks => return is(Waiting, "Waiting on you"),
        None => {}
    }
    if let Some(queued) = queue.iter().find(|item| item.thread_id == thread.id) {
        return is(Working, merge_word(queued.state));
    }
    if thread.state == ThreadState::Landing {
        return is(Working, merge_word(QueuedMergeState::Merging));
    }
    let group = if thread.state == ThreadState::Working { Working } else { Idle };
    // One that runs no turn says what it waits for.
    let waits = thread.now.as_ref().filter(|now| !matches!(now.kind, ThreadNowKind::Task | ThreadNowKind::Command));
    match waits {
        Some(now) => is(group, &now.title),
        None => is(group, if group == Working { "Working" } else { "Idle" }),
    }
}

/// The one status of a thread's open change over the message box.
pub struct ChipStatus {
    pub text: String,
    pub danger: bool,
    pub note: Option<String>,
}

/// How its merge goes, else a problem or what still runs (`chipStatus`). `None`: nothing to say,
/// because the Merge button beside it says that it is ready.
pub fn chip_status(
    thread: &ThreadSummary,
    checks: &[CheckSummary],
    reviews: &[Review],
    queue: &[QueuedMerge],
    now: f64,
) -> Option<ChipStatus> {
    let calm = |text: &str, note| Some(ChipStatus { text: text.to_owned(), danger: false, note });
    if let Some(queued) = queue.iter().find(|item| item.thread_id == thread.id) {
        return calm(merge_word(queued.state), Some(queued.note.clone()));
    }
    if thread.state == ThreadState::Landing {
        return calm("Merging", None);
    }
    // A problem counts also while the thread works on it or waits for a person.
    let at_rest = ThreadSummary { state: ThreadState::ReadyForReview, ..thread.clone() };
    let (text, tone) = status_of(&at_rest, checks, reviews, now)?;
    let danger = tone == Some(InboxChangeTone::Danger);
    (tone != Some(InboxChangeTone::Signal) || text == WAITS_FOR_APPROVAL).then_some(ChipStatus {
        text,
        danger,
        note: None,
    })
}

/// Whether a person has something to look at in the headline of `standing`.
#[derive(Clone, Copy, PartialEq)]
pub enum Standing {
    Danger,
    /// Only a person's yes is missing.
    Ready,
    Calm,
}

/// The headline at the top of the tab with the thread's changes: `chip_status`, and words also when
/// nothing is in the way (`standing` in `ChangeStatus.ts`).
pub fn standing(
    thread: &ThreadSummary,
    checks: &[CheckSummary],
    reviews: &[Review],
    queue: &[QueuedMerge],
    now: f64,
) -> (String, Standing) {
    if let Some(status) = chip_status(thread, checks, reviews, queue, now) {
        return (status.text, if status.danger { Standing::Danger } else { Standing::Calm });
    }
    match thread.state {
        ThreadState::Working => ("The agent works on it".into(), Standing::Calm),
        ThreadState::WaitingOnYou => ("Waits for you".into(), Standing::Calm),
        // Only a thread that is ready has the Merge button that these words promise.
        ThreadState::ReadyForReview => {
            let text = status_of(thread, checks, reviews, now).map_or_else(|| "Open".into(), |(text, _)| text);
            (text, Standing::Ready)
        }
        _ => ("Open".into(), Standing::Calm),
    }
}

/// The open changes of a thread in one line (`openChangeOf`).
pub fn open_change(
    thread: &ThreadSummary,
    checks: &[CheckSummary],
    reviews: &[Review],
    now: f64,
) -> Option<InboxChange> {
    let changes = of(thread);
    let open: Vec<_> = changes.iter().filter(|change| is_open(change)).collect();
    let first = open.first()?;
    let (status, tone) = status_of(thread, checks, reviews, now).unwrap_or_default();
    Some(InboxChange {
        url: first.url.clone().filter(|_| open.len() == 1),
        number: first.number.filter(|_| open.len() == 1),
        count: Num(open.len() as f64),
        insertions: Num(open.iter().map(|change| change.insertions.0).sum()),
        deletions: Num(open.iter().map(|change| change.deletions.0).sum()),
        // The merge would wait for that approval too, so it comes first.
        ready: tone == Some(InboxChangeTone::Signal) && status != WAITS_FOR_APPROVAL,
        status,
        tone,
    })
}

/// The number at the end of a pull request's address.
pub fn number(url: &str) -> &str {
    url.rsplit('/').next().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same cases as in `Checks.test.ts`.
    #[test]
    fn a_skipped_check_does_not_count_as_passed() {
        use CheckState::{Failure, Neutral, Pending, Success};
        let is = |states: &[CheckState], state, says: &str| {
            let checks: Vec<_> = states.iter().map(|state| (*state, None)).collect();
            assert!(checks_result(&checks) == (state, says.to_owned()), "{says}");
        };
        is(&[Success, Pending, Failure], Failure, "1 of 3 failed");
        is(&[Success, Pending], Pending, "1 of 2 running");
        is(&[Neutral, Neutral, Success, Success], Success, "2 passed, 2 skipped");
        is(&[Neutral], Neutral, "1 skipped");
        // The deploy of a preview is no check that somebody waits for.
        assert!(checks_result(&[(Success, None), (Pending, Some(Aside::Preview))]) == (Success, "1 passed".into()));
        assert!(checks_result(&[(Pending, Some(Aside::Preview))]) == (Pending, "Deploying preview".into()));
        // Nor is a deploy that a person has to approve first.
        let approve = (Pending, Some(Aside::Approval));
        assert!(checks_result(&[(Success, None), approve]) == (Pending, "1 passed, 1 waits for approval".into()));
        assert!(checks_result(&[(Pending, None), approve]) == (Pending, "1 of 2 running".into()));
    }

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

    /// The same case as in `ChangeStatus.test.ts`.
    #[test]
    fn a_change_with_a_record_of_its_merge_is_not_open() {
        let url = "https://github.com/acme/notes/pull/3";
        let record: MergeRecord = serde_json::from_value(serde_json::json!({
            "id": "m", "threadId": "t", "title": "t", "repository": "acme/notes", "change": url, "commit": "def",
            "allowed": { "_tag": "Person", "by": null }, "at": 1, "after": "pending", "problem": null,
            "revertThreadId": null, "dismissed": false,
        }))
        .unwrap();
        let ready = |url: &str| {
            let pull = change("acme/notes", serde_json::json!({ "url": url }));
            vec![thread(serde_json::json!({ "state": "ReadyForReview", "changes": [pull] }))]
        };
        let mut merged = ready(url);
        assert!(mark_merged(&mut merged, std::slice::from_ref(&record)));
        assert!(!has_open(&merged[0]));
        // The next change of the same thread is still to merge.
        let mut next = ready("https://github.com/acme/notes/pull/4");
        assert!(!mark_merged(&mut next, std::slice::from_ref(&record)));
        assert!(has_open(&next[0]));
        // The thread on show has its own copy, and the server can send an old one again.
        let merges = serde_json::from_value(serde_json::json!({
            "rules": {
                "project": { "mode": "ask", "needsChecks": true, "needsProof": false, "maxLines": null, "askPaths": [] },
                "repositories": {},
            },
            "grant": null, "queue": [], "held": [], "records": [record],
        }));
        let mut data = crate::app::Data { merges: Some(merges.unwrap()), ..Default::default() };
        let old = crate::generated::contract::ThreadEvent::Summary { thread: ready(url).remove(0) };
        crate::app::apply(&mut data, old);
        assert!(!has_open(data.thread.as_ref().unwrap()));
    }

    #[test]
    fn says_ready_to_merge_only_when_the_checks_passed_and_no_serious_problem_is_open() {
        let says = |more: serde_json::Value, state: Option<&str>, severity: &str| {
            let ready = serde_json::json!({ "state": "ReadyForReview", "changes": [change("notes", more)] });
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
            open_change(&thread(ready), &checks, &[review], 2.0).unwrap().status
        };
        let stored = serde_json::json!({});
        assert_eq!(says(stored.clone(), Some("success"), "medium"), "Ready to merge");
        assert_eq!(says(stored.clone(), Some("success"), "high"), "1 open problem");
        assert_eq!(says(stored, Some("failure"), "medium"), "Checks failed");
        // The checks of a pull request count only for the commit they ran on.
        let pull = |sha: &str| {
            serde_json::json!({
                "url": "https://github.com/acme/notes/pull/3", "checks": { "sha": sha, "state": "success", "at": 1 },
            })
        };
        assert_eq!(says(pull("abc"), None, "medium"), "Ready to merge");
        assert_eq!(says(pull("old"), None, "medium"), "Ready for review");
    }

    /// The same case as in `ChangeStatus.test.ts`.
    #[test]
    fn a_deploy_that_waits_for_an_approval_offers_no_merge() {
        let checks = serde_json::json!({ "sha": "abc", "state": "pending", "at": 1, "waits": true });
        let url = "https://github.com/acme/notes/pull/3";
        let pull = change("notes", serde_json::json!({ "url": url, "checks": checks }));
        let ready = thread(serde_json::json!({ "state": "ReadyForReview", "changes": [pull] }));
        let line = open_change(&ready, &[], &[], 2.0).unwrap();
        assert_eq!((line.status.as_str(), line.ready), (WAITS_FOR_APPROVAL, false));
        assert_eq!(chip_status(&ready, &[], &[], &[], 2.0).unwrap().text, WAITS_FOR_APPROVAL);
    }

    /// The same cases as in `ChangeStatus.test.ts`.
    #[test]
    fn a_change_does_not_wait_for_its_preview() {
        let says = |test: &str| {
            let ready = thread(serde_json::json!({
                "state": "ReadyForReview", "changes": [change("notes", serde_json::json!({}))],
            }));
            let checks: CheckSummary = serde_json::from_value(serde_json::json!({
                "repository": "notes", "sha": "abc", "state": "pending", "pipelineId": null, "updatedAt": 1,
                "checks": [
                    { "name": "test", "state": test, "seconds": null },
                    { "name": "ship", "state": "pending", "seconds": null, "preview": true },
                ],
            }))
            .unwrap();
            open_change(&ready, &[checks], &[], 2.0).unwrap().status
        };
        assert_eq!(says("success"), "Ready for review");
        assert_eq!(says("pending"), "Checks running");
    }

    /// The same cases as in `ChangeStatus.test.ts`.
    #[test]
    fn says_one_thing_about_a_thread() {
        let says = |more: serde_json::Value, state: &str, queued: bool, now: f64| {
            let mut all = serde_json::json!({
                "state": "ReadyForReview", "changes": [change("notes", serde_json::json!({}))],
            });
            all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let checks: CheckSummary = serde_json::from_value(serde_json::json!({
                "repository": "notes", "sha": "abc", "state": state, "checks": [], "pipelineId": null, "updatedAt": 1,
            }))
            .unwrap();
            let entry: QueuedMerge = serde_json::from_value(serde_json::json!({
                "id": "t:notes", "threadId": "t", "title": "t", "repository": "notes", "state": "merging", "note": "",
                "allowed": { "_tag": "Rule" }, "at": 1,
            }))
            .unwrap();
            let queue: Vec<_> = queued.then_some(entry).into_iter().collect();
            let status = thread_status(&thread(all), &[checks], &[], &queue, now);
            format!("{:?}: {}", status.group, status.text)
        };
        let none = || serde_json::json!({});
        let deploy = serde_json::json!({ "kind": "deploy", "title": "Waits for the deploy", "startedAt": 1 });
        assert_eq!(says(none(), "success", false, 2.0), "Waiting: Ready to merge");
        assert_eq!(says(none(), "failure", false, 2.0), "Waiting: Checks failed");
        assert_eq!(says(none(), "pending", false, 2.0), "Working: Checks running");
        assert_eq!(says(none(), "pending", false, 7_200_000.0), "Waiting: Waiting on you");
        assert_eq!(says(none(), "success", true, 2.0), "Working: Merging");
        let asks = serde_json::json!({ "state": "WaitingOnYou" });
        assert_eq!(says(asks, "success", true, 2.0), "Waiting: Waiting on you");
        let aside = serde_json::json!({ "reminder": { "at": 9, "due": false } });
        assert_eq!(says(aside, "success", false, 2.0), "Idle: Idle");
        let rests = serde_json::json!({ "state": "Idle", "now": deploy });
        assert_eq!(says(rests, "none", false, 2.0), "Idle: Waits for the deploy");
        let over = serde_json::json!({ "state": "Resolved", "now": deploy });
        assert_eq!(says(over, "none", false, 2.0), "Resolved: Resolved");
    }
}
