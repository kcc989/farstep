//! Review agents (`ReviewAgents.ts`): what they found, on the card of a thread's change.

use rune::{El, col, el, row};

use super::composer::money;
use super::parts::{button, elevate, icon, label, quiet_button, shared_files, spinner, step_link};
use crate::app::{State, ago, thread_on_show};
use crate::changes;
use crate::generated::contract::{
    Finding, FindingStatus, Proof, ProofResult, ProofSource, Review, ReviewKind, ReviewRun, ReviewRunResult,
    ReviewState, SetFindingPayloadStatus, Severity, ThreadChange, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::reviews::{self, RunAt, VERIFIER};
use crate::theme::{mono, sans};
use crate::web::duration;

/// `.review-agent-note`.
fn note(text: &str, danger: bool, p: &Palette) -> El {
    label(text, sans(tokens::TYPE_META, 18.125, 400.0), if danger { p.danger.c() } else { p.ink2.c() })
        .wrap_anywhere()
        .w_full()
}

/// `.finding-detail`: what goes wrong, and what the owner can do.
fn detail(s: &State, p: &Palette, review: &Review, finding: &Finding) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let waits = |element: El| if s.reviews.busy { element.opacity(0.45) } else { element };
    let set = |text: &str, key: &str, status: SetFindingPayloadStatus| {
        let (review_id, finding_id) = (review.id.clone(), finding.id.clone());
        waits(quiet_button(p, text))
            .key(format!("finding-{key}-{}", finding.id))
            .on_press(move |s: &mut State| reviews::set_finding(s, review_id.clone(), finding_id.clone(), status))
    };
    let why = finding.note.as_ref().map(|why| {
        let word = if finding.status == FindingStatus::Fixed { "Fixed" } else { "Dismissed" };
        label(format!("{word}: {why}"), small, p.ink3.c()).wrap_anywhere().w_full()
    });
    let actions = match finding.status {
        FindingStatus::Open => {
            let (sent, repository) = (finding.clone(), review.repository.clone());
            let ask = waits(button(p, "Ask for a fix", false, 32.0))
                .key(format!("finding-fix-{}", finding.id))
                .help("Ask the thread's agent to fix this")
                .on_press(move |s: &mut State| reviews::ask_for_fix(s, &repository, &sent));
            Some(row().gap(6.0).child(ask).child(set("Dismiss", "dismiss", SetFindingPayloadStatus::Dismissed)))
        }
        FindingStatus::Dismissed => {
            Some(row().ml(-12.0).child(set("Open again", "reopen", SetFindingPayloadStatus::Open)))
        }
        FindingStatus::Fixed => None,
    };
    col()
        .w_full()
        .pt(2.0)
        .pb(8.0)
        .pl(56.0)
        .gap(8.0)
        .child(label(&finding.explanation, small, p.ink.c()).wrap_anywhere().w_full())
        .children(why)
        .children(actions)
}

/// `severityMark`.
pub fn severity_word(severity: Severity, p: &Palette) -> (&'static str, rune::Color) {
    match severity {
        Severity::High => ("High", p.danger.c()),
        Severity::Medium => ("Medium", p.ink.c()),
        Severity::Low => ("Low", p.ink3.c()),
    }
}

/// `.finding`: the severity, the title and the place of one finding.
fn finding_row(s: &State, p: &Palette, review: &Review, finding: &Finding) -> El {
    let key = (review.id.clone(), finding.id.clone());
    let expanded = s.reviews.expanded.as_ref() == Some(&key);
    let (word, ink) = severity_word(finding.severity, p);
    let closed = finding.status != FindingStatus::Open;
    let file = finding.path.rsplit('/').next().unwrap_or(&finding.path);
    let head = row()
        .key(format!("finding-{}-{}", review.id, finding.id))
        .w_full()
        .py(6.0)
        .gap(8.0)
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().w(48.0).child(label(
            word,
            sans(tokens::TYPE_MICRO, 17.409, 600.0),
            if closed { p.ink3.c() } else { ink },
        )))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(2.0)
                .child(
                    label(&finding.title, sans(13.0, 18.2, 500.0), if closed { p.ink3.c() } else { p.ink.c() })
                        .wrap_anywhere()
                        .w_full(),
                )
                .child(
                    label(format!("{file}:{}", finding.line.0), mono(tokens::TYPE_MICRO, 16.0, 400.0), p.ink3.c())
                        .truncate(),
                ),
        )
        .on_press(move |s: &mut State| {
            s.reviews.notice = None;
            s.reviews.expanded = if s.reviews.expanded.as_ref() == Some(&key) { None } else { Some(key.clone()) };
        });
    col().w_full().child(head).children(expanded.then(|| detail(s, p, review, finding)))
}

/// What the verifier did and saw for one scenario.
fn proof_detail(s: &State, p: &Palette, open: bool, id: &str, item: &Proof) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    // A long word, as one line of JSON is, breaks inside the box.
    let output = (!item.output.is_empty()).then(|| {
        el().w_full().py(10.0).px(12.0).radius(tokens::RADIUS_CONTROL).fill(p.sunken.c()).child(
            label(&item.output, mono(tokens::TYPE_MICRO, 16.5, 400.0), p.ink.c())
                .wrap_anywhere()
                .w_full()
                .selectable(true),
        )
    });
    let source = match item.source {
        ProofSource::Project => "Acceptance check",
        ProofSource::Change => "Acceptance check, new in this change",
        ProofSource::Task => "Written from the task",
    };
    let keep = (open && item.source == ProofSource::Task && item.result == ProofResult::Passed).then(|| {
        let asked = s.reviews.kept.iter().any(|kept| kept == id);
        let keep = button(p, if asked { "Asked" } else { "Keep as an acceptance check" }, false, 32.0)
            .key(format!("proof-keep-{id}"))
            .help("Your agent adds it to the repository, so later changes get it too");
        let (key, kept) = (id.to_owned(), item.clone());
        row().child(if asked || s.reviews.busy {
            keep.opacity(0.45)
        } else {
            keep.on_press(move |s: &mut State| reviews::keep(s, key.clone(), &kept))
        })
    });
    col()
        .w_full()
        .pt(2.0)
        .pb(8.0)
        .pl(56.0)
        .gap(8.0)
        .child(label(&item.text, small, p.ink3.c()).wrap_anywhere().w_full())
        .child(label(&item.notes, small, p.ink.c()).wrap_anywhere().w_full())
        .children(shared_files(s, p, &item.shots))
        .children(output)
        .child(label(source, small, p.ink3.c()).wrap())
        .children(keep)
}

/// One scenario that the verifier played, and its result.
fn proof_row(s: &State, p: &Palette, open: bool, review: &Review, item: &Proof) -> El {
    let id = reviews::proof_key(review, item);
    let key = (review.id.clone(), item.id.clone());
    let expanded = s.reviews.expanded.as_ref() == Some(&key);
    let (word, ink) = match item.result {
        ProofResult::Passed => ("Passed", p.ink3.c()),
        ProofResult::Failed => ("Failed", p.danger.c()),
        ProofResult::Blocked => ("Not run", p.ink.c()),
    };
    let head = row()
        .key(format!("proof-{id}"))
        .w_full()
        .py(6.0)
        .gap(8.0)
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().w(48.0).child(label(word, sans(tokens::TYPE_MICRO, 17.409, 600.0), ink)))
        .child(
            label(&item.title, sans(13.0, 18.2, 500.0), p.ink.c()).wrap_anywhere().grow(1.0).flex_basis(0.0).min_w(0.0),
        )
        .on_press(move |s: &mut State| {
            s.reviews.notice = None;
            s.reviews.expanded = if s.reviews.expanded.as_ref() == Some(&key) { None } else { Some(key.clone()) };
        });
    col().w_full().child(head).children(expanded.then(|| proof_detail(s, p, open, &id, item)))
}

/// `.review-agent`: one part of a change's card, with a line above it.
pub fn part(p: &Palette) -> El {
    col().w_full().pt(10.0).gap(6.0).border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout()
}

/// `.past-run-commit`: the start of a commit's name.
fn commit_mark(p: &Palette, commit: &str) -> El {
    let short: String = commit.chars().take(7).collect();
    label(short, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c())
}

/// How many earlier runs a line shows before a press opens it.
const RUNS_SHOWN: usize = 3;

/// `.past-runs`: runs that ended, one line for each: the commit, how it ended, how long it took and
/// when it started. A press shows the run in the reviewer's chat.
fn past_runs(s: &State, p: &Palette, project_id: &str, review: &Review, runs: &[ReviewRun]) -> El {
    let right = s.right;
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    col().w_full().gap(6.0).children(runs.iter().map(|run| {
        let (glyph, ink) = match run.result {
            ReviewRunResult::Passed => (&icons::CHECK_W2, p.ink2.c()),
            ReviewRunResult::Failed => (&icons::FAILED_W2, p.danger.c()),
            ReviewRunResult::Partial => (&icons::INFO_W2, p.ink2.c()),
        };
        let at = run.started_at.0;
        let started = format!("{} ago", ago(at, s.now));
        let before = review.runs.as_deref().unwrap_or_default();
        let place = before.iter().position(|other| other.started_at == run.started_at).unwrap_or(before.len());
        let (project_id, reviewer_id) = (project_id.to_owned(), review.reviewer_id.clone());
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .radius(tokens::RADIUS_SMALL)
            .hover_fill(p.sunken.c())
            .key(s.at(&format!("run-{}-{place}", review.id)))
            .help("See what the reviewer did in this run")
            .on_press(move |s: &mut State| {
                let run = RunAt::Started(at);
                crate::beside::step_to_run(s, right, project_id.clone(), reviewer_id.clone(), run);
            })
            .child(icon(glyph, 13.0, ink))
            .child(commit_mark(p, &run.head))
            .child(label(&run.label, small, ink).shrink().min_w(0.0).truncate())
            .child(el().grow(1.0))
            .child(label(
                [
                    run.ended_at.map(|end| duration(end.0 - at)),
                    run.container_usd.map(|usd| money(usd.0)),
                    Some(started),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" · "),
                small,
                p.ink3.c(),
            ))
    }))
}

/// The runs that checked an earlier change, for each reviewer.
pub fn checked_by(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange) -> Vec<El> {
    let own = s.data.reviews.iter().filter(|review| review.repository.eq_ignore_ascii_case(&change.repository));
    own.filter_map(|review| {
        let runs = reviews::runs_about(review, &changes::key(change), false, s.now);
        let name = label(&review.agent_name, sans(13.0, 19.5, 500.0), p.ink.c());
        (!runs.is_empty()).then(|| part(p).child(name).child(past_runs(s, p, &thread.project_id, review, &runs)))
    })
    .collect()
}

/// `.fold-line`: a glyph, a name and its result. With an `id` it opens, and its mark turns.
/// `commit`: the one that the result is about. `time`: how long the work took.
#[allow(clippy::too_many_arguments)]
pub fn fold_line(
    s: &State,
    p: &Palette,
    glyph: El,
    name: &str,
    commit: Option<&str>,
    says: &str,
    time: Option<String>,
    bad: bool,
    id: Option<&str>,
) -> El {
    let ink = if bad { p.danger.c() } else { p.ink3.c() };
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let line = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(glyph)
        .child(label(name, sans(13.0, 19.5, 500.0), p.ink.c()).truncate())
        .children(commit.map(|commit| commit_mark(p, commit)))
        .child(el().grow(1.0))
        .child(label(says, small, ink).shrink().min_w(0.0).truncate())
        .children(time.map(|time| label(format!("· {time}"), small, p.ink3.c()).ml(-4.0)));
    let Some(id) = id else { return line };
    let mark = if s.reviews.is_unfolded(id) { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
    let owned = id.to_owned();
    line.child(icon(mark, 12.0, p.ink3.c()))
        .key(format!("fold-{id}"))
        .on_press(move |s: &mut State| s.reviews.toggle(&owned))
}

/// The verifier keeps the key that the scripted flows press.
fn verify_key(agent: &str) -> String {
    if agent == VERIFIER { "verify-start".into() } else { format!("verify-start-{agent}") }
}

/// A button that starts reviews of the newest commit: with one agent, or with each one that reads.
fn start_button(s: &State, p: &Palette, text: &str, key: &str, agent: Option<&str>) -> El {
    let help = if agent.is_some() {
        "A separate agent runs the newest commit and uses it like a person"
    } else {
        "Review the newest commit now"
    };
    let start = quiet_button(p, text).key(key.to_owned()).help(help);
    let agent = agent.map(str::to_owned);
    if s.reviews.busy {
        start.opacity(0.45)
    } else {
        start.on_press(move |s: &mut State| reviews::start(s, agent.clone()))
    }
}

/// `.review-agent`: one review. Folded, it shows its result and only what stops the merge: failed
/// scenarios and open findings of high severity. `again`: the agent can start once more.
fn review_block(
    s: &State,
    p: &Palette,
    thread: &ThreadSummary,
    change: &ThreadChange,
    review: &Review,
    again: bool,
) -> El {
    let unfolded = s.reviews.is_unfolded(&review.id);
    let open = reviews::open_findings(review);
    let proof = reviews::proof_of(review);
    let running = reviews::is_running(review, s.now);
    let old = reviews::is_old_proof(review, change.head.as_deref());
    let lost = !running && matches!(review.state, ReviewState::Failed | ReviewState::Running);
    let bad = reviews::open_problems(review) > 0 && (!running || reviews::is_failing(review));
    let good = review.state == ReviewState::Done
        && !old
        && open.is_empty()
        && proof.iter().all(|item| item.result == ProofResult::Passed);
    let glyph = if running && !bad {
        spinner(13.0, p, p.ink2.c())
    } else if good {
        icon(&icons::CHECK_W2, 13.0, p.ink2.c())
    } else if bad {
        icon(&icons::FAILED_W2, 13.0, p.danger.c())
    } else {
        icon(&icons::INFO_W2, 13.0, p.ink2.c())
    };
    let says = reviews::state_text(review, s.now);
    let time = reviews::run_time(review, s.now);
    let head = fold_line(s, p, glyph, &review.agent_name, Some(&review.head), &says, time, bad, Some(&review.id));
    let words = match review.state {
        ReviewState::Failed => review.problem.as_deref(),
        ReviewState::Done | ReviewState::Skipped if unfolded => {
            Some(review.summary.as_str()).filter(|text| !text.is_empty())
        }
        _ => None,
    };
    let closed: Vec<&Finding> =
        review.findings.iter().filter(|finding| finding.status != FindingStatus::Open).collect();
    let show = (unfolded && !closed.is_empty()).then(|| {
        let text =
            if s.reviews.show_closed { "Hide closed".to_owned() } else { format!("Show {} closed", closed.len()) };
        quiet_button(p, &text)
            .key("review-closed")
            .on_press(|s: &mut State| s.reviews.show_closed = !s.reviews.show_closed)
    });
    let with_closed = unfolded && s.reviews.show_closed;
    let rows: Vec<El> = open
        .into_iter()
        .filter(|finding| unfolded || finding.severity == Severity::High)
        .chain(closed.into_iter().filter(|_| with_closed))
        .map(|finding| finding_row(s, p, review, finding))
        .collect();
    let stale = old.then(|| {
        let commit: String = review.proof_head.as_deref().unwrap_or_default().chars().take(7).collect();
        let says = if running {
            format!("Until this run ends, this is the result for the older commit {commit}.")
        } else {
            format!("This is for the older commit {commit}. It says nothing about the newest one.")
        };
        note(&says, false, p)
    });
    // The scenarios that a person must look at come first.
    let of = |result: ProofResult| proof.iter().filter(move |item| item.result == result);
    let rest = of(ProofResult::Blocked).chain(of(ProofResult::Passed)).filter(|_| unfolded);
    let can_keep = changes::has_open(thread);
    let played: Vec<El> =
        of(ProofResult::Failed).chain(rest).map(|item| proof_row(s, p, can_keep, review, item)).collect();
    let played = (!played.is_empty()).then(|| {
        let list = col().w_full().gap(2.0).children(played);
        if old { list.opacity(0.6) } else { list }
    });
    let runs = reviews::runs_about(review, &changes::key(change), true, s.now);
    let before = (!runs.is_empty()).then(|| {
        let count = format!("{} earlier {}", runs.len(), if runs.len() == 1 { "run" } else { "runs" });
        let shown = if unfolded { runs.len() } else { runs.len().min(RUNS_SHOWN) };
        let head = label(count, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
        col().w_full().pt(4.0).gap(6.0).child(head).child(past_runs(s, p, &thread.project_id, review, &runs[..shown]))
    });
    // A skipped change never had a reviewer to look at, and the one on show is open already.
    let here = thread_on_show(s).as_ref() == Some(&review.reviewer_id);
    let visit = (unfolded && !here && review.state != ReviewState::Skipped).then(|| {
        step_link(quiet_button(p, "Open its thread"), s, &thread.project_id, &review.reviewer_id)
            .key(format!("review-{}", review.id))
            .help("See what the reviewer read and wrote")
    });
    let restart = (again && (unfolded || old || lost)).then(|| {
        if reviews::is_proof(review) {
            // The app did not run yet, so there is nothing to do again.
            let first = review.state == ReviewState::Skipped || review.no_app.is_some();
            let text = if first { "Check that it works" } else { "Check again" };
            start_button(s, p, text, &verify_key(&review.agent_id), Some(&review.agent_id))
        } else {
            start_button(s, p, "Review again", "review-start", None)
        }
    });
    let foot = (visit.is_some() || restart.is_some() || show.is_some())
        .then(|| row().ml(-12.0).flex_wrap().children(visit).children(restart).children(show));
    part(p)
        .child(head)
        .children(stale)
        .children(words.map(|text| note(text, false, p)))
        .children((!rows.is_empty()).then(|| col().w_full().gap(2.0).children(rows)))
        .children(played)
        .children(before)
        .children(foot)
}

/// `ReviewerBar`: where other threads have the message box. A reviewer takes no messages, so it
/// leads to the thread whose agent can change the work.
pub fn reviewer_bar(s: &State, p: &Palette) -> El {
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let found = reviews::of_reviewer(s);
    let (text, ink) = match &s.reviews.notice {
        Some(reason) => (reason.as_str(), p.danger.c()),
        None => ("This thread is read only.", p.ink2.c()),
    };
    let text = el()
        .grow(1.0)
        .flex_basis(160.0)
        .min_w(0.0)
        .px(6.0)
        .child(label(text, sans(tokens::TYPE_UI, 21.0, 400.0), ink).wrap());
    let stop = working.then(|| quiet_button(p, "Stop").key(s.at("reviewer-stop")).on_press(crate::app::stop_thread));
    let again = found.filter(|(_, again)| *again).map(|_| {
        quiet_button(p, "Run again")
            .key(s.at("reviewer-again"))
            .help("Check the newest commit now")
            .on_press(reviews::run_again)
    });
    let author = found.zip(s.data.thread.as_ref()).map(|((review, _), own)| {
        let main = button(p, "Message the main thread", true, 32.0).key(s.at("reviewer-author"));
        step_link(main, s, &own.project_id, &review.thread_id)
    });
    let bar = row()
        .w_full()
        .flex_wrap()
        .items_center()
        .padding(10.0)
        .gap(8.0)
        .radius(tokens::RADIUS_COMPOSER)
        .fill(p.raised.c())
        .child(text)
        .children(stop)
        .children(again)
        .children(author);
    elevate(bar, p.composer)
}

/// `.review-agents`: the part of a change's card with what its review agents found.
pub fn findings(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange) -> Option<El> {
    let key = changes::key(change);
    let alone = changes::of(thread).len() < 2;
    // The reviews of an earlier change are on its own card.
    let all: Vec<&Review> = s
        .data
        .reviews
        .iter()
        .filter(|review| {
            (alone || review.repository.eq_ignore_ascii_case(&change.repository))
                && reviews::is_about(review.change.as_deref(), &key, true)
        })
        .collect();
    let open = changes::is_open(change) && thread.state != ThreadState::Resolved;
    // Only an agent that is on can be asked for a review.
    if all.is_empty() && !(open && s.data.review_agents.iter().any(|agent| agent.enabled)) {
        return None;
    }
    let running = all.iter().any(|review| reviews::is_running(review, s.now));
    let high = all.iter().copied().flat_map(reviews::open_findings).any(|finding| finding.severity == Severity::High);
    let failed = all.iter().copied().flat_map(reviews::proof_of).any(|item| item.result == ProofResult::Failed);
    let is_on = |id: &str| s.data.review_agents.iter().any(|agent| agent.enabled && agent.id == id);
    // An agent that ran has the way to start again on its own line.
    let (verifiers, readers): (Vec<_>, Vec<_>) = s
        .data
        .review_agents
        .iter()
        .filter(|agent| open && !running && agent.enabled && !all.iter().any(|review| review.agent_id == agent.id))
        .partition(|agent| agent.kind == Some(ReviewKind::Verify));
    let start = (!readers.is_empty()).then(|| start_button(s, p, "Run a review", "review-start-new", None));
    let verify = verifiers.iter().map(|agent| {
        let text = if agent.id == VERIFIER { "Check that it works".into() } else { format!("Run {}", agent.name) };
        start_button(s, p, &text, &verify_key(&agent.id), Some(&agent.id))
    });
    let foot = (s.data.loaded && (start.is_some() || verify.len() > 0))
        .then(|| row().ml(-12.0).flex_wrap().children(start).children(verify));
    Some(
        col()
            .w_full()
            .gap(10.0)
            .children(
                all.iter().map(|review| {
                    review_block(s, p, thread, change, review, open && !running && is_on(&review.agent_id))
                }),
            )
            .children((open && (high || failed)).then(|| {
                let why = if high { "a high finding is open" } else { "a scenario fails" };
                part(p).child(note(&format!("Your agent cannot merge while {why}. You still can."), false, p))
            }))
            .children(s.reviews.notice.as_ref().map(|text| note(text, true, p)))
            .children(foot),
    )
}

/// `.pr-card-title`: beside a reviewer's chat it goes to the thread that made the change.
pub fn card_title(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let title = label(&thread.title, sans(tokens::TYPE_PROSE, 20.925, 600.0), p.ink.c()).wrap();
    if thread_on_show(s).as_ref() == Some(&thread.id) {
        return title;
    }
    step_link(title.key(s.at("card-original")), s, &thread.project_id, &thread.id)
}

/// `.change-stats`: how large a change is. A pull request from before these numbers has none.
pub fn stats(p: &Palette, change: &ThreadChange) -> Option<El> {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let count = |count: f64, one: &str| format!("{count} {one}{}", if count == 1.0 { "" } else { "s" });
    (change.commits.0 > 0.0).then(|| {
        row()
            .gap(12.0)
            .child(label(count(change.commits.0, "commit"), small, p.ink2.c()))
            .child(label(count(change.files.0, "file"), small, p.ink2.c()))
            .child(label(format!("+{}", change.insertions.0), small, p.diff_add_ink.c()))
            .child(label(format!("−{}", change.deletions.0), small, p.danger.c()))
    })
}
