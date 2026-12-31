//! The tab with the attempts at one task side by side (`AttemptsPanel` in `Attempts.ts`), where the
//! owner keeps one.

use super::parts::Words as _;
use rune::{El, GridTrack, ScrollSpec, col, el, row};

use super::composer::money;
use super::parts::{button, elevate, label, state_glyph, step_link};
use super::prose::message_prose;
use crate::app::{State, thread_on_show};
use crate::attempts::{is_trying, keep, kept, number, rivals, task_title, with};
use crate::beside::on_side;
use crate::changes;
use crate::generated::contract::{InboxChangeTone, ThreadState, ThreadSummary};
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// `.attempts-grid`: the least width of a card, and the space between two.
const LEAST: f32 = 300.0;
const GAP: f32 = 16.0;

/// A longer report is cut here: the whole of it is in the chat of the attempt.
const REPORT: usize = 600;

/// `room`: the width of the tab.
pub fn view(s: &State, p: &Palette, thread: &ThreadSummary, room: f32) -> El {
    let all = with(thread, &s.data.threads);
    let wide = room.min(1080.0) - 48.0;
    let columns = (((wide + GAP) / (LEAST + GAP)) as usize).clamp(1, all.len().max(1));
    let error = (s.attempts.error.as_ref())
        .map(|error| label(error, sans(tokens::TYPE_META, 18.75, 400.0), p.danger.c()).wraps());
    let head = col()
        .w_full()
        .gap(6.0)
        .child(label(task_title(thread), sans(tokens::TYPE_CARD_TITLE, 26.0, 600.0), p.ink.c()).wraps())
        .child(label(lead(&all), sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).max_w(620.0).wraps())
        .children(error);
    let cards = all.iter().map(|one| card(s, p, one, rivals(one, &all)));
    let grid = el().w_full().grid_columns(&vec![GridTrack::fr(1.0); columns]).gap(GAP).children(cards);
    let column = col().w_full().max_w(1080.0).pt(28.0).px(24.0).pb(48.0).gap(20.0).child(head).child(grid);
    col()
        .key(s.at("thread-attempts"))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().child(column))
}

/// Where the choice stands, over the attempts (`leadOf`).
fn lead(all: &[&ThreadSummary]) -> String {
    if let Some(one) = all.iter().find(|one| kept(one) == Some(true)) {
        return format!("You kept attempt {}. The others are closed, and their branches stay.", number(one));
    }
    let then = "Keep one, and Farstep stops the others and closes their changes. Nothing merges by itself before that.";
    match all.iter().filter(|one| rivals(one, all) > 0 && is_trying(one)).count() {
        0 => then.to_owned(),
        1 => format!("1 of {} still works. {then}", all.len()),
        working => format!("{working} of {} still work. {then}", all.len()),
    }
}

/// What an attempt is now, in the words of the choice once there is one (`wordOf`).
fn word(thread: &ThreadSummary) -> &'static str {
    match (kept(thread), thread.state) {
        (Some(true), _) => "Kept",
        (Some(false), _) => "Closed",
        (None, ThreadState::Working) => "Working",
        (None, ThreadState::Landing) => "Landing",
        (None, ThreadState::WaitingOnYou) => "Waiting on you",
        (None, ThreadState::Resolved) => "Resolved",
        (None, ThreadState::Idle) if is_trying(thread) => "Idle",
        (None, ThreadState::Idle | ThreadState::ReadyForReview) => "Ended",
    }
}

fn clipped(text: &str) -> String {
    let Some((at, _)) = text.char_indices().nth(REPORT) else { return text.to_owned() };
    let cut = text[..at].rfind(char::is_whitespace).unwrap_or(at);
    format!("{}…", &text[..cut])
}

/// The size of the changes, how they stand and what the attempt cost.
fn facts(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let all = changes::of(thread);
    let sum = |of: fn(&crate::generated::contract::ThreadChange) -> f64| all.iter().map(of).sum::<f64>();
    let size = if all.is_empty() {
        label("No code changes", small, p.ink3.c())
    } else {
        let files = sum(|change| change.files.0);
        let files = format!("{files} file{}", if files == 1.0 { "" } else { "s" });
        row()
            .gap(4.0)
            .child(label(files, small, p.ink3.c()))
            .child(label(format!("+{}", sum(|change| change.insertions.0)), small, p.diff_add_ink.c()))
            .child(label(format!("−{}", sum(|change| change.deletions.0)), small, p.danger.c()))
    };
    let open = (kept(thread) != Some(false))
        .then(|| changes::status_of(thread, &s.data.change_checks, &s.data.change_reviews, s.now));
    let status = open.flatten().map(|(text, tone)| {
        let ink = match tone {
            Some(InboxChangeTone::Danger) => p.danger,
            Some(InboxChangeTone::Signal) => p.signal,
            None => p.ink3,
        };
        label(text, small, ink.c())
    });
    let cost = thread.spend.as_ref().map(|spend| label(money(spend.cost_usd.0), small, p.ink3.c()));
    row().w_full().flex_wrap().gap(12.0).child(size).children(status).children(cost)
}

fn card(s: &State, p: &Palette, thread: &ThreadSummary, rivals: usize) -> El {
    let right = s.right;
    let id = thread.id.clone();
    let head = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(state_glyph(thread.state, false, p, p.ink2.c()))
        .child(label(format!("Attempt {}", number(thread)), sans(13.0, 19.5, 600.0), p.ink.c()))
        .child(el().grow(1.0))
        .child(label(word(thread), sans(13.0, 19.5, 400.0), p.ink3.c()));
    let quiet = |text: &str| label(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wraps();
    let report = match (&thread.report, &thread.doing) {
        (Some(report), _) => message_prose(s, &clipped(&report.summary), p),
        (None, Some(doing)) if thread.state == ThreadState::Working => quiet(doing),
        _ if is_trying(thread) => quiet("No report yet"),
        _ => quiet("No report"),
    };
    let press = |name: &str, text: &str, primary: bool| {
        button(p, text, primary, 36.0).key(s.at(&format!("attempt-{}-{name}", number(thread))))
    };
    let actions = if s.attempts.asked.as_ref() == Some(&thread.id) {
        let others = if rivals == 1 { "the other".to_owned() } else { format!("the other {rivals}") };
        let sure = press("sure", &format!("Keep it and close {others}"), true)
            .on_press(move |s: &mut State| on_side(s, right, |s| keep(s, id.clone())));
        let no = press("no", "Cancel", false).on_press(move |s: &mut State| s.side(right).attempts.asked = None);
        vec![sure, no]
    } else {
        let here = thread_on_show(s).as_ref() == Some(&thread.id);
        let open = (!here).then(|| step_link(press("open", "Open", false), s, &thread.project_id, &thread.id));
        let choose = (rivals > 0).then(|| {
            press("keep", "Keep this one", false)
                .on_press(move |s: &mut State| s.side(right).attempts.asked = Some(id.clone()))
        });
        open.into_iter().chain(choose).collect()
    };
    let actions = (!actions.is_empty()).then(|| row().w_full().flex_wrap().pt(4.0).gap(8.0).children(actions));
    let card = col()
        .w_full()
        .min_w(0.0)
        .px(16.0)
        .py(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .child(head)
        .child(col().w_full().grow(1.0).child(report))
        .child(facts(s, p, thread))
        .children(actions);
    elevate(card, p.e1)
}
