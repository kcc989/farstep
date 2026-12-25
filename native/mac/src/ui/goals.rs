//! The project's goal over the message box of its chat (`Goal.ts`).

use rune::{El, ScrollSpec, TextEdit, Tx, col, el, row, text_input};

use super::parts::{button, elevate, icon, label, quiet_button, spinner, working_dots};
use super::usage::dollars;
use crate::app::State;
use crate::beside::open_thread;
use crate::generated::contract::{CriterionResult, Goal, GoalAction, GoalCriterion, GoalPhase, GoalState, GoalWork};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::goals::{self, Form};
use crate::theme::sans;
use crate::web::duration;

fn dot(p: &Palette) -> El {
    el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())
}

fn hollow(p: &Palette) -> El {
    el().size(9.0, 9.0).radius(tokens::RADIUS_PILL).border(1.5, p.ink3.c())
}

fn meta(p: &Palette, text: impl Into<String>) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
}

fn body(text: impl Into<String>, weight: f32, ink: rune::Color) -> El {
    label(text, sans(tokens::TYPE_UI, 21.0, weight), ink).wrap()
}

/// `.goal`: the card, or nothing when the project has no goal.
pub fn card(s: &State, p: &Palette, room: bool) -> Option<El> {
    let goal = s.data.goal.as_ref()?;
    let open = goals::is_open(s, goal);
    let content = open.then(|| match &s.goal.form {
        Some(form) => editor(s, p, goal, form),
        None => details(s, p, goal, room),
    });
    let card = col().w_full().mb(8.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    Some(elevate(card, p.control).key("goal").child(head(p, goal, open)).children(content.map(|content| {
        col().key("goal-body").w_full().max_h(480.0).scroll(ScrollSpec { stick_bottom: false }).child(content)
    })))
}

fn head(p: &Palette, goal: &Goal, open: bool) -> El {
    let count = |phase| goals::count(goal, phase);
    let asks = goal.state != GoalState::Active
        || (count(GoalPhase::Running) == 0 && count(GoalPhase::Waiting) + count(GoalPhase::Review) > 0);
    let glyph = match goal.state {
        GoalState::Done => icon(&icons::CHECK_W22, 14.0, p.ink2.c()),
        GoalState::Stopped => hollow(p),
        _ if asks => dot(p),
        _ => working_dots(p.ink.c()),
    };
    let proposed = goal.state == GoalState::Proposed;
    let met = goal.criteria.iter().filter(|item| item.result == CriterionResult::Passed).count();
    let title = label(if proposed { "Proposed goal" } else { "Goal" }, sans(tokens::TYPE_UI, 21.0, 600.0), p.ink.c());
    let outcome = if open { String::new() } else { goal.outcome.replace('\n', " ") };
    row()
        .w_full()
        .h(38.0)
        .px(14.0)
        .gap(9.0)
        .items_center()
        .child(el().min_w(14.0).center().child(glyph))
        .child(title)
        .child(
            label(outcome, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        )
        .children((!proposed).then(|| meta(p, format!("{} · {met}/{} met", goals::status(goal), goal.criteria.len()))))
        .child(icon(if open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_UP_W2 }, 14.0, p.ink3.c()))
        .key("goal-head")
        .on_press(goals::toggle)
}

fn criterion(p: &Palette, item: &GoalCriterion) -> El {
    let mark = match item.result {
        CriterionResult::Open => hollow(p),
        CriterionResult::Passed => icon(&icons::CHECK_W24, 13.0, p.ink2.c()),
        CriterionResult::Failed => icon(&icons::CLOSE_W22, 13.0, p.danger.c()),
        CriterionResult::Blocked => icon(&icons::FAILED_W22, 13.0, p.ink2.c()),
    };
    let evidence =
        (!item.evidence.is_empty()).then(|| label(&item.evidence, sans(13.0, 19.5, 400.0), p.ink3.c()).wrap());
    row()
        .w_full()
        .gap(9.0)
        .child(el().size(14.0, 14.0).mt(3.0).center().child(mark))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(body(&item.text, 400.0, p.ink.c())).children(evidence))
}

fn work(p: &Palette, project_id: &str, item: &GoalWork, room: bool) -> El {
    let asks = matches!(item.phase, GoalPhase::Waiting | GoalPhase::Review);
    let glyph = match item.phase {
        GoalPhase::Running => spinner(13.0, p, p.ink.c()),
        GoalPhase::Done => icon(&icons::CHECK_W22, 13.0, p.ink2.c()),
        GoalPhase::Waiting | GoalPhase::Review => dot(p),
        GoalPhase::Stuck | GoalPhase::Ready | GoalPhase::Blocked => hollow(p),
    };
    let phase = label(
        goals::phase_label(item),
        sans(tokens::TYPE_META, 18.75, 400.0),
        if asks { p.signal.c() } else { p.ink3.c() },
    );
    let line = row()
        .w_full()
        .gap(9.0)
        .items_center()
        .child(el().w(14.0).center().child(glyph))
        .child(label(format!("#{}", item.number.0), sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()))
        .child(
            label(&item.title, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(phase)
        .key(format!("goal-work-{}", item.issue_id));
    match item.thread_id.clone() {
        Some(thread_id) => {
            let project_id = project_id.to_owned();
            line.on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
        }
        None => line,
    }
}

fn counted(count: f64, one: &str) -> String {
    format!("{count} {one}{}", if (count - 1.0).abs() < f64::EPSILON { "" } else { "s" })
}

fn usage(goal: &Goal) -> String {
    let limits = &goal.limits;
    let (most, hours) = (dollars(limits.cost_usd.0), counted(limits.hours.0, "hour"));
    let threads = counted(limits.threads.0, "thread");
    if goal.state == GoalState::Proposed {
        return format!("Uses up to {most} and {hours} of work, with {threads} at once.");
    }
    let (spent, worked) = (dollars(goal.spent_usd.0), duration(goal.worked_ms.0));
    format!("{spent} of {most} · {worked} of {hours} · up to {threads} at once")
}

/// What a person allowed on the card of one of its merges.
const MERGES: &str =
    "Finished changes of this goal merge without asking you while it is active. Files that always ask still ask.";

fn merges(goal: &Goal) -> bool {
    goal.merges == Some(true) && matches!(goal.state, GoalState::Active | GoalState::Paused)
}

fn details(s: &State, p: &Palette, goal: &Goal, room: bool) -> El {
    let criteria = col().w_full().gap(6.0).children(goal.criteria.iter().map(|item| criterion(p, item)));
    let issues = (!goal.work.is_empty()).then(|| {
        let rows = goal.work.iter().map(|item| work(p, &goal.project_id, item, room));
        col().w_full().gap(6.0).children(rows)
    });
    col()
        .w_full()
        .pt(4.0)
        .px(14.0)
        .pb(14.0)
        .gap(8.0)
        .children(goal.reason.as_ref().map(|reason| body(reason, 500.0, p.ink.c())))
        .child(body(&goal.outcome, 400.0, p.ink.c()))
        .child(meta(p, "Done when").mt(4.0))
        .child(criteria)
        .children(issues.is_some().then(|| meta(p, "Issues").mt(4.0)))
        .children(issues)
        .child(meta(p, usage(goal)).wrap().mt(4.0))
        .children(merges(goal).then(|| meta(p, MERGES).wrap()))
        .children(s.goal.notice.as_ref().map(|text| body(text, 400.0, p.danger.c())))
        .child(row().gap(8.0).flex_wrap().children(buttons(s, p, goal)))
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Primary,
    Plain,
    Quiet,
}

/// A button of the card. It waits while a change runs.
fn press(s: &State, p: &Palette, text: &str, kind: Kind, run: impl Fn(&mut State, &mut Tx) + 'static) -> El {
    let out = match kind {
        Kind::Quiet => quiet_button(p, text),
        _ => button(p, text, kind == Kind::Primary, 32.0),
    };
    let out = out.key(format!("goal-{}", text.to_lowercase().replace(' ', "-")));
    if s.goal.busy { out.opacity(0.45) } else { out.on_press(run) }
}

fn buttons(s: &State, p: &Palette, goal: &Goal) -> Vec<El> {
    let act = |text: &str, kind: Kind, action: GoalAction| {
        press(s, p, text, kind, move |s: &mut State, _: &mut Tx| goals::act(s, action))
    };
    let edit = |text: &str, kind: Kind| press(s, p, text, kind, goals::edit);
    let stop = || {
        if s.goal.stopping {
            act("Stop for good", Kind::Plain, GoalAction::Stop)
        } else {
            press(s, p, "Stop", Kind::Quiet, |s: &mut State, _: &mut Tx| s.goal.stopping = true)
        }
    };
    let asks_again = merges(goal).then(|| act("Ask before merges", Kind::Quiet, GoalAction::Ask));
    match goal.state {
        GoalState::Proposed => vec![
            press(s, p, "Start", Kind::Primary, |s: &mut State, _: &mut Tx| goals::start(s)),
            edit("Edit", Kind::Plain),
            act("Decline", Kind::Quiet, GoalAction::Dismiss),
        ],
        GoalState::Active => {
            let mut out = vec![act("Pause", Kind::Plain, GoalAction::Pause), edit("Edit", Kind::Quiet)];
            out.extend(asks_again);
            out.push(stop());
            out
        }
        GoalState::Paused => {
            let mut out = if goals::at_limit(goal) {
                vec![edit("Raise the limits", Kind::Primary)]
            } else {
                vec![act("Resume", Kind::Primary, GoalAction::Resume), edit("Edit", Kind::Plain)]
            };
            out.push(act("Mark as met", Kind::Quiet, GoalAction::Finish));
            out.extend(asks_again);
            out.push(stop());
            out
        }
        GoalState::Done | GoalState::Stopped => vec![act("Close", Kind::Plain, GoalAction::Dismiss)],
    }
}

/// A field of the form, under its name (`field`).
fn field(
    p: &Palette,
    text: &TextEdit,
    key: &'static str,
    name: &'static str,
    height: f32,
    pick: fn(&mut Form) -> &mut TextEdit,
) -> El {
    let input = text_input(text, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key(key)
        .label(name)
        .w_full()
        .min_h(height)
        .py(8.0)
        .px(10.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| s.goal.form.as_mut().map_or(&mut s.unused_edit, pick));
    col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(6.0)
        .child(label(name, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(input)
}

fn editor(s: &State, p: &Palette, goal: &Goal, form: &Form) -> El {
    let active = goal.state == GoalState::Active;
    let start = if goal.state == GoalState::Paused { "Save and resume" } else { "Save and start" };
    let start = (!active).then(|| press(s, p, start, Kind::Primary, |s: &mut State, _: &mut Tx| goals::save(s, true)));
    let kind = if active { Kind::Primary } else { Kind::Plain };
    let wide = |field: El| row().w_full().child(field);
    col()
        .w_full()
        .pt(4.0)
        .px(14.0)
        .pb(14.0)
        .gap(12.0)
        .child(wide(field(p, &form.outcome, "goal-outcome", "Goal", 58.0, |form| &mut form.outcome)))
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(wide(field(p, &form.criteria, "goal-criteria", "Done when", 98.0, |form| &mut form.criteria)))
                .child(meta(p, "One on each line. A separate agent checks every one.").wrap()),
        )
        .child(
            row()
                .w_full()
                .gap(12.0)
                .child(field(p, &form.cost, "goal-cost", "Most to spend ($)", 38.0, |form| &mut form.cost))
                .child(field(p, &form.hours, "goal-hours", "Hours of work", 38.0, |form| &mut form.hours))
                .child(field(p, &form.threads, "goal-threads", "Threads at once", 38.0, |form| &mut form.threads)),
        )
        .children(s.goal.notice.as_ref().map(|text| body(text, 400.0, p.danger.c())))
        .child(
            row()
                .gap(8.0)
                .flex_wrap()
                .children(start)
                .child(press(s, p, "Save", kind, |s: &mut State, _: &mut Tx| goals::save(s, false)))
                .child(press(s, p, "Cancel", Kind::Quiet, |s: &mut State, _: &mut Tx| goals::close_form(s))),
        )
}
