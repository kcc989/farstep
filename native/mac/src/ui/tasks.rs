//! What stands over the message box while the agent works or waits: its task list, a plan that
//! waits for a yes, and the button to the latest message (`Tasks.ts`, `planRow`).

use rune::{El, ScrollSpec, Tx, col, el, row};

use super::parts::{button, elevate, icon, label, spinner};
use crate::app::{State, approve_plan, plan_waits};
use crate::generated::contract::{Entry, PermissionMode, ThreadState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::tasks::{Progress, tasks_of};
use crate::theme::sans;

/// "4:05", "1:02:09".
fn clock(ms: f64) -> String {
    let seconds = (ms / 1000.0).max(0.0) as u64;
    let (hours, minutes, seconds) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if hours > 0 { format!("{hours}:{minutes:02}:{seconds:02}") } else { format!("{minutes}:{seconds:02}") }
}

fn card(p: &Palette) -> El {
    elevate(col().w_full().mb(8.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.control)
}

/// The agent's tasks: the one it does now, and the list when it is opened (`taskList`).
fn task_list(s: &State, p: &Palette) -> Option<El> {
    if s.data.thread.as_ref()?.state != ThreadState::Working {
        return None;
    }
    let tasks = tasks_of(&s.data.entries);
    if tasks.is_empty() {
        return None;
    }
    let since = s.data.entries.iter().rev().find_map(|entry| match entry {
        Entry::User { at, .. } => Some(at.0),
        _ => None,
    });
    let find = |state: Progress| tasks.iter().find(|task| task.state == state);
    let now = find(Progress::Working).or_else(|| find(Progress::Waiting));
    let done = tasks.iter().filter(|task| task.state == Progress::Done).count();
    let meta = sans(12.5, 18.75, 400.0);
    let head = row()
        .w_full()
        .h(38.0)
        .px(14.0)
        .gap(9.0)
        .items_center()
        .child(spinner(13.0, p, p.ink.c()))
        .child(
            label(now.map_or("Finishing", |task| task.title.as_str()), sans(13.5, 20.25, 400.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(label(format!("{done} of {}", tasks.len()), meta, p.ink3.c()))
        .children(since.map(|since| label(clock(s.now - since), meta, p.ink3.c())))
        .child(icon(if s.tasks_open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_UP_W2 }, 14.0, p.ink3.c()))
        .key("tasks")
        .on_press(|s: &mut State| s.tasks_open = !s.tasks_open);
    let rows = tasks.iter().map(|task| {
        let mark = el().size(13.0, 13.0).mt(3.0).radius(999.0).center();
        let (mark, ink, weight) = match task.state {
            Progress::Done => (mark.child(icon(&icons::CHECK_W24, 12.0, p.ink3.c())), p.ink3.c(), 400.0),
            Progress::Working => (mark.border(4.0, p.ink.c()), p.ink.c(), 500.0),
            Progress::Waiting => (mark.border(1.5, p.ink3.c()), p.ink2.c(), 400.0),
        };
        let title = label(&task.title, sans(13.5, 20.25, weight), ink).wrap().grow(1.0).flex_basis(0.0).min_w(0.0);
        row().w_full().py(4.0).gap(9.0).child(mark).child(title)
    });
    let list = s.tasks_open.then(|| {
        col()
            .key("tasks-list")
            .w_full()
            .max_h(320.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().w_full().pt(2.0).px(14.0).pb(12.0).children(rows))
    });
    Some(card(p).child(head).children(list))
}

/// In plan mode, when the agent has answered: start the work, or write what to change.
fn plan_row(p: &Palette) -> El {
    let text = label("Start this plan? Or write what to change.", sans(13.5, 20.25, 400.0), p.ink2.c());
    let start = |mode: PermissionMode| move |s: &mut State| approve_plan(s, mode);
    card(p).child(
        row()
            .w_full()
            .py(8.0)
            .pr(8.0)
            .pl(14.0)
            .gap(8.0)
            .items_center()
            .child(text.grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
            .child(
                button(p, "Approve and accept edits", false, 32.0)
                    .key("plan-edits")
                    .on_press(start(PermissionMode::AcceptEdits)),
            )
            .child(button(p, "Approve", true, 32.0).key("plan-ask").on_press(start(PermissionMode::Ask))),
    )
}

/// `.jump-latest`: shown when the newest message is far below. Blue when more came since.
fn jump(s: &State, p: &Palette) -> El {
    let transcript = s.at("thread-scroll");
    let fresh = s.data.entries.len() > s.seen;
    let button = if fresh {
        row()
            .h(34.0)
            .pl(11.0)
            .pr(14.0)
            .gap(7.0)
            .items_center()
            .fill(p.notice.c())
            .child(icon(&icons::ARROW_DOWN_W2, 16.0, p.on_notice.c()))
            .child(label("New messages", sans(13.5, 20.25, 500.0), p.on_notice.c()))
    } else {
        el().size(34.0, 34.0).center().fill(p.raised.c()).child(icon(&icons::ARROW_DOWN_W2, 16.0, p.ink2.c()))
    };
    let button = elevate(button.radius(999.0), p.control)
        .key("jump-latest")
        .on_press(move |_: &mut State, tx: &mut Tx| tx.scroll_to_bottom(transcript.clone()));
    row().w_full().justify_center().mb(8.0).child(button)
}

pub fn over_composer(s: &State, p: &Palette) -> Vec<El> {
    let jump = s.far_up.then(|| jump(s, p));
    let plan = plan_waits(s).then(|| plan_row(p));
    [jump, task_list(s, p), plan].into_iter().flatten().collect()
}
