//! Review agents (`ReviewAgents.ts`): what they found in the change of the thread on show. The
//! project's own choice of them is in `in_force.rs`.

use crate::app::{Route, State, Update, entry_at, now_ms, run_jobs};
use crate::generated::contract::{
    Entry, Finding, FindingStatus, GetProjectPayload, ListReviewAgents, ListReviews, ListReviewsPayload, Num, Proof,
    ProofResult, Review, ReviewAgent, ReviewComment, ReviewKind, ReviewNoApp, ReviewRun, ReviewRunResult, ReviewState,
    SendMessage, SendReview, SendReviewPayload, SetFinding, SetFindingPayload, SetFindingPayloadStatus, Severity,
    StartReview, StartReviewPayload, ThreadChange, ThreadKind, ThreadState, ThreadSummary,
};
use crate::integrations::error_text;
use crate::reveal::steady_id;
use crate::rpc::Client;
use crate::ui::composer::money;
use crate::web::duration;

/// A review that runs longer than this was lost (`REVIEW_LOST_MS`).
const LOST_MS: f64 = 3_600_000.0;

/// The verifier (`VERIFIER_ID`).
pub const VERIFIER: &str = "verify";

/// Whether a review gives a proof, and not a list of findings (`isProof`).
pub fn is_proof(review: &Review) -> bool {
    review.kind == Some(ReviewKind::Verify) || review.agent_id == VERIFIER
}

/// One part of a reviewer's task: Markdown, drawn on its own.
#[derive(Debug, PartialEq)]
pub struct BriefPart<'a> {
    pub heading: Option<&'a str>,
    pub text: String,
}

/// The task that Farstep gives a reviewer, as people read it (`Brief`).
pub struct Brief<'a> {
    pub title: String,
    pub parts: Vec<BriefPart<'a>>,
}

/// The name in a line that is only `<name>`.
fn tag_in(line: &str) -> Option<&str> {
    let name = line.strip_prefix('<')?.strip_suffix('>')?;
    let fits =
        name.starts_with(|c: char| c.is_ascii_lowercase()) && name.chars().all(|c| c.is_ascii_lowercase() || c == '-');
    fits.then_some(name)
}

/// Takes the message that starts a reviewer apart (`briefOf`): Markdown would hide its tags with
/// the text after them, so a line "Name:" with a tag under it becomes a heading.
pub fn brief_of(message: &str) -> Brief<'_> {
    let (first, rest) = message.trim().split_once("\n\n").unwrap_or((message.trim(), ""));
    let mut parts = Vec::new();
    let mut lines: Vec<&str> = Vec::new();
    let mut heading = None;
    let mut tag: Option<&str> = None;
    for line in rest.split('\n') {
        let name = lines.last().and_then(|name| name.strip_suffix(':'));
        match (tag, tag_in(line), name) {
            (None, Some(opened), Some(name)) => {
                lines.pop();
                push_part(&mut parts, &mut lines, heading.take());
                heading = Some(name);
                tag = Some(opened);
            }
            (Some(open), ..) if line.strip_prefix("</").and_then(|end| end.strip_suffix('>')) == Some(open) => {
                push_part(&mut parts, &mut lines, heading.take());
                tag = None;
            }
            _ => lines.push(line),
        }
    }
    push_part(&mut parts, &mut lines, heading);
    Brief { title: without_thread(first), parts }
}

fn push_part<'a>(parts: &mut Vec<BriefPart<'a>>, lines: &mut Vec<&str>, heading: Option<&'a str>) {
    let text = lines.join("\n").trim().to_owned();
    lines.clear();
    if !text.is_empty() {
        parts.push(BriefPart { heading, text });
    }
}

/// The id of a thread says nothing to a person.
fn without_thread(line: &str) -> String {
    const NAMED: &str = " of the thread thr_";
    let Some((before, after)) = line.split_once(NAMED) else { return line.to_owned() };
    let rest = after.trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '_');
    format!("{before}{rest}")
}

/// What the change's card has open.
#[derive(Default)]
pub struct Card {
    /// The open finding: its review and its own id.
    pub expanded: Option<(String, String)>,
    /// The lines that show all that they have: reviews by id, and `CHECKS`.
    pub unfolded: Vec<String>,
    pub show_closed: bool,
    /// Scenarios that the thread was asked to keep, by id.
    pub kept: Vec<String>,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

/// The line of the checks in `Card::unfolded`.
pub const CHECKS: &str = "checks";

impl Card {
    pub fn is_unfolded(&self, id: &str) -> bool {
        self.unfolded.iter().any(|open| open == id)
    }

    pub fn toggle(&mut self, id: &str) {
        self.notice = None;
        if self.is_unfolded(id) {
            self.unfolded.retain(|open| open != id);
        } else {
            self.unfolded.push(id.to_owned());
        }
    }
}

/// What a job brought back.
pub enum News {
    /// The reviews of the thread on show.
    Listed(Vec<Review>),
    /// A change to a finding ended, or a review started: why it failed, and the reviews now.
    Changed(Result<(), String>, Option<Vec<Review>>),
}

pub fn is_running(review: &Review, now: f64) -> bool {
    review.state == ReviewState::Running && now - review.started_at.0 < LOST_MS
}

/// The findings still open, worst first (`openFindings`).
pub fn open_findings(review: &Review) -> Vec<&Finding> {
    let mut open: Vec<&Finding> =
        review.findings.iter().filter(|finding| finding.status == FindingStatus::Open).collect();
    open.sort_by_key(|finding| match finding.severity {
        Severity::High => 0,
        Severity::Medium => 1,
        Severity::Low => 2,
    });
    open
}

/// What the author has to solve before the change is good (`openProblems`).
pub fn open_problems(review: &Review) -> usize {
    let high = open_findings(review).into_iter().filter(|finding| finding.severity == Severity::High).count();
    high + proof_of(review).iter().filter(|item| item.result == ProofResult::Failed).count()
}

/// The run on show saw a scenario fail before it gave its result (`Review.failing`).
pub fn is_failing(review: &Review) -> bool {
    review.failing == Some(true)
}

/// The scenarios that the verifier played; empty for an agent that reads.
pub fn proof_of(review: &Review) -> &[Proof] {
    review.proof.as_deref().unwrap_or_default()
}

/// How the scenarios of one run ended, worst first (`proofCount`).
fn proof_text(proof: &[Proof]) -> String {
    let count = |result: ProofResult| proof.iter().filter(|item| item.result == result).count();
    match (count(ProofResult::Failed), count(ProofResult::Blocked)) {
        (0, 0) => format!("{} passed", proof.len()),
        (0, blocked) if blocked == proof.len() => format!("{blocked} not run"),
        (0, blocked) => format!("{} passed, {blocked} not run", proof.len() - blocked),
        (failed, _) => format!("{failed} of {} failed", proof.len()),
    }
}

/// How a review stands (`reviewLabel`).
pub fn state_text(review: &Review, now: f64) -> String {
    if is_failing(review) {
        let failed = proof_of(review).iter().filter(|item| item.result == ProofResult::Failed).count();
        let rest = if is_running(review, now) { "still checking" } else { "the rest not checked" };
        return format!("{failed} failed, {rest}");
    }
    if is_running(review, now) {
        if is_proof(review) {
            return "Checking".into();
        }
        return if review.rounds.0 == 0.0 { "Reviewing" } else { "Checking the fix" }.into();
    }
    match (review.state, open_findings(review).len()) {
        (ReviewState::Running | ReviewState::Failed, _) => "Did not finish".into(),
        (ReviewState::Skipped, _) => review.problem.clone().unwrap_or_else(|| "Skipped: no matching files".into()),
        (ReviewState::Done, _) if review.proof.is_some() => {
            let app = match review.no_app {
                None => "",
                Some(ReviewNoApp::Change) => ", app not run",
                Some(ReviewNoApp::Newest) => ", app not run again",
            };
            proof_text(proof_of(review)) + app
        }
        (ReviewState::Done, _) if review.no_app.is_some() => "Change read, app not run".into(),
        (ReviewState::Done, 0) => "Passed".into(),
        (ReviewState::Done, 1) => "1 open finding".into(),
        (ReviewState::Done, count) => format!("{count} open findings"),
    }
}

/// How long the run has gone on, or how long it took and what its container cost (`runTime`). A
/// skipped or lost one has no time.
pub fn run_time(review: &Review, now: f64) -> Option<String> {
    let running = is_running(review, now);
    let end = if running { Some(now) } else { review.ended_at.map(|end| end.0) };
    let cost = review.container_usd.filter(|_| !running);
    end.filter(|_| review.state != ReviewState::Skipped).map(|end| {
        let time = duration(end - review.started_at.0);
        cost.map_or_else(|| time.clone(), |usd| format!("{time} · {}", money(usd.0)))
    })
}

/// What stays of a review when its next run starts (`runOf`). `None`: it did not run.
fn run_of(review: &Review, now: f64) -> Option<ReviewRun> {
    let done = review.state == ReviewState::Done;
    let good =
        open_findings(review).is_empty() && proof_of(review).iter().all(|item| item.result == ProofResult::Passed);
    let result = match (done || is_failing(review), good) {
        // The findings and the proof of a run with no result are those of the run before it.
        (true, _) if open_problems(review) > 0 => ReviewRunResult::Failed,
        (true, true) => ReviewRunResult::Passed,
        _ => ReviewRunResult::Partial,
    };
    let stopped = is_running(review, now);
    (review.state != ReviewState::Skipped).then(|| ReviewRun {
        change: review.change.clone(),
        head: review.head.clone(),
        label: if stopped { "Stopped for newer work".into() } else { state_text(review, now) },
        result,
        started_at: review.started_at,
        // A run that still goes on ends now, for the next one. When a lost run ended, nobody knows.
        ended_at: if stopped { Some(Num(now)) } else { review.ended_at },
        container_usd: review.container_usd,
    })
}

/// Whether a review or a run of `change` is about the one that `key` names (`isAbout`). Nobody
/// knows which change one from before this was kept read, so it stays with the `newest`.
pub fn is_about(change: Option<&str>, key: &str, newest: bool) -> bool {
    change.map_or(newest, |change| change == key)
}

/// The runs of a review that ended and are about one change, newest first (`runsAbout`).
pub fn runs_about(review: &Review, key: &str, newest: bool, now: f64) -> Vec<ReviewRun> {
    // On the card of an earlier change, the last run is one of those before.
    let last = (!newest && is_about(review.change.as_deref(), key, newest)).then(|| run_of(review, now)).flatten();
    let before = review.runs.iter().flatten().filter(|run| is_about(run.change.as_deref(), key, newest)).cloned();
    let mut runs: Vec<ReviewRun> = before.chain(last).collect();
    runs.reverse();
    runs
}

/// Names one run in the chat of a reviewer.
#[derive(Debug, Clone, PartialEq)]
pub enum RunAt {
    /// The entry with its task.
    Entry(String),
    /// Its start in the review.
    Started(f64),
}

/// One run in the chat of a reviewer. It starts with the task that Farstep gave (`ChatRun`).
#[derive(Debug, Clone, PartialEq)]
pub struct ChatRun {
    /// The entry with the task.
    pub id: String,
    /// Where that entry is among the others.
    start: usize,
    pub at: f64,
    /// "Run 2 · #12 · 4f9c2d1 · 3 passed" (`runName`).
    pub name: String,
    started_at: Option<f64>,
}

/// The start of the commit's name in a task: "The commit 4f9c2d17a0b3 is checked out in …".
fn commit_in(task: &str) -> Option<&str> {
    let commit = task.lines().find_map(|line| line.strip_prefix("The commit ")?.split_once(" is checked out"))?.0;
    (commit.len() >= 7 && commit.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(commit)
}

/// The runs in a reviewer's chat, oldest first (`chatRuns`). `changes`: all of the thread that made
/// them.
pub fn chat_runs(entries: &[Entry], review: Option<&Review>, changes: &[ThreadChange], now: f64) -> Vec<ChatRun> {
    /// The clocks of two servers differ by less than this.
    const CLOCKS_MS: f64 = 5000.0;
    let last = review.and_then(|review| Some(ReviewRun { label: state_text(review, now), ..run_of(review, now)? }));
    let known: Vec<&ReviewRun> =
        review.and_then(|review| review.runs.as_ref()).into_iter().flatten().chain(&last).collect();
    let tasks = entries.iter().enumerate().filter_map(|(start, entry)| match entry {
        Entry::User { text, relayed: Some(_), .. } => Some((start, entry, text)),
        _ => None,
    });
    let runs = tasks.enumerate().map(|(index, (start, entry, text))| {
        let (at, head) = (entry_at(entry), commit_in(text));
        let is_same = |commit: &str| head.is_some_and(|head| commit.starts_with(head));
        let same: Vec<_> = known.iter().filter(|run| is_same(&run.head)).collect();
        // One commit can have several runs. A task that was sent again came before its start.
        let run = same.iter().rfind(|run| run.started_at.0 <= at + CLOCKS_MS).or(same.first());
        let read = changes.iter().find(|change| change.head.as_deref().is_some_and(is_same)).map(crate::changes::key);
        let change = run.and_then(|run| run.change.clone()).or(read).filter(|key| !key.is_empty());
        let parts = [
            Some(format!("Run {}", index + 1)),
            change.map(|key| if key.contains("://") { format!("#{}", crate::changes::number(&key)) } else { key }),
            head.map(|head| head.chars().take(7).collect()),
            run.map(|run| run.label.clone()),
        ];
        ChatRun {
            id: steady_id(entry).to_owned(),
            start,
            at,
            name: parts.into_iter().flatten().collect::<Vec<_>>().join(" · "),
            started_at: run.map(|run| run.started_at.0),
        }
    });
    runs.collect()
}

/// The run that `wanted` names, else the newest, by its index; and which entries are of it
/// (`pickRun`).
pub fn pick_run(runs: &[ChatRun], entries: usize, wanted: Option<&RunAt>) -> (usize, std::ops::Range<usize>) {
    let found = wanted.and_then(|wanted| {
        runs.iter().rposition(|run| match wanted {
            RunAt::Entry(id) => run.id == *id,
            RunAt::Started(at) => run.started_at == Some(*at),
        })
    });
    let index = found.unwrap_or(runs.len().saturating_sub(1));
    let start = if index == 0 { 0 } else { runs[index].start };
    (index, start..runs.get(index + 1).map_or(entries, |next| next.start))
}

/// The verifier's result is about another commit than the newest one, `head` (`isOldProof`).
pub fn is_old_proof(review: &Review, head: Option<&str>) -> bool {
    !proof_of(review).is_empty() && head.is_some() && review.proof_head.as_deref() != head
}

/// For the thread of a reviewer: the review it works on, which says whose change it reads.
pub fn read_by<'a>(reviews: &'a [Review], thread_id: &str) -> Option<&'a Review> {
    reviews.iter().find(|review| review.reviewer_id == thread_id)
}

/// What the bar, the tabs and the panel of a thread's page are about (`subjectOf`): for the thread
/// of a reviewer, the one whose change it reads.
pub fn subject(s: &State) -> Option<&ThreadSummary> {
    let Route::Thread(_, id) = &s.route else { return s.data.thread.as_ref() };
    let author = read_by(&s.data.reviews, id).map(|review| &review.thread_id);
    let original = author.and_then(|author| s.data.threads.iter().find(|thread| &thread.id == author));
    original.or(s.data.thread.as_ref())
}

/// The id of `subject`, also before its summary is here.
pub fn subject_id(s: &State) -> Option<String> {
    subject(s).map(|thread| thread.id.clone()).or_else(|| crate::app::thread_on_show(s))
}

/// Changes what this app knows of `subject`, until the server says it too.
pub fn change_subject(s: &mut State, change: impl Fn(&mut ThreadSummary)) {
    let Some(id) = subject_id(s) else { return };
    s.data.threads.iter_mut().chain(&mut s.data.thread).filter(|thread| thread.id == id).for_each(change);
}

/// Whether these reviews are of the change that the thread `thread_id` made or reads.
pub fn are_of(reviews: &[Review], thread_id: &str) -> bool {
    reviews.iter().any(|review| review.thread_id == thread_id || review.reviewer_id == thread_id)
}

pub fn list(client: &Client, project_id: &str, thread_id: &str) -> Option<Vec<Review>> {
    let payload = ListReviewsPayload { project_id: project_id.to_owned(), thread_id: Some(thread_id.to_owned()) };
    client.call::<ListReviews>(&payload).ok()
}

/// Whether a person can write in this thread (`takesMessages`): a reviewer works alone.
pub fn takes_messages(thread: &ThreadSummary) -> bool {
    thread.kind != ThreadKind::Reviewer
}

/// Whether the thread on show takes no messages.
pub fn read_only(s: &State) -> bool {
    s.data.thread.as_ref().is_some_and(|thread| !takes_messages(thread))
}

/// The review that the reviewer's thread on show works on, and if it can run again now.
pub fn of_reviewer(s: &State) -> Option<(&Review, bool)> {
    let own = s.data.thread.as_ref()?;
    let review = s.data.reviews.iter().find(|review| review.reviewer_id == own.id)?;
    let open = s.data.threads.iter().any(|thread| thread.id == review.thread_id && crate::changes::has_open(thread));
    let on = s.data.review_agents.iter().any(|agent| agent.id == review.agent_id && agent.enabled);
    let again = open && on && own.state != ThreadState::Working && !is_running(review, s.now);
    Some((review, again))
}

/// Runs the review of the reviewer's thread on show again, on the newest commit.
pub fn run_again(s: &mut State) {
    let Some((review, _)) = of_reviewer(s) else { return };
    let payload = StartReviewPayload { thread_id: review.thread_id.clone(), agent_id: Some(review.agent_id.clone()) };
    change(s, move |client, _| {
        client.call::<StartReview>(&payload).map(drop).map_err(|e| error_text(e, "It did not start. Try again."))
    });
}

/// The reviews of all changes of a project, when the Threads panel could call one of them ready.
pub fn of_project(client: &Client, project_id: &str, threads: &[ThreadSummary]) -> Vec<Review> {
    let is_ready =
        |thread: &ThreadSummary| thread.state == ThreadState::ReadyForReview && crate::changes::has_open(thread);
    if !threads.iter().any(is_ready) {
        return Vec::new();
    }
    let payload = ListReviewsPayload { project_id: project_id.to_owned(), thread_id: None };
    client.call::<ListReviews>(&payload).unwrap_or_default()
}

pub fn agents(client: &Client, project_id: &str) -> Vec<ReviewAgent> {
    client.call::<ListReviewAgents>(&GetProjectPayload { project_id: project_id.to_owned() }).unwrap_or_default()
}

/// Applies what a job of the screen on show brought back.
pub fn take(s: &mut State, news: News) {
    match news {
        News::Listed(now) => s.data.reviews = now,
        News::Changed(result, now) => {
            s.reviews.busy = false;
            s.reviews.notice = result.err();
            if let Some(now) = now {
                s.data.reviews = now;
            }
        }
    }
}

/// Runs one change to the reviews of the thread on show, then reads them again.
fn change(s: &mut State, job: impl FnOnce(&Client, &str) -> Result<(), String> + Send + 'static) {
    let Route::Thread(project_id, thread_id) = s.route.clone() else { return };
    if s.reviews.busy {
        return;
    }
    // Beside a reviewer's chat, the card is still that of the thread that made the change.
    let thread_id = subject_id(s).unwrap_or(thread_id);
    s.reviews.busy = true;
    s.reviews.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, &thread_id);
        let now = list(client, &project_id, &thread_id);
        send(Update::Reviews(News::Changed(result, now)));
    });
}

/// Checks the newest commit now: with one agent, or with each one that reads and is on.
pub fn start(s: &mut State, agent_id: Option<String>) {
    change(s, move |client, thread_id| {
        let payload = StartReviewPayload { thread_id: thread_id.to_owned(), agent_id: agent_id.clone() };
        client
            .call::<StartReview>(&payload)
            .map(drop)
            .map_err(|e| error_text(e, "The review did not start. Try again."))
    });
}

/// Two agents can use the same id for a scenario. The verifier keeps the keys that the scripted flows press.
pub fn proof_key(review: &Review, item: &Proof) -> String {
    if review.agent_id == VERIFIER { item.id.clone() } else { format!("{}-{}", review.agent_id, item.id) }
}

/// Asks the thread to put a scenario of the verifier into the repository (`keepText`).
pub fn keep(s: &mut State, key: String, item: &Proof) {
    if s.reviews.busy {
        return;
    }
    let text = format!(
        "Add this scenario to the acceptance checks of this repository, in a Markdown file under .farstep/acceptance, \
         as a \"## \" heading with the text below it. Put it in the file that fits, or in a new one. Change nothing \
         else.\n\n## {}\n{}",
        item.title, item.text
    );
    s.reviews.kept.push(key);
    change(s, move |client, thread_id| {
        client
            .call::<SendMessage>(&crate::app::message(thread_id.to_owned(), text, None))
            .map(drop)
            .map_err(|e| error_text(e, "The message was not sent. Try again."))
    });
}

pub fn set_finding(s: &mut State, review_id: String, finding_id: String, status: SetFindingPayloadStatus) {
    change(s, move |client, thread_id| {
        let payload = SetFindingPayload { thread_id: thread_id.to_owned(), review_id, finding_id, status };
        client
            .call::<SetFinding>(&payload)
            .map(drop)
            .map_err(|e| error_text(e, "The finding was not changed. Try again."))
    });
}

/// Sends one finding to the thread's agent, as a comment on its line.
pub fn ask_for_fix(s: &mut State, repository: &str, finding: &Finding) {
    let repository = repository.to_owned();
    let text: String = format!("{}\n{}", finding.title, finding.explanation).chars().take(4000).collect();
    let comment = ReviewComment {
        path: finding.path.clone(),
        side: finding.side,
        line: finding.line,
        code: finding.code.clone(),
        text,
    };
    let request_id = format!("mac-review-{}-{}", finding.id, now_ms() as u64);
    s.reviews.expanded = None;
    change(s, move |client, thread_id| {
        let payload = SendReviewPayload {
            page: None,
            thread_id: thread_id.to_owned(),
            request_id,
            comments: vec![comment],
            note: String::new(),
            repository: Some(Some(repository)),
            change: None,
        };
        client.call::<SendReview>(&payload).map(drop).map_err(|e| error_text(e, "The finding was not sent. Try again."))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same message as in `ReviewAgent.test.ts`.
    #[test]
    fn a_brief_hides_no_text_behind_a_tag() {
        let message = [
            "Check the change \"Add import\" of the thread thr_a1b2 in kcc989/notes.",
            "The commit abc is checked out in /workspace/notes.",
            "What the author was asked to do:\n<task>\nImport notes:\n<b>\n\n```sh\nbun dev\n</task>",
            "Your notes:\n<how-to-run>\n- `bun dev`\n</how-to-run>",
            "Open findings:\n- f1",
        ]
        .join("\n\n");
        let brief = brief_of(&message);
        let part = |heading, text: &str| BriefPart { heading, text: text.to_owned() };
        assert_eq!(brief.title, "Check the change \"Add import\" in kcc989/notes.");
        assert_eq!(
            brief.parts,
            [
                part(None, "The commit abc is checked out in /workspace/notes."),
                part(Some("What the author was asked to do"), "Import notes:\n<b>\n\n```sh\nbun dev"),
                part(Some("Your notes"), "- `bun dev`"),
                part(None, "Open findings:\n- f1"),
            ]
        );
    }

    /// The same cases as in `ReviewAgent.test.ts`.
    #[test]
    fn the_runs_of_each_change_are_apart() {
        let ran = |head: &str, change: Option<&str>| {
            let mut run = serde_json::json!({ "head": head, "label": "Passed", "result": "passed", "startedAt": 0 });
            if let Some(change) = change {
                run["change"] = change.into();
            }
            run
        };
        let review: Review = serde_json::from_value(serde_json::json!({
            "id": "r", "agentId": "verify", "agentName": "Verifier", "threadId": "t", "reviewerId": "r",
            "repository": "a/b", "head": "new", "state": "done", "summary": "", "problem": null, "findings": [],
            "rounds": 1, "startedAt": 0, "endedAt": 1, "change": "#2",
            "runs": [ran("old", None), ran("a", Some("#1")), ran("b", Some("#2")), ran("c", Some("#2"))],
        }))
        .unwrap();
        let heads = |key: &str, newest: bool| -> Vec<String> {
            runs_about(&review, key, newest, 2.0).into_iter().map(|run| run.head).collect()
        };
        assert_eq!(heads("#2", true), ["c", "b", "old"]);
        assert_eq!(heads("#1", false), ["a"]);
        assert_eq!(heads("#2", false), ["new", "c", "b"]);
    }

    /// The same cases as in `ReviewAgent.test.ts`.
    #[test]
    fn a_reviewers_chat_is_one_part_for_each_run() {
        let url = |number: u32| format!("https://github.com/a/b/pull/{number}");
        let task = |id: &str, at: u32, commit: &str| {
            let text = format!("Check the change.\n\nThe commit {commit} is checked out in /workspace/b.");
            serde_json::json!({ "_tag": "User", "id": id, "at": at, "text": text, "relayed": "review" })
        };
        let says = |id: &str| serde_json::json!({ "_tag": "Assistant", "id": id, "at": 0, "text": "" });
        let entries: Vec<Entry> = serde_json::from_value(serde_json::json!([
            task("t1", 0, "aaaaaaaa"),
            says("x"),
            task("t2", 20, "bbbbbbbb"),
            says("y"),
            task("t3", 90_000, "bbbbbbbb"),
            says("z"),
        ]))
        .unwrap();
        let review: Review = serde_json::from_value(serde_json::json!({
            "id": "r", "agentId": "verify", "agentName": "Verifier", "threadId": "t", "reviewerId": "r",
            "repository": "a/b", "head": "bbbbbbbbbb", "state": "done", "summary": "", "problem": null,
            "findings": [], "rounds": 1, "startedAt": 90_000, "endedAt": 90_001, "change": url(2),
            "runs": [{ "change": url(2), "head": "bbbbbbbbbb", "label": "1 of 2 failed", "result": "failed", "startedAt": 10 }],
        }))
        .unwrap();
        // The first run is from before runs were kept, so only its commit tells which change it read.
        let first: ThreadChange = serde_json::from_value(serde_json::json!({
            "repository": "a/b", "branch": "b", "base": "main", "head": "aaaaaaaaaa", "commits": 1, "files": 1,
            "insertions": 1, "deletions": 0, "state": "merged", "url": url(1),
        }))
        .unwrap();
        let runs = chat_runs(&entries, Some(&review), &[first], 90_001.0);
        let names: Vec<_> = runs.iter().map(|run| run.name.as_str()).collect();
        assert_eq!(
            names,
            ["Run 1 · #1 · aaaaaaa", "Run 2 · #2 · bbbbbbb · 1 of 2 failed", "Run 3 · #2 · bbbbbbb · Passed"]
        );
        assert_eq!(pick_run(&runs, 6, None), (2, 4..6));
        assert_eq!(pick_run(&runs, 6, Some(&RunAt::Started(10.0))), (1, 2..4));
        assert_eq!(pick_run(&runs, 6, Some(&RunAt::Entry("t1".into()))), (0, 0..2));
        assert_eq!(pick_run(&[], 6, None), (0, 0..6));
    }
}
