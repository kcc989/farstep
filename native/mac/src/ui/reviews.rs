//! Review agents (`ReviewAgents.ts`): what they found, on the card of a thread's change, and the
//! project's list of them in its settings.

use rune::{El, TextEdit, Tx, col, el, row, text_input};

use super::controls::switch;
use super::general::{field_box, select_box};
use super::parts::{
    button, elevate, icon, label, list_box, model_field_options, quiet_button, setting_head, shared_files, spinner,
    step_link, window_head, window_page,
};
use crate::app::{State, model_name, thread_on_show};
use crate::changes;
use crate::generated::contract::{
    Finding, FindingStatus, ModelChoice, Proof, ProofResult, ProofSource, Review, ReviewAgent, ReviewAgentKind,
    ReviewState, RunNotes, SetFindingPayloadStatus, Severity, ThreadChange, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::reviews::{self, Form, MAX_ROUNDS, VERIFIER};
use crate::theme::{mono, sans};

/* ---------- What they found, on a change's card ---------- */

/// `.review-agent-note`.
fn note(text: &str, danger: bool, p: &Palette) -> El {
    label(text, sans(tokens::TYPE_META, 18.125, 400.0), if danger { p.danger.c() } else { p.ink2.c() }).wrap()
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
        label(format!("{word}: {why}"), small, p.ink3.c()).wrap()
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
        .child(label(&finding.explanation, small, p.ink.c()).wrap())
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
                    label(&finding.title, sans(13.0, 18.2, 500.0), if closed { p.ink3.c() } else { p.ink.c() }).wrap(),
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
fn proof_detail(s: &State, p: &Palette, open: bool, item: &Proof) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let output = (!item.output.is_empty()).then(|| {
        el().w_full().py(10.0).px(12.0).radius(tokens::RADIUS_CONTROL).fill(p.sunken.c()).child(
            label(&item.output, mono(tokens::TYPE_MICRO, 16.5, 400.0), p.ink.c()).wrap_anywhere().selectable(true),
        )
    });
    let source = match item.source {
        ProofSource::Project => "Acceptance check",
        ProofSource::Change => "Acceptance check, new in this change",
        ProofSource::Task => "Written from the task",
    };
    let keep = (open && item.source == ProofSource::Task && item.result == ProofResult::Passed).then(|| {
        let asked = s.reviews.kept.contains(&item.id);
        let keep = button(p, if asked { "Asked" } else { "Keep as an acceptance check" }, false, 32.0)
            .key(format!("proof-keep-{}", item.id))
            .help("Your agent adds it to the repository, so later changes get it too");
        let kept = item.clone();
        row().child(if asked || s.reviews.busy {
            keep.opacity(0.45)
        } else {
            keep.on_press(move |s: &mut State| reviews::keep(s, &kept))
        })
    });
    col()
        .w_full()
        .pt(2.0)
        .pb(8.0)
        .pl(56.0)
        .gap(8.0)
        .child(label(&item.text, small, p.ink3.c()).wrap())
        .child(label(&item.notes, small, p.ink.c()).wrap())
        .children(shared_files(s, p, &item.shots))
        .children(output)
        .child(label(source, small, p.ink3.c()).wrap())
        .children(keep)
}

/// One scenario that the verifier played, and its result.
fn proof_row(s: &State, p: &Palette, open: bool, review: &Review, item: &Proof) -> El {
    let key = (review.id.clone(), item.id.clone());
    let expanded = s.reviews.expanded.as_ref() == Some(&key);
    let (word, ink) = match item.result {
        ProofResult::Passed => ("Passed", p.ink3.c()),
        ProofResult::Failed => ("Failed", p.danger.c()),
        ProofResult::Blocked => ("Not run", p.ink.c()),
    };
    let head = row()
        .key(format!("proof-{}", item.id))
        .w_full()
        .py(6.0)
        .gap(8.0)
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().w(48.0).child(label(word, sans(tokens::TYPE_MICRO, 17.409, 600.0), ink)))
        .child(label(&item.title, sans(13.0, 18.2, 500.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0).min_w(0.0))
        .on_press(move |s: &mut State| {
            s.reviews.notice = None;
            s.reviews.expanded = if s.reviews.expanded.as_ref() == Some(&key) { None } else { Some(key.clone()) };
        });
    col().w_full().child(head).children(expanded.then(|| proof_detail(s, p, open, item)))
}

/// `.review-agent`: one agent, how its review stands and what it found.
fn review_block(s: &State, p: &Palette, thread: &ThreadSummary, review: &Review) -> El {
    let open = reviews::open_findings(review);
    let proof = reviews::proof_of(review);
    let old = reviews::is_old_proof(review, reviews::head_of(thread, &review.repository).as_deref());
    let good = review.state == ReviewState::Done
        && !old
        && open.is_empty()
        && proof.iter().all(|item| item.result == ProofResult::Passed);
    let glyph = if reviews::is_running(review, s.now) {
        spinner(13.0, p, p.ink2.c())
    } else if good {
        icon(&icons::CHECK_W2, 13.0, p.ink2.c())
    } else {
        icon(&icons::FORWARD_W2, 13.0, p.ink2.c())
    };
    // The reviewer whose own thread is on show with this card.
    let here = thread_on_show(s).as_ref() == Some(&review.reviewer_id);
    let (weight, ink) = if here { (600.0, p.ink.c()) } else { (500.0, p.ink2.c()) };
    let name = label(&review.agent_name, sans(tokens::TYPE_META, 18.75, weight), ink);
    // A skipped change never had a reviewer to look at.
    let name = if here || review.state == ReviewState::Skipped {
        name
    } else {
        step_link(row().child(name), s, &thread.project_id, &review.reviewer_id)
            .key(format!("review-{}", review.id))
            .help("See what the reviewer read and wrote")
    };
    let head = row().w_full().gap(6.0).items_center().child(glyph).child(name).child(el().grow(1.0)).child(label(
        reviews::state_text(review, s.now),
        sans(tokens::TYPE_META, 18.75, 400.0),
        p.ink3.c(),
    ));
    let words = match review.state {
        ReviewState::Failed => review.problem.as_deref(),
        ReviewState::Done | ReviewState::Skipped if open.is_empty() => {
            Some(review.summary.as_str()).filter(|text| !text.is_empty())
        }
        _ => None,
    };
    let closed =
        review.findings.iter().filter(|finding| s.reviews.show_closed && finding.status != FindingStatus::Open);
    let rows: Vec<El> = open.into_iter().chain(closed).map(|finding| finding_row(s, p, review, finding)).collect();
    let stale = old.then(|| {
        let commit: String = review.proof_head.as_deref().unwrap_or_default().chars().take(7).collect();
        note(&format!("This is for the older commit {commit}. It says nothing about the newest one."), false, p)
    });
    let played = (!proof.is_empty()).then(|| {
        let can_keep = changes::has_open(thread);
        let list = col().w_full().gap(2.0).children(proof.iter().map(|item| proof_row(s, p, can_keep, review, item)));
        if old { list.opacity(0.6) } else { list }
    });
    col()
        .w_full()
        .gap(6.0)
        .child(head)
        .children(stale)
        .children(words.map(|text| note(text, false, p)))
        .children((!rows.is_empty()).then(|| col().w_full().gap(2.0).children(rows)))
        .children(played)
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
pub fn findings(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let all = &s.data.reviews;
    let open = changes::has_open(thread);
    // Only an agent that is on can be asked for a review.
    let on = |verifier: bool| {
        open && s.data.review_agents.iter().any(|agent| agent.enabled && (agent.id == VERIFIER) == verifier)
    };
    if all.is_empty() && !on(true) && !on(false) {
        return None;
    }
    let running = all.iter().any(|review| reviews::is_running(review, s.now));
    let high = all.iter().flat_map(reviews::open_findings).any(|finding| finding.severity == Severity::High);
    let closed =
        all.iter().flat_map(|review| &review.findings).filter(|item| item.status != FindingStatus::Open).count();
    let failed = all.iter().flat_map(reviews::proof_of).any(|item| item.result == ProofResult::Failed);
    let read = all.iter().any(|review| review.agent_id != VERIFIER);
    let ran = all.iter().any(|review| review.agent_id == VERIFIER);
    let starts = |text: &str, key: &'static str, help: &str, agent: Option<&'static str>| {
        (on(agent.is_some()) && !running).then(|| {
            let start = quiet_button(p, text).key(key).help(help);
            if s.reviews.busy {
                start.opacity(0.45)
            } else {
                start.on_press(move |s: &mut State| reviews::start(s, agent))
            }
        })
    };
    let start = starts(
        if read { "Review again" } else { "Run a review" },
        "review-start",
        "Review the newest commit now",
        None,
    );
    let verify = starts(
        if ran { "Check again that it works" } else { "Check that it works" },
        "verify-start",
        "A separate agent runs the newest commit and uses it like a person",
        Some(VERIFIER),
    );
    let show = (closed > 0).then(|| {
        let text = if s.reviews.show_closed { "Hide closed".to_owned() } else { format!("Show {closed} closed") };
        quiet_button(p, &text)
            .key("review-closed")
            .on_press(|s: &mut State| s.reviews.show_closed = !s.reviews.show_closed)
    });
    let foot = (start.is_some() || verify.is_some() || show.is_some())
        .then(|| row().ml(-12.0).flex_wrap().children(start).children(verify).children(show));
    Some(
        col()
            .w_full()
            .pt(10.0)
            .gap(10.0)
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .border_layout()
            .children(all.iter().map(|review| review_block(s, p, thread, review)))
            .children((open && (high || failed)).then(|| {
                let why = if high { "a high finding is open" } else { "a scenario fails" };
                note(&format!("Your agent cannot merge while {why}. You still can."), false, p)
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

/// `.change-card`: a change request in a repository that Farstep stores.
pub fn change_card(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange) -> El {
    let small = sans(13.0, 19.5, 400.0);
    let status = changes::word(thread, change);
    let number = change.number.map(|number| format!("#{} ", number.0)).unwrap_or_default();
    let checks = changes::checks_of(&s.data.change_checks, change);
    let checks: Vec<_> = checks
        .iter()
        .flat_map(|found| &found.checks)
        .map(|check| (check.name.as_str(), check.state, check.seconds.map(|n| n.0)))
        .collect();
    let count = |count: f64, one: &str| format!("{count} {one}{}", if count == 1.0 { "" } else { "s" });
    let card = col()
        .w_full()
        .padding(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(icon(&icons::PULL_REQUEST_W2, 14.0, p.ink3.c()))
                .child(
                    label(format!("Change {number}to {}", change.repository), small, p.ink3.c())
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .child(label(status, small, p.ink3.c())),
        )
        .child(card_title(s, p, thread))
        .child(
            label(format!("{} → {}", change.branch, change.base), mono(tokens::TYPE_CODE, 16.0, 400.0), p.ink3.c())
                .truncate(),
        )
        .child(
            row()
                .gap(10.0)
                .child(label(count(change.commits.0, "commit"), small, p.ink2.c()))
                .child(label(count(change.files.0, "file"), small, p.ink2.c()))
                .child(label(format!("+{}", change.insertions.0), small, p.signal.c()))
                .child(label(format!("−{}", change.deletions.0), small, p.danger.c())),
        )
        .children(super::thread::check_list(p, checks.into_iter()))
        .children(super::explain::on_card(s, p, thread))
        .children(findings(s, p, thread))
        .children(super::merging::merge_button(s, p, thread))
        .child(row().w_full().pt(4.0).gap(8.0).flex_wrap().children(super::review::openers(s, p, thread)));
    elevate(card, p.e1)
}

/* ---------- The agents, in the project's settings ---------- */

pub fn view(s: &State, p: &Palette) -> El {
    let open = &s.review_agents;
    let add = open.form.is_none().then(|| {
        button(p, "Add agent", false, 36.0).key("review-agent-new").on_press(|s: &mut State| reviews::edit(s, None))
    });
    let head = window_head(
        p,
        "Review agents",
        "Agents that check each new commit of a thread's change. The verifier runs it, tries to break it, and plays \
         the acceptance checks in .farstep/acceptance. The others read it and follow REVIEW.md. Both come from the default branch, and no \
         agent here can change code.",
        add,
    );
    let body = match &open.form {
        Some(form) => agent_form(p, form, open.notice.as_deref(), open.busy),
        None => list_box(p, s.data.review_agents.iter().map(|agent| agent_row(p, agent))),
    };
    let failed = open.notice.as_ref().filter(|_| open.form.is_none()).map(|text| note(text, true, p));
    window_page(head, [failed, Some(body)].into_iter().flatten())
}

/// `.review-agent-row`.
fn agent_row(p: &Palette, agent: &ReviewAgent) -> El {
    let runs = agent.kind == Some(ReviewAgentKind::Verify);
    let verb = if runs { "Runs" } else { "Reviews" };
    let sub = if !agent.enabled {
        "Off".to_owned()
    } else if agent.paths.is_empty() && runs {
        "Runs every change, except to documents and tests".to_owned()
    } else if agent.paths.is_empty() {
        format!("{verb} every change")
    } else {
        format!("{verb} changes in {}", agent.paths.join(", "))
    };
    let (edited, toggled) = (agent.clone(), agent.clone());
    row()
        .key(format!("review-agent-{}", agent.id))
        .w_full()
        .py(10.0)
        .px(16.0)
        .gap(14.0)
        .items_center()
        .child(icon(if runs { &icons::TERMINAL } else { &icons::SEARCH }, 16.0, p.ink3.c()))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label(&agent.name, sans(14.0, 21.0, 400.0), p.ink.c()).truncate())
                .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate()),
        )
        .child(
            quiet_button(p, "Edit")
                .key(format!("review-agent-edit-{}", agent.id))
                .on_press(move |s: &mut State| reviews::edit(s, Some(&edited))),
        )
        .child(
            switch(p, agent.enabled)
                .key(format!("review-agent-on-{}", agent.id))
                .help(&agent.name)
                .on_press(move |s: &mut State| reviews::toggle(s, &toggled)),
        )
}

/// A titled text field of the form.
fn field(
    p: &Palette,
    title: &str,
    edit: &TextEdit,
    key: impl Into<String>,
    hint: &str,
    height: f32,
    pick: impl Fn(&mut Form) -> &mut TextEdit + 'static,
) -> El {
    let key = key.into();
    let style = if key == "review-agent-paths" { mono(13.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    let boxed = field_box(p, height);
    let boxed = if height > 40.0 { boxed } else { boxed.items_center() };
    let input = text_input(edit, style)
        .key(key)
        .label(title)
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| s.review_agents.form.as_mut().map_or(&mut s.unused_edit, &pick))
        .grow(1.0);
    titled(p, title, boxed.child(input))
}

fn titled(p: &Palette, title: &str, control: El) -> El {
    col().w_full().gap(6.0).child(label(title, sans(14.0, 21.0, 600.0), p.ink.c())).child(control)
}

/// How to run one repository: what the verifier found out, or what a person wrote (`notesField`).
fn run_notes(p: &Palette, alone: bool, at: usize, known: &RunNotes, edit: &TextEdit) -> El {
    let title = if alone { "How to run it".to_owned() } else { format!("How to run {}", known.repository) };
    let whose = if known.by_owner {
        "You wrote this, so the verifier follows it and does not change it. Clear it to let the verifier find out again."
    } else {
        "The verifier keeps this up to date. When you change it, your words stay."
    };
    let hint = "The verifier finds this out by itself on its first check.";
    let input =
        field(p, &title, edit, format!("review-agent-notes-{at}"), hint, 143.0, move |form| &mut form.notes[at].1);
    col().w_full().gap(6.0).child(input).child(note(whose, false, p))
}

/// The model picker's rows that name no model, and the value of the second one (`OTHER_VENDOR`).
const USUAL: &str = "The model of the project's threads";
const ANOTHER: &str = "A model from another vendor";
const OTHER_VENDOR: &str = "other-vendor";

fn agent_form(p: &Palette, form: &Form, notice: Option<&str>, busy: bool) -> El {
    let model = form
        .model
        .as_ref()
        .map_or_else(|| if form.other_vendor { ANOTHER } else { USUAL }.to_owned(), |choice| model_name(&choice.model));
    let picks = form.other_vendor.then(|| {
        note(
            "The first model in Settings > Models that is not from the vendor of the model that wrote the change. It \
             can use a paid key. With no such model, it is the model of the project's threads.",
            false,
            p,
        )
    });
    let runs = form.kind == Some(ReviewAgentKind::Verify);
    let (fix_title, sends) = if runs {
        ("Fix failed scenarios", "Sends failed scenarios to the thread's agent, then runs the fix.")
    } else {
        ("Fix high findings", "Sends open high findings to the thread's agent, then reviews the fix.")
    };
    let waits = |element: El| if busy { element.opacity(0.45) } else { element };
    let fix = row()
        .w_full()
        .gap(12.0)
        .items_center()
        .child(setting_head(p, fix_title, &format!("{sends} At most {MAX_ROUNDS} rounds.")))
        .child(switch(p, form.fix).key("review-agent-fix").on_press(|s: &mut State| {
            if let Some(form) = &mut s.review_agents.form {
                form.fix = !form.fix;
            }
        }));
    let delete = (!form.is_new && !runs)
        .then(|| waits(quiet_button(p, "Delete")).key("review-agent-delete").on_press(reviews::delete));
    let buttons = row()
        .w_full()
        .gap(8.0)
        .justify_end()
        .items_center()
        .children(notice.map(|text| note(text, true, p).grow(1.0).flex_basis(0.0).min_w(0.0)))
        .children(delete)
        .child(quiet_button(p, "Cancel").key("review-agent-cancel").on_press(|s: &mut State| {
            s.review_agents.form = None;
            s.review_agents.notice = None;
        }))
        .child(
            waits(button(p, if form.is_new { "Add agent" } else { "Save" }, true, 36.0))
                .key("review-agent-save")
                .on_press(reviews::save),
        );
    col()
        .w_full()
        .gap(16.0)
        .child(field(p, "Name", &form.name, "review-agent-name", "Such as Accessibility", 38.0, |form| &mut form.name))
        .child(field(
            p,
            if runs { "How to check it" } else { "What to look for" },
            &form.instructions,
            "review-agent-instructions",
            if runs {
                "What it must always try, and what it must leave alone."
            } else {
                "The faults it must find, and what it must leave alone."
            },
            143.0,
            |form| &mut form.instructions,
        ))
        .children(
            form.notes
                .iter()
                .enumerate()
                .map(|(at, (known, edit))| run_notes(p, form.notes.len() == 1, at, known, edit)),
        )
        .child(field(
            p,
            "Only changes with these files (optional)",
            &form.paths,
            "review-agent-paths",
            "packages/web/**, *.css",
            38.0,
            |form| &mut form.paths,
        ))
        .child(titled(p, "Model", select_box(p, &model).key("review-agent-model").on_press(pick_model)))
        .children(picks)
        .child(fix)
        .child(buttons)
}

fn pick_model(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.review_agents.form else { return };
    let mut options = model_field_options(s, form.model.as_ref());
    if form.other_vendor {
        options.selected = OTHER_VENDOR.to_owned();
    }
    let first = [(String::new(), USUAL.to_owned()), (OTHER_VENDOR.to_owned(), ANOTHER.to_owned())];
    options.items.splice(0..0, first);
    crate::select::open(s, tx, "review-agent-model", options, |s: &mut State, picked| {
        let Some(form) = s.review_agents.form.as_mut() else { return };
        form.other_vendor = picked == OTHER_VENDOR;
        form.model = picked
            .split_once('|')
            .map(|(credential_id, model)| ModelChoice { credential_id: credential_id.into(), model: model.into() });
    });
}
