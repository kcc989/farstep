//! What stands over the message box while the agent works or waits: its task list, the pull
//! request, and the button to the latest message (`Tasks.ts`).

use rune::{El, ScrollSpec, Tx, col, el, row};

use super::parts::{elevate, icon, label, link, spinner};
use super::thread::set_details;
use crate::app::{Route, State};
use crate::beside::on_side;
use crate::changes;
use crate::generated::contract::{CheckState, Review, ThreadState, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::reviews;
use crate::tasks::{Progress, tasks_of};
use crate::theme::sans;

fn card(p: &Palette) -> El {
    elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.control)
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
    let find = |state: Progress| tasks.iter().find(|task| task.state == state);
    let now = find(Progress::Working).or_else(|| find(Progress::Waiting));
    let done = tasks.iter().filter(|task| task.state == Progress::Done).count();
    let meta = sans(tokens::TYPE_META, 18.75, 400.0);
    let head = row()
        .w_full()
        .h(36.0)
        .px(14.0)
        .gap(9.0)
        .items_center()
        .child(spinner(13.0, p, p.primary.c()))
        .child(
            label(now.map_or("Finishing", |task| task.title.as_str()), sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        )
        .child(label(format!("{done}/{} done", tasks.len()), meta, p.ink3.c()))
        .child(icon(if s.tasks_open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_UP_W2 }, 14.0, p.ink3.c()))
        .key("tasks")
        .on_press(|s: &mut State| s.tasks_open = !s.tasks_open);
    let rows = tasks.iter().map(|task| {
        let mark = el().size(13.0, 13.0).mt(3.0).radius(tokens::RADIUS_PILL).center();
        let (mark, ink, weight) = match task.state {
            Progress::Done => (mark.child(icon(&icons::CHECK_W24, 12.0, p.ink3.c())), p.ink3.c(), 400.0),
            Progress::Working => (mark.border(4.0, p.ink.c()), p.ink.c(), 500.0),
            Progress::Waiting => (mark.border(1.5, p.ink3.c()), p.ink2.c(), 400.0),
        };
        let title =
            label(&task.title, sans(tokens::TYPE_UI, 21.0, weight), ink).wrap().grow(1.0).flex_basis(0.0).min_w(0.0);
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

/// `.jump-latest`: shown when the newest message is far below. Blue when more came since.
fn jump(s: &State, p: &Palette) -> El {
    let transcript = s.at("thread-scroll");
    let fresh = s.data.entries.len() > s.seen;
    let button = if fresh {
        row()
            .h(36.0)
            .pl(11.0)
            .pr(14.0)
            .gap(7.0)
            .items_center()
            .fill(p.notice.c())
            .child(icon(&icons::ARROW_DOWN, 17.0, p.on_notice.c()))
            .child(label("New messages", sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.on_notice.c()))
    } else {
        el().size(36.0, 36.0).center().fill(p.raised.c()).child(icon(&icons::ARROW_DOWN, 17.0, p.ink2.c()))
    };
    elevate(button.radius(tokens::RADIUS_PILL), p.lift)
        .key("jump-latest")
        .on_press(move |_: &mut State, tx: &mut Tx| tx.scroll_to_bottom(transcript.clone()))
}

/// `.pr-chip`: the thread's pull request, or its change to a stored repository, always in view.
fn pr_chip(s: &State, p: &Palette) -> Option<El> {
    let thread = s.data.thread.as_ref()?;
    let change = changes::main_of(thread)?;
    let status = changes::word(thread, &change);
    let name = match (&change.url, change.number) {
        (Some(url), _) => format!("#{}", changes::number(url)),
        (None, Some(number)) => format!("#{}", number.0),
        (None, None) => format!("+{} −{}", change.insertions.0, change.deletions.0),
    };
    // A pull request has its checks on its host, one press away.
    let checks = changes::checks_of(&s.data.change_checks, &change).filter(|_| change.url.is_none());
    let word = if status == "Open" { checks.and_then(|found| changes::checks_word(found.state)) } else { Some(status) };
    let failed: Vec<&str> = checks
        .iter()
        .flat_map(|found| &found.checks)
        .filter(|check| check.state == CheckState::Failure)
        .map(|check| check.name.as_str())
        .collect();
    let help = if failed.is_empty() {
        "Review changes".to_owned()
    } else {
        format!("Failed: {}. Review changes", failed.join(", "))
    };
    let style = sans(tokens::TYPE_CONTROL, 19.5, 500.0);
    let ink = if status == "Merged" || status == "Closed" { p.ink3.c() } else { p.primary.c() };
    let chip = row()
        .h(36.0)
        .px(14.0)
        .gap(7.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.raised.c())
        .child(icon(&icons::PULL_REQUEST_W2, 15.0, ink))
        .child(label(name, style, p.ink.c()))
        .children(word.map(|word| label(word, style, if word == "Checks failed" { p.danger.c() } else { p.ink3.c() })));
    let chip = elevate(chip, p.lift).key(s.at("pr-chip"));
    Some(match change.url {
        Some(url) => {
            chip.hover_fill(p.sunken.c()).help("View on GitHub").on_press(move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&url);
            })
        }
        None => {
            let first = crate::review::repositories(thread).into_iter().next();
            chip.hover_fill(p.sunken.c())
                .help(&help)
                .on_press(move |s: &mut State| crate::review::open(s, first.clone()))
        }
    })
}

/// `.review-result`: how the reviews ended, the worst first. It opens the panel that has them.
fn result_chip(s: &State, p: &Palette) -> Option<El> {
    let thread = s.data.thread.as_ref().filter(|thread| changes::has_open(thread))?;
    let result = reviews::worst_result(thread, &s.data.reviews, s.now)?;
    let right = s.right;
    let style = || sans(tokens::TYPE_CONTROL, 19.5, 500.0);
    let glyph = if result.good { &icons::READY_W2 } else { &icons::INFO_W2 };
    let chip = row()
        .h(36.0)
        .max_w_full()
        .min_w(0.0)
        .px(14.0)
        .gap(7.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.raised.c())
        .hover_fill(p.sunken.c())
        .child(icon(glyph, 15.0, p.ink3.c()))
        .child(label(result.name, style(), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(label(result.label, style(), p.ink3.c()).shrink().min_w(0.0).truncate())
        .children((result.more > 0).then(|| label(format!("+{}", result.more), style(), p.ink3.c())));
    Some(
        elevate(chip, p.lift)
            .key(s.at("review-result"))
            .help("Show what the reviews found")
            .on_press(move |s: &mut State| on_side(s, right, |s| set_details(s, true))),
    )
}

/// `.review-chip`: each review that runs, and the way to the setting that turned it on
/// (`ReviewChips`).
fn review_chips(s: &State, p: &Palette) -> Vec<El> {
    let Some(thread) = s.data.thread.as_ref().filter(|thread| changes::has_open(thread)) else { return Vec::new() };
    let chip = |review: &Review| {
        let watch = row()
            .h_full()
            .pl(14.0)
            .pr(6.0)
            .gap(7.0)
            .items_center()
            .shrink()
            .min_w(0.0)
            .child(spinner(13.0, p, p.ink.c()))
            .child(
                label(reviews::running_text(review), sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink.c())
                    .shrink()
                    .min_w(0.0)
                    .truncate(),
            )
            .key(s.at(&format!("review-chip-{}", review.id)))
            .help("Watch the review");
        let setting = row()
            .h_full()
            .pl(7.0)
            .pr(13.0)
            .items_center()
            .child(icon(&icons::GEAR, 15.0, p.ink3.c()))
            .key(s.at(&format!("review-chip-setting-{}", review.id)))
            .help("Choose which agents review your changes");
        let chip = row()
            .h(36.0)
            .max_w_full()
            .min_w(0.0)
            .items_center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.raised.c())
            .hover_fill(p.sunken.c())
            .child(link(watch, Route::Thread(thread.project_id.clone(), review.reviewer_id.clone())))
            .child(link(setting, Route::ReviewAgents(thread.project_id.clone())));
        elevate(chip, p.lift)
    };
    s.data.reviews.iter().filter(|review| reviews::is_running(review, s.now)).map(chip).collect()
}

/// `.pr-chips`: they wrap where the thread is narrow.
fn chips(s: &State, p: &Palette, card_away: bool) -> Option<El> {
    let chip = pr_chip(s, p)?;
    let line = row().min_w(0.0).shrink().flex_wrap().gap(8.0).justify_center();
    // The review pane has a Merge of its own.
    let stored = |thread: &&ThreadSummary| {
        s.review.is_none() && changes::of(thread).iter().any(|change| change.url.is_none() && changes::is_open(change))
    };
    let merge = || super::merging::merge_chip(s, p, s.data.thread.as_ref().filter(stored)?);
    let merge = card_away.then(merge).flatten();
    let result = card_away.then(|| result_chip(s, p)).flatten();
    Some(line.child(chip).children(merge).children(result).children(review_chips(s, p)))
}

/// `.dock-status`: the task the agent does now, and the pull request. The chip and the arrow
/// stand side by side in the middle; a task list fills the line, and then the arrow is above.
fn status(s: &State, p: &Palette, card_away: bool) -> Option<El> {
    let (tasks, chip) = (task_list(s, p), chips(s, p, card_away));
    if tasks.is_none() && chip.is_none() {
        return None;
    }
    if tasks.is_none() && s.far_up {
        let line = row().w_full().mb(8.0).gap(8.0).items_center().justify_center();
        return Some(line.children(chip).child(jump(s, p)));
    }
    let tasks = tasks.map(|tasks| tasks.grow(1.0).flex_basis(0.0).min_w(0.0));
    Some(row().w_full().mb(8.0).gap(8.0).items_end().justify_center().children(tasks).children(chip))
}

/// `room`: a thread can open beside the chat. `card_away`: the panel with the change's card is not on
/// show, so chips have its Merge and say how the reviews ended.
pub fn over_composer(s: &State, p: &Palette, room: bool, card_away: bool) -> Vec<El> {
    let in_line = task_list(s, p).is_none() && pr_chip(s, p).is_some();
    let jump = (s.far_up && !in_line).then(|| row().w_full().justify_center().mb(8.0).child(jump(s, p)));
    [
        jump,
        super::goals::card(s, p, room),
        super::auto_notice::card(s, p),
        super::principles::offer(s, p, room),
        status(s, p, card_away),
    ]
    .into_iter()
    .flatten()
    .collect()
}
