//! Review agents (`ReviewAgents.ts`): what they found, on the card of a thread's change, and the
//! project's list of them in its settings.

use rune::{El, TextEdit, Tx, col, el, row, text_input};

use super::controls::switch;
use super::general::{field_box, select_box};
use super::parts::{
    button, elevate, icon, label, link, list_box, quiet_button, setting_head, settings_model_menu, spinner,
    window_head, window_page,
};
use crate::app::{Route, State, model_name};
use crate::generated::contract::{
    ChangeRequestState, Finding, FindingStatus, ModelChoice, Review, ReviewAgent, ReviewState, SetFindingPayloadStatus,
    Severity, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::issues::has_open_change;
use crate::reviews::{self, Form, MAX_ROUNDS};
use crate::theme::{mono, sans};

/* ---------- What they found, on a change's card ---------- */

/// `.review-agent-note`.
fn note(text: &str, danger: bool, p: &Palette) -> El {
    label(text, sans(12.5, 18.125, 400.0), if danger { p.danger.c() } else { p.ink2.c() }).wrap()
}

/// `.finding-detail`: what goes wrong, and what the owner can do.
fn detail(s: &State, p: &Palette, review: &Review, finding: &Finding) -> El {
    let small = sans(12.5, 18.75, 400.0);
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

/// `.finding`: the severity, the title and the place of one finding.
fn finding_row(s: &State, p: &Palette, review: &Review, finding: &Finding) -> El {
    let key = (review.id.clone(), finding.id.clone());
    let expanded = s.reviews.expanded.as_ref() == Some(&key);
    let (word, ink) = match finding.severity {
        Severity::High => ("High", p.danger.c()),
        Severity::Medium => ("Medium", p.ink.c()),
        Severity::Low => ("Low", p.ink3.c()),
    };
    let closed = finding.status != FindingStatus::Open;
    let file = finding.path.rsplit('/').next().unwrap_or(&finding.path);
    let head = row()
        .key(format!("finding-{}-{}", review.id, finding.id))
        .w_full()
        .py(6.0)
        .gap(8.0)
        .radius(8.0)
        .hover_fill(p.sunken.c())
        .child(el().w(48.0).child(label(word, sans(11.5, 18.2, 600.0), if closed { p.ink3.c() } else { ink })))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(2.0)
                .child(
                    label(&finding.title, sans(13.0, 18.2, 500.0), if closed { p.ink3.c() } else { p.ink.c() }).wrap(),
                )
                .child(label(format!("{file}:{}", finding.line.0), mono(11.5, 16.0, 400.0), p.ink3.c()).truncate()),
        )
        .on_press(move |s: &mut State| {
            s.reviews.notice = None;
            s.reviews.expanded = if s.reviews.expanded.as_ref() == Some(&key) { None } else { Some(key.clone()) };
        });
    col().w_full().child(head).children(expanded.then(|| detail(s, p, review, finding)))
}

/// `.review-agent`: one agent, how its review stands and what it found.
fn review_block(s: &State, p: &Palette, thread: &ThreadSummary, review: &Review) -> El {
    let open = reviews::open_findings(review);
    let glyph = if reviews::is_running(review, s.now) {
        spinner(13.0, p, p.ink2.c())
    } else if review.state == ReviewState::Done && open.is_empty() {
        icon(&icons::CHECK_W2, 13.0, p.ink2.c())
    } else {
        icon(&icons::FORWARD_W2, 13.0, p.ink2.c())
    };
    let name = label(&review.agent_name, sans(12.5, 18.75, 500.0), p.ink2.c());
    // A skipped change never had a reviewer to look at.
    let name = if review.state == ReviewState::Skipped {
        name
    } else {
        link(row().child(name), Route::Thread(thread.project_id.clone(), review.reviewer_id.clone()))
            .key(format!("review-{}", review.id))
            .help("See what the reviewer read and wrote")
    };
    let head = row().w_full().gap(6.0).items_center().child(glyph).child(name).child(el().grow(1.0)).child(label(
        reviews::state_text(review, s.now),
        sans(12.5, 18.75, 400.0),
        p.ink3.c(),
    ));
    let words = match review.state {
        ReviewState::Failed => review.problem.as_deref(),
        ReviewState::Done if open.is_empty() => Some(review.summary.as_str()).filter(|text| !text.is_empty()),
        _ => None,
    };
    let closed =
        review.findings.iter().filter(|finding| s.reviews.show_closed && finding.status != FindingStatus::Open);
    let rows: Vec<El> = open.into_iter().chain(closed).map(|finding| finding_row(s, p, review, finding)).collect();
    col()
        .w_full()
        .gap(6.0)
        .child(head)
        .children(words.map(|text| note(text, false, p)))
        .children((!rows.is_empty()).then(|| col().w_full().gap(2.0).children(rows)))
}

/// `.review-agents`: the part of a change's card with what its review agents found.
pub fn findings(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let all = &s.data.reviews;
    let open = has_open_change(thread);
    if all.is_empty() && !open {
        return None;
    }
    let running = all.iter().any(|review| reviews::is_running(review, s.now));
    let high = all.iter().flat_map(reviews::open_findings).any(|finding| finding.severity == Severity::High);
    let closed =
        all.iter().flat_map(|review| &review.findings).filter(|item| item.status != FindingStatus::Open).count();
    let start = (open && !running).then(|| {
        let start = quiet_button(p, if all.is_empty() { "Run a review" } else { "Review again" })
            .key("review-start")
            .help("Review the newest commit now");
        if s.reviews.busy { start.opacity(0.45) } else { start.on_press(reviews::start) }
    });
    let show = (closed > 0).then(|| {
        let text = if s.reviews.show_closed { "Hide closed".to_owned() } else { format!("Show {closed} closed") };
        quiet_button(p, &text)
            .key("review-closed")
            .on_press(|s: &mut State| s.reviews.show_closed = !s.reviews.show_closed)
    });
    let foot = (start.is_some() || show.is_some()).then(|| row().ml(-12.0).flex_wrap().children(start).children(show));
    Some(
        col()
            .w_full()
            .pt(10.0)
            .gap(10.0)
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .border_layout()
            .children(all.iter().map(|review| review_block(s, p, thread, review)))
            .children(
                (open && high)
                    .then(|| note("Your agent cannot merge while a high finding is open. You still can.", false, p)),
            )
            .children(s.reviews.notice.as_ref().map(|text| note(text, true, p)))
            .children(foot),
    )
}

/// `.change-card`: a change request in a repository that Farstep stores.
pub fn change_card(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let change = thread.change.as_ref()?;
    let small = sans(13.0, 19.5, 400.0);
    let status = match change.state {
        ChangeRequestState::Open => "Open",
        ChangeRequestState::Merged => "Merged",
    };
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
                    label(format!("Change to {}", change.repository), small, p.ink3.c())
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .child(label(status, small, p.ink3.c())),
        )
        .child(label(&thread.title, sans(14.5, 19.575, 600.0), p.ink.c()).wrap())
        .child(label(format!("{} → {}", change.branch, change.base), mono(12.0, 16.0, 400.0), p.ink3.c()).truncate())
        .child(
            row()
                .gap(10.0)
                .child(label(count(change.commits.0, "commit"), small, p.ink2.c()))
                .child(label(count(change.files.0, "file"), small, p.ink2.c()))
                .child(label(format!("+{}", change.insertions.0), small, p.signal.c()))
                .child(label(format!("−{}", change.deletions.0), small, p.danger.c())),
        )
        .children(findings(s, p, thread));
    Some(elevate(card, p.e1))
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
        "Agents that read each new commit of a thread's change and report what is wrong. They cannot change code. \
         Put rules for all of them in REVIEW.md on the default branch.",
        add,
    );
    let body = match &open.form {
        Some(form) => agent_form(p, form, open.notice.as_deref(), open.busy),
        None => list_box(p, s.data.review_agents.iter().map(|agent| agent_row(p, agent))),
    };
    let failed = open.notice.as_ref().filter(|_| open.form.is_none()).map(|text| note(text, true, p));
    window_page([Some(head), failed, Some(body)].into_iter().flatten())
}

/// `.review-agent-row`.
fn agent_row(p: &Palette, agent: &ReviewAgent) -> El {
    let sub = if !agent.enabled {
        "Off".to_owned()
    } else if agent.paths.is_empty() {
        "Reviews every change".to_owned()
    } else {
        format!("Reviews changes in {}", agent.paths.join(", "))
    };
    let (edited, toggled) = (agent.clone(), agent.clone());
    row()
        .key(format!("review-agent-{}", agent.id))
        .w_full()
        .py(10.0)
        .px(16.0)
        .gap(14.0)
        .items_center()
        .child(icon(&icons::SEARCH, 16.0, p.ink3.c()))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label(&agent.name, sans(14.0, 21.0, 400.0), p.ink.c()).truncate())
                .child(label(sub, sans(12.5, 18.75, 400.0), p.ink3.c()).truncate()),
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
    key: &'static str,
    hint: &str,
    height: f32,
    pick: fn(&mut Form) -> &mut TextEdit,
) -> El {
    let style = if key == "review-agent-paths" { mono(13.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    let boxed = field_box(p, height);
    let boxed = if height > 40.0 { boxed } else { boxed.items_center() };
    let input = text_input(edit, style)
        .key(key)
        .label(title)
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| s.review_agents.form.as_mut().map_or(&mut s.unused_edit, pick))
        .grow(1.0);
    titled(p, title, boxed.child(input))
}

fn titled(p: &Palette, title: &str, control: El) -> El {
    col().w_full().gap(6.0).child(label(title, sans(14.0, 21.0, 600.0), p.ink.c())).child(control)
}

fn agent_form(p: &Palette, form: &Form, notice: Option<&str>, busy: bool) -> El {
    let model = form
        .model
        .as_ref()
        .map_or_else(|| "The model of the project's threads".to_owned(), |choice| model_name(&choice.model));
    let waits = |element: El| if busy { element.opacity(0.45) } else { element };
    let fix = row()
        .w_full()
        .gap(12.0)
        .items_center()
        .child(setting_head(
            p,
            "Fix high findings",
            &format!(
                "Sends open high findings to the thread's agent, then reviews the fix. At most {MAX_ROUNDS} rounds."
            ),
        ))
        .child(switch(p, form.fix).key("review-agent-fix").on_press(|s: &mut State| {
            if let Some(form) = &mut s.review_agents.form {
                form.fix = !form.fix;
            }
        }));
    let delete =
        (!form.is_new).then(|| waits(quiet_button(p, "Delete")).key("review-agent-delete").on_press(reviews::delete));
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
            "What to look for",
            &form.instructions,
            "review-agent-instructions",
            "The faults it must find, and what it must leave alone.",
            143.0,
            |form| &mut form.instructions,
        ))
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
        .child(fix)
        .child(buttons)
}

fn pick_model(s: &mut State, tx: &mut Tx) {
    let own = s.review_agents.form.as_ref().and_then(|form| form.model.clone());
    tx.popup_menu(settings_model_menu(s, own.as_ref()), "review-agent-model", |s: &mut State, picked, _| {
        let (Some(value), Some(form)) = (picked, s.review_agents.form.as_mut()) else { return };
        form.model = value
            .split_once('|')
            .map(|(credential_id, model)| ModelChoice { credential_id: credential_id.into(), model: model.into() });
    });
}
