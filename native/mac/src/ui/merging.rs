//! Merging (`Merging.ts`): the rule in Project settings, and the buttons on a change. The grant and
//! the queue show in the Threads panel (`threads.rs`).

use rune::{El, col, row};

use super::flat;
use super::parts::{button, elevate, label};
use crate::app::State;
use crate::generated::contract::{MergeAllowed, MergeGrant, MergeMethod, Merges, ThreadState, ThreadSummary};
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::theme::sans;

/// "9:44 PM", with the day when it is not today (`clockOf`).
pub fn clock_of(at: f64) -> String {
    let zone = jiff::tz::TimeZone::system();
    let Ok(stamp) = jiff::Timestamp::from_millisecond(at as i64) else { return String::new() };
    let time = stamp.to_zoned_datetime(zone.clone());
    let today = jiff::Timestamp::now().to_zoned_datetime(zone).date() == time.date();
    time.strftime(if today { "%-I:%M %p" } else { "%a %-I:%M %p" }).to_string()
}

pub fn grant_text(grant: &MergeGrant) -> String {
    let by = grant.by.as_ref().map(|by| format!(", allowed by {}", by.name)).unwrap_or_default();
    let all = if grant.all_paths { ". Also the files that always ask." } else { "" };
    format!("Merges without asking until {}{by}{all}", clock_of(grant.until.0))
}

/// What a yes to an agent's request for a grant means (`grantAsked`). `None`: another tool.
pub fn grant_asked(tool: &str, input: &str) -> Option<String> {
    if tool != "mcp__project__merge_grant" {
        return None;
    }
    let input: serde_json::Value = serde_json::from_str(input).ok()?;
    let until: jiff::Timestamp = input.get("until")?.as_str()?.parse().ok()?;
    let paths = if input.get("allPaths")?.as_bool()? {
        "This includes the files that always ask, such as migrations and sign-in code."
    } else {
        "Files that always ask, such as migrations and sign-in code, still ask."
    };
    Some(format!(
        "Until {}, finished changes in this project merge without a question to you when their checks pass. {paths} You can end it at any time.",
        clock_of(until.as_millisecond() as f64)
    ))
}

/// A button that is pale while a change runs.
pub fn waits_while(busy: bool, element: El) -> El {
    if busy { element.opacity(0.45) } else { element }
}

pub fn waits(s: &State, element: El) -> El {
    waits_while(s.merging.busy, element)
}

/* ---------- Project settings ---------- */

/// How changes go in, when the project does not leave it to each repository.
fn method_text(method: Option<MergeMethod>) -> Option<&'static str> {
    match method? {
        MergeMethod::Auto => None,
        MergeMethod::Squash => Some("Changes go in as one commit."),
        MergeMethod::Merge => Some("Changes go in with a merge commit."),
        MergeMethod::Rebase => Some("Changes go in by a rebase."),
    }
}

/// How changes merge, when a person said in a chat that it is not the usual way (`MergeSettings`).
/// There is nothing to set here, only a way back.
pub fn setting(s: &State, p: &Palette) -> Option<El> {
    let rules = &s.data.merges.as_ref()?.rules;
    let merges = !merging::automatic(rules).is_empty();
    let method = method_text(s.data.project.as_ref().and_then(|project| project.merge_method.flatten()));
    if !merges && method.is_none() && s.merging.notice.is_none() {
        return None;
    }
    let mut facts = Vec::new();
    if merges {
        facts.push(merging::rule_text(&rules.project));
        facts.extend(
            rules
                .repositories
                .iter()
                .map(|(slug, rule)| format!("{slug} has its own rule. {}", merging::rule_text(rule))),
        );
    }
    facts.extend(method.map(str::to_owned));
    let ask = waits(s, button(p, "Ask me each time", false, 36.0)).key("merge-ask-again").on_press(merging::ask_again);
    Some(
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .items_center()
                    .gap(16.0)
                    .child(label("Merges", sans(14.0, 21.0, 600.0), p.ink.c()).grow(1.0))
                    .children(merges.then_some(ask)),
            )
            .child(col().w_full().gap(3.0).children(facts.into_iter().map(|text| flat::note(p, text))))
            .children(s.merging.notice.as_ref().map(|text| flat::bad(p, text))),
    )
}

/* ---------- A thread's change ---------- */

/// Whether a person can merge the thread's changes now. After a merge that did not work, the thread
/// waits for the person, who can try it again.
fn can_merge(merges: &Merges, thread: &ThreadSummary) -> bool {
    let rests = match thread.state {
        ThreadState::ReadyForReview => true,
        ThreadState::WaitingOnYou => merges.held.iter().any(|kept| kept.thread_id == thread.id),
        _ => false,
    };
    rests && crate::changes::has_open(thread)
}

fn merge_label(thread: &ThreadSummary) -> &'static str {
    let open = crate::changes::of(thread).iter().filter(|change| crate::changes::is_open(change)).count();
    if open > 1 { "Merge all" } else { "Merge" }
}

/// "Merge" at the foot of the review pane, for a change that can go in the queue.
pub fn queue_button(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let merges = s.data.merges.as_ref()?;
    if !can_merge(merges, thread) || merges.queue.iter().any(|entry| entry.thread_id == thread.id) {
        return None;
    }
    let id = thread.id.clone();
    let right = s.right;
    Some(waits(s, button(p, merge_label(thread), true, 36.0)).key(s.at("review-merge")).on_press(
        move |s: &mut State| {
            // The chat and the change's card say how the merge goes, so the pane gives the room back.
            crate::beside::on_side(s, right, crate::review::close);
            merging::merge(s, id.clone());
        },
    ))
}

/// "Merge" on the change of a thread at rest, or how its merge goes and the way out of the queue
/// (`MergeButton`).
fn merge_parts(s: &State, p: &Palette, thread: &ThreadSummary, key: String) -> Option<(Option<String>, El)> {
    let merges = s.data.merges.as_ref()?;
    let waiting = merges.queue.iter().find(|entry| entry.thread_id == thread.id);
    if waiting.is_none() && !can_merge(merges, thread) {
        return None;
    }
    let (id, on) = (thread.id.clone(), waiting.is_none());
    let text = if on { merge_label(thread) } else { "Take out of the queue" };
    let act = waits(s, button(p, text, on, 36.0)).key(key).on_press(move |s: &mut State| {
        if on {
            merging::merge(s, id.clone());
        } else {
            merging::queue(s, id.clone(), false);
        }
    });
    Some((waiting.map(|entry| entry.note.clone()), act))
}

/// What a card lets a person do.
#[derive(Clone, Copy)]
pub enum Actions<'a> {
    Both,
    Merge,
    Review(&'a str),
}

/// `.pr-card-actions`: Merge and "Review changes". On the card of one change of several there is only
/// the second, for its `repository`; the card below them all has only the merge.
pub fn card_actions(s: &State, p: &Palette, thread: &ThreadSummary, on: Actions) -> Option<El> {
    let merge = || merge_parts(s, p, thread, s.at("merge-change"));
    let (note, act) = if matches!(on, Actions::Review(_)) { None } else { merge() }.unzip();
    let openers = match on {
        Actions::Both => super::review::opener_of_all(s, p, thread).into_iter().collect(),
        Actions::Merge => Vec::new(),
        Actions::Review(repository) => vec![super::review::opener_of(s, p, thread, repository)],
    };
    if act.is_none() && openers.is_empty() {
        return None;
    }
    Some(
        col()
            .w_full()
            .pt(4.0)
            .gap(6.0)
            .children(note.flatten().map(|note| flat::note(p, note)))
            .child(row().w_full().gap(8.0).flex_wrap().children(act.map(|act| act.grow(1.0))).children(openers))
            .children(s.merging.notice.as_ref().map(|text| flat::bad(p, text))),
    )
}

/// `.merge-chip`: Merge over the message box, for a thread beside a chat.
pub fn merge_chip(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let (note, act) = merge_parts(s, p, thread, s.at("merge-chip"))?;
    let says = |text: &str, ink: rune::Color| {
        let words = label(text, sans(tokens::TYPE_CONTROL, 19.5, 500.0), ink).shrink().min_w(0.0).truncate();
        let pill = row().h(36.0).px(14.0).min_w(0.0).shrink().items_center().radius(tokens::RADIUS_PILL);
        elevate(pill.fill(p.raised.c()).child(words), p.lift)
    };
    Some(
        row()
            .min_w(0.0)
            .shrink()
            .gap(8.0)
            .items_center()
            .children(note.map(|note| says(&note, p.ink2.c())))
            .child(elevate(act.radius(tokens::RADIUS_PILL), p.lift))
            .children(s.merging.notice.as_ref().map(|text| says(text, p.danger.c()))),
    )
}

/// What allowed a merge (`allowedLabel`).
pub fn allowed(by: &MergeAllowed) -> String {
    match by {
        MergeAllowed::Person { by: None } => "Merged by hand".into(),
        MergeAllowed::Person { by: Some(by) } => format!("Merged by {}", by.name),
        MergeAllowed::Approval { .. } => "Approved in the chat".into(),
        MergeAllowed::Rule => "Allowed by the merge rule".into(),
        MergeAllowed::Grant { by: None, goal: Some(true), .. } => "Allowed for its goal".into(),
        MergeAllowed::Grant { by: Some(by), goal: Some(true), .. } => format!("Allowed for its goal by {}", by.name),
        MergeAllowed::Grant { by: None, .. } => "Allowed by a time grant".into(),
        MergeAllowed::Grant { by: Some(by), .. } => format!("Allowed by the time grant of {}", by.name),
    }
}
