//! Review agents (`ReviewAgents.ts`): what they found in the change of the thread on show, and
//! the project's list of them in its settings.

use rune::TextEdit;

use crate::app::{Route, State, Update, now_ms, run_jobs};
use crate::generated::contract::{
    DeleteReviewAgent, DeleteReviewAgentPayload, Finding, FindingStatus, GetProjectPayload, ListReviewAgents,
    ListReviews, ListReviewsPayload, ListRunNotes, ModelChoice, Proof, ProofResult, Review, ReviewAgent,
    ReviewAgentKind, ReviewComment, ReviewRun, ReviewRunResult, ReviewState, RunNotes, SaveReviewAgent,
    SaveReviewAgentPayload, SaveRunNotes, SaveRunNotesPayload, SendMessage, SendReview, SendReviewPayload, SetFinding,
    SetFindingPayload, SetFindingPayloadStatus, Severity, StartReview, StartReviewPayload, ThreadKind, ThreadState,
    ThreadSummary,
};
use crate::integrations::error_text;
use crate::rpc::Client;

/// A review that runs longer than this was lost (`REVIEW_LOST_MS`).
const LOST_MS: f64 = 3_600_000.0;

/// Times the findings may go back to the thread (`MAX_REVIEW_ROUNDS`).
pub const MAX_ROUNDS: u32 = 3;

/// The agent that runs the change (`VERIFIER.id`).
pub const VERIFIER: &str = "verify";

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

/// The form of a review agent.
pub struct Form {
    pub id: String,
    pub kind: Option<ReviewAgentKind>,
    pub is_new: bool,
    pub name: TextEdit,
    pub instructions: TextEdit,
    /// Only for the verifier: how to run each repository, as it was and as it is written now.
    pub notes: Vec<(RunNotes, TextEdit)>,
    pub paths: TextEdit,
    pub model: Option<ModelChoice>,
    /// With no `model`: one from another vendor than the model that made the change.
    pub other_vendor: bool,
    pub enabled: bool,
    pub fix: bool,
}

/// The section "Review agents" of the project's settings.
#[derive(Default)]
pub struct Agents {
    pub form: Option<Form>,
    pub notice: Option<String>,
    pub busy: bool,
}

/// What a job brought back.
pub enum News {
    /// The reviews of the thread on show.
    Listed(Vec<Review>),
    /// A change to a finding ended, or a review started: why it failed, and the reviews now.
    Changed(Result<(), String>, Option<Vec<Review>>),
    /// The agents were saved, with what is known about running the project when that changed.
    Saved(Saved),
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
    if is_running(review, now) {
        if review.agent_id == VERIFIER {
            return "Running the app".into();
        }
        return if review.rounds.0 == 0.0 { "Reviewing" } else { "Checking the fix" }.into();
    }
    match (review.state, open_findings(review).len()) {
        (ReviewState::Running | ReviewState::Failed, _) => "Did not finish".into(),
        (ReviewState::Skipped, _) => review.problem.clone().unwrap_or_else(|| "Skipped: no matching files".into()),
        (ReviewState::Done, _) if review.proof.is_some() => proof_text(proof_of(review)),
        (ReviewState::Done, 0) => "Passed".into(),
        (ReviewState::Done, 1) => "1 open finding".into(),
        (ReviewState::Done, count) => format!("{count} open findings"),
    }
}

/// What stays of a review when its next run starts (`runOf`). `None`: it did not run.
fn run_of(review: &Review, now: f64) -> Option<ReviewRun> {
    let done = review.state == ReviewState::Done;
    let good =
        open_findings(review).is_empty() && proof_of(review).iter().all(|item| item.result == ProofResult::Passed);
    let result = match (done, good) {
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

/// The verifier's result is about another commit than the newest one, `head` (`isOldProof`).
pub fn is_old_proof(review: &Review, head: Option<&str>) -> bool {
    !proof_of(review).is_empty() && head.is_some() && review.proof_head.as_deref() != head
}

/// The newest commit of the thread's change to this repository, when it is known.
pub fn head_of(thread: &ThreadSummary, repository: &str) -> Option<String> {
    crate::changes::of(thread).iter().find(|change| change.repository == repository)?.head.clone()
}

/// The result that a person must know of first.
pub struct Worst<'a> {
    pub name: &'a str,
    pub label: String,
    pub good: bool,
    /// How many other reviews ended.
    pub more: usize,
}

/// A problem, then a review with no full result, then what is good (`worstResult`).
pub fn worst_result<'a>(thread: &ThreadSummary, reviews: &'a [Review], now: f64) -> Option<Worst<'a>> {
    let ended: Vec<&Review> =
        reviews.iter().filter(|review| !is_running(review, now) && review.state != ReviewState::Skipped).collect();
    let old = |review: &Review| is_old_proof(review, head_of(thread, &review.repository).as_deref());
    let rank = |review: &Review| {
        let blocked = proof_of(review).iter().any(|item| item.result == ProofResult::Blocked);
        let partial = old(review) || review.state != ReviewState::Done || !open_findings(review).is_empty() || blocked;
        if open_problems(review) > 0 { 0 } else { 1 + usize::from(!partial) }
    };
    let first = ended.iter().min_by_key(|review| rank(review))?;
    let commit = if old(first) { ", older commit" } else { "" };
    Some(Worst {
        name: &first.agent_name,
        label: format!("{}{commit}", state_text(first, now)),
        good: rank(first) == 2,
        more: ended.len() - 1,
    })
}

/// What a review that runs does, for a person who may not know of it (`runningText`).
pub fn running_text(review: &Review) -> String {
    let does = if review.agent_id == VERIFIER { "testing" } else { "reading" };
    format!("{} is {does} this change", review.agent_name)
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

pub fn run_notes(client: &Client, project_id: &str) -> Vec<RunNotes> {
    client.call::<ListRunNotes>(&GetProjectPayload { project_id: project_id.to_owned() }).unwrap_or_default()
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
        News::Saved(result) => {
            s.review_agents.busy = false;
            match result {
                Ok((now, notes)) => {
                    s.data.review_agents = now;
                    if let Some(notes) = notes {
                        s.data.run_notes = notes;
                    }
                    s.review_agents.form = None;
                }
                // What the person wrote stays in its form.
                Err(reason) => s.review_agents.notice = Some(reason),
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
pub fn start(s: &mut State, agent_id: Option<&'static str>) {
    change(s, move |client, thread_id| {
        let payload = StartReviewPayload { thread_id: thread_id.to_owned(), agent_id: agent_id.map(str::to_owned) };
        client
            .call::<StartReview>(&payload)
            .map(drop)
            .map_err(|e| error_text(e, "The review did not start. Try again."))
    });
}

/// Asks the thread to put a scenario of the verifier into the repository (`keepText`).
pub fn keep(s: &mut State, item: &Proof) {
    if s.reviews.busy {
        return;
    }
    let text = format!(
        "Add this scenario to the acceptance checks of this repository, in a Markdown file under .farstep/acceptance, \
         as a \"## \" heading with the text below it. Put it in the file that fits, or in a new one. Change nothing \
         else.\n\n## {}\n{}",
        item.title, item.text
    );
    s.reviews.kept.push(item.id.clone());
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
            thread_id: thread_id.to_owned(),
            request_id,
            comments: vec![comment],
            note: String::new(),
            repository: Some(Some(repository)),
        };
        client.call::<SendReview>(&payload).map(drop).map_err(|e| error_text(e, "The finding was not sent. Try again."))
    });
}

/// The patterns of the form's field, split at commas and lines.
fn paths_of(text: &str) -> Vec<String> {
    text.split(['\n', ',']).map(str::trim).filter(|item| !item.is_empty()).map(str::to_owned).collect()
}

pub fn edit(s: &mut State, agent: Option<&ReviewAgent>) {
    s.review_agents.notice = None;
    let notes = match agent.and_then(|agent| agent.kind) {
        Some(ReviewAgentKind::Verify) => {
            s.data.run_notes.iter().map(|known| (known.clone(), TextEdit::new(known.text.clone()))).collect()
        }
        _ => Vec::new(),
    };
    s.review_agents.form = Some(match agent {
        Some(agent) => Form {
            id: agent.id.clone(),
            kind: agent.kind,
            is_new: false,
            name: TextEdit::new(agent.name.clone()),
            instructions: TextEdit::new(agent.instructions.clone()),
            notes,
            paths: TextEdit::new(agent.paths.join(", ")),
            model: agent.model.clone(),
            other_vendor: agent.model.is_none() && agent.other_vendor == Some(true),
            enabled: agent.enabled,
            fix: agent.fix,
        },
        None => Form {
            id: format!("agent-{:x}", now_ms() as u64),
            kind: None,
            is_new: true,
            name: TextEdit::default(),
            instructions: TextEdit::default(),
            notes,
            paths: TextEdit::default(),
            model: None,
            other_vendor: false,
            enabled: true,
            fix: true,
        },
    });
}

type Saved = Result<(Vec<ReviewAgent>, Option<Vec<RunNotes>>), String>;

fn save_agents(s: &mut State, job: impl FnOnce(&Client, &str) -> Saved + Send + 'static) {
    let Route::ReviewAgents(project_id) = s.route.clone() else { return };
    if s.review_agents.busy {
        return;
    }
    s.review_agents.busy = true;
    s.review_agents.notice = None;
    run_jobs(s, move |client, send| {
        send(Update::Reviews(News::Saved(job(client, &project_id))));
    });
}

/// Saves an agent, and how to run the repositories where the person wrote it.
fn save_agent(s: &mut State, agent: ReviewAgent, notes: Vec<(String, String)>) {
    save_agents(s, move |client, project_id| {
        let failed = |e| error_text(e, "Could not save. Try again.");
        let mut known = None;
        for (repository, text) in notes {
            let payload = SaveRunNotesPayload { project_id: project_id.to_owned(), repository, text };
            known = Some(client.call::<SaveRunNotes>(&payload).map_err(failed)?);
        }
        let payload = SaveReviewAgentPayload { project_id: project_id.to_owned(), agent };
        client.call::<SaveReviewAgent>(&payload).map(|agents| (agents, known)).map_err(failed)
    });
}

pub fn save(s: &mut State) {
    let Some(form) = &s.review_agents.form else { return };
    // The server says what is wrong with a name or with the instructions.
    let agent = ReviewAgent {
        id: form.id.clone(),
        kind: form.kind,
        name: form.name.text.trim().to_owned(),
        instructions: form.instructions.text.clone(),
        enabled: form.enabled,
        fix: form.fix,
        paths: paths_of(&form.paths.text),
        model: form.model.clone(),
        other_vendor: Some(form.other_vendor),
    };
    let written = form
        .notes
        .iter()
        .filter(|(known, edit)| known.text != edit.text)
        .map(|(known, edit)| (known.repository.clone(), edit.text.clone()))
        .collect();
    save_agent(s, agent, written);
}

pub fn toggle(s: &mut State, agent: &ReviewAgent) {
    save_agent(s, ReviewAgent { enabled: !agent.enabled, ..agent.clone() }, Vec::new());
}

pub fn delete(s: &mut State) {
    let Some(agent_id) = s.review_agents.form.as_ref().map(|form| form.id.clone()) else { return };
    save_agents(s, move |client, project_id| {
        client
            .call::<DeleteReviewAgent>(&DeleteReviewAgentPayload { project_id: project_id.to_owned(), agent_id })
            .map(|agents| (agents, None))
            .map_err(|e| error_text(e, "It was not deleted. Try again."))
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
}
