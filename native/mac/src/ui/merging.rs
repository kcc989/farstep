//! Merging (`Merging.ts`): the rule in Project settings, and the buttons on a change. The queue
//! shows in the Threads panel (`threads.rs`).

use super::parts::Words as _;
use rune::{El, Tx, col, el, row};

use super::flat;
use super::parts::{button, elevate, icon, label, quiet_button};
use crate::app::State;
use crate::generated::contract::{MergeAllowed, MergeMethod, Merges, QueuedMergeState, ThreadState, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::select::Options;
use crate::theme::sans;

/// "9:44 PM", with the day when it is not today (`clockOf`).
pub fn clock_of(at: f64) -> String {
    let zone = jiff::tz::TimeZone::system();
    let Ok(stamp) = jiff::Timestamp::from_millisecond(at as i64) else { return String::new() };
    let time = stamp.to_zoned_datetime(zone.clone());
    let today = jiff::Timestamp::now().to_zoned_datetime(zone).date() == time.date();
    time.strftime(if today { "%-I:%M %p" } else { "%a %-I:%M %p" }).to_string()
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

const OUT: &str = "Take out of the queue";

fn merge_label(thread: &ThreadSummary) -> &'static str {
    let open = crate::changes::of(thread).iter().filter(|change| crate::changes::is_open(change)).count();
    if open > 1 { "Merge all" } else { "Merge" }
}

fn verified_label(name: &str) -> String {
    format!("{name} when verified")
}

/// The name that the button of `merge_parts` has now (`mergePress`). `Some(None)`: nothing to press that
/// merges. `None`: not known yet.
pub fn press_name(s: &State, thread: &ThreadSummary) -> Option<Option<String>> {
    if !crate::app::state_known(s, thread) || !s.data.loaded && s.data.reviews.is_empty() {
        return None;
    }
    let merges = s.data.merges.as_ref()?;
    let queued = merges.queue.iter().any(|entry| entry.thread_id == thread.id);
    let name = merge_label(thread);
    Some(
        (!queued && can_merge(merges, thread))
            .then(|| if in_review(s, thread) { verified_label(name) } else { name.to_owned() }),
    )
}

type Act = fn(&mut State, String);

const FORCE: &str = "Force merge";

/// The first press on "Force merge": the card asks once more.
fn ask_force(s: &mut State, thread_id: String) {
    s.merging.notice = None;
    s.merging.forcing = Some(thread_id);
}

/// Whether a person can force the merge here (`forceProblem`): of a change that Farstep stores, whose
/// thread rests, and that something holds.
fn can_force(s: &State, thread: &ThreadSummary) -> bool {
    let Some(merges) = s.data.merges.as_ref().filter(|merges| merges.can_force == Some(true)) else { return false };
    let all = crate::changes::of(thread);
    let mut open = all.iter().filter(|change| crate::changes::is_open(change));
    let stored = crate::changes::has_open(thread) && open.all(|change| change.url.is_none());
    let (_, stands) = crate::changes::standing(thread, &s.data.change_checks, &s.data.reviews, &merges.queue, s.now);
    stored && thread.state != ThreadState::Working && stands != crate::changes::Standing::Ready
}

/// `.merge-split`: a quiet button and beside it a small menu with the other ways to merge (`MergeNow`):
/// "Merge now", which does not wait for the review that runs, and "Force merge", which waits for
/// nothing. `radius`: of the outer corners.
fn split(
    s: &State,
    p: &Palette,
    text: &str,
    ways: Vec<(String, Act)>,
    (key, radius): (String, f32),
    act: impl Fn(&mut State) + 'static,
    thread_id: String,
) -> El {
    let part = || row().h(36.0).center().hover_fill(p.sunken.c());
    let main = part()
        .grow(1.0)
        .pl(14.0)
        .pr(10.0)
        .corners([radius, 0.0, 0.0, radius])
        .child(label(text, sans(13.0, 16.0, 500.0), p.ink.c()))
        .key(key.clone())
        .on_press(act);
    let anchor = format!("{key}-more");
    let more = part()
        .w(33.0)
        .corners([0.0, radius, radius, 0.0])
        .child(icon(&icons::CHEVRON_DOWN_W2, 14.0, p.ink2.c()))
        .key(anchor.clone())
        .label("More ways to merge")
        .on_press(move |s: &mut State, tx: &mut Tx| {
            let (ways, id) = (ways.clone(), thread_id.clone());
            let menu = Options::new(ways.iter().map(|(name, _)| (name.clone(), name.clone())), "");
            crate::select::open(s, tx, anchor.clone(), menu, move |s: &mut State, picked| {
                if let Some((_, run)) = ways.iter().find(|(name, _)| name == picked) {
                    run(s, id);
                }
            });
        });
    let line = el().w(1.0).h(36.0).fill(p.line.c());
    let both = row().h(36.0).items_center().radius(radius).fill(p.raised.c());
    waits(s, elevate(both.child(main).child(line).child(more), p.control))
}

/// A review of one of the thread's open changes runs, and the deployment can wait for it.
fn in_review(s: &State, thread: &ThreadSummary) -> bool {
    let can_wait = s.data.merges.as_ref().is_some_and(|merges| merges.can_wait == Some(true));
    can_wait && crate::changes::in_review(thread, &s.data.reviews, s.now)
}

/// "Merge" at the foot of the review pane, for a change that can go in the queue.
pub fn queue_button(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    // Whether a review runs, or the change is merged, is not known yet: a button that merges at once
    // must not show first.
    if !crate::app::state_known(s, thread) || !s.data.loaded && s.data.reviews.is_empty() {
        return None;
    }
    let merges = s.data.merges.as_ref()?;
    if !can_merge(merges, thread) || merges.queue.iter().any(|entry| entry.thread_id == thread.id) {
        return None;
    }
    let right = s.right;
    // The chat and the change's card say how the merge goes, so the pane gives the room back.
    let press = |run: Act| {
        let id = thread.id.clone();
        move |s: &mut State| {
            crate::beside::on_side(s, right, crate::review::close);
            run(s, id.clone());
        }
    };
    let at_once: Act = |s, id| {
        crate::review::close(s);
        merging::merge(s, id);
    };
    let (text, key) = (merge_label(thread), s.at("review-merge"));
    if in_review(s, thread) {
        let (wait, now) = (verified_label(text), format!("{text} now"));
        let look = (key, tokens::RADIUS_BUTTON);
        let act = press(merging::merge_when_verified);
        return Some(split(s, p, &wait, vec![(now, at_once)], look, act, thread.id.clone()));
    }
    Some(waits(s, button(p, text, true, 36.0)).key(key).on_press(press(merging::merge)))
}

/// "Merge" on the change of a thread at rest, or how its merge goes and the way out of the queue
/// (`MergeButton`). `radius`: of its corners.
fn merge_parts(
    s: &State,
    p: &Palette,
    thread: &ThreadSummary,
    key: String,
    radius: f32,
    force: bool,
) -> Option<(Option<String>, El)> {
    // Whether a review runs, or the change is merged, is not known yet: a button that merges at once
    // must not show first.
    if !crate::app::state_known(s, thread) || !s.data.loaded && s.data.reviews.is_empty() {
        return None;
    }
    let merges = s.data.merges.as_ref()?;
    let waiting = merges.queue.iter().find(|entry| entry.thread_id == thread.id);
    let press = |run: Act| {
        let id = thread.id.clone();
        move |s: &mut State| run(s, id.clone())
    };
    if waiting.is_none() && !can_merge(merges, thread) {
        let alone = || waits(s, button(p, FORCE, false, 36.0)).radius(radius).key(key).on_press(press(ask_force));
        return force.then(|| (None, alone()));
    }
    let take_out: Act = |s, id| merging::queue(s, id, false);
    let name = merge_label(thread);
    // A change that merges already waits for no review.
    let can_wait = waiting.is_none_or(|entry| entry.state == QueuedMergeState::Waiting);
    let skips_review = can_wait && in_review(s, thread);
    let act = if skips_review || force {
        let (text, run) = match waiting {
            None if skips_review => (verified_label(name), merging::merge_when_verified as Act),
            None => (name.to_owned(), merging::merge as Act),
            Some(_) => (OUT.to_owned(), take_out),
        };
        let now = skips_review.then(|| (format!("{name} now"), merging::merge as Act));
        let ways = now.into_iter().chain(force.then(|| (FORCE.to_owned(), ask_force as Act))).collect();
        split(s, p, &text, ways, (key, radius), press(run), thread.id.clone())
    } else {
        let (text, run) = if waiting.is_none() { (name, merging::merge as Act) } else { (OUT, take_out) };
        waits(s, button(p, text, waiting.is_none(), 36.0)).radius(radius).key(key).on_press(press(run))
    };
    Some((waiting.map(|entry| entry.note.clone()), act))
}

/// `.pull-merge`: the merge at the top of the tab with the thread's changes, and how it goes.
pub fn card_merge(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let force = can_force(s, thread);
    if force && s.merging.forcing.as_ref() == Some(&thread.id) {
        return Some(force_question(s, p, thread));
    }
    let (note, act) = merge_parts(s, p, thread, s.at("merge-change"), tokens::RADIUS_BUTTON, force).unzip();
    let failed = s.merging.notice.as_ref().map(|text| flat::bad(p, text));
    if act.is_none() && failed.is_none() {
        return None;
    }
    let note =
        note.flatten().map(|note| label(note, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wraps().max_w_full());
    Some(row().min_w(0.0).shrink().flex_wrap().items_center().gap(12.0).children(note).children(act).children(failed))
}

/// `.merge-force`: the question before a merge that waits for nothing.
fn force_question(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let text = "Merge it as it is, without waiting for checks or reviews?";
    let id = thread.id.clone();
    let yes = waits(s, flat::danger(p, FORCE).h(36.0)).key(s.at("merge-force"));
    let no = quiet_button(p, "Cancel").h(36.0).key(s.at("merge-force-cancel"));
    row()
        .min_w(0.0)
        .shrink()
        .flex_wrap()
        .items_center()
        .gap(8.0)
        .child(label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wraps())
        .child(yes.on_press(move |s: &mut State| merging::force(s, id.clone())))
        .child(no.on_press(|s: &mut State| s.merging.forcing = None))
}

/// `.merge-chip`: Merge over the message box, while a person can press it. The chip of the change
/// beside it says how the merge goes, and the tab Pull requests has the way out of the queue.
pub fn merge_chip(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let queued = s.data.merges.as_ref()?.queue.iter().any(|entry| entry.thread_id == thread.id);
    let parts = if queued { None } else { merge_parts(s, p, thread, s.at("merge-chip"), tokens::RADIUS_PILL, false) };
    let failed = s.merging.notice.as_ref().map(|text| {
        let words = label(text, sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.danger.c()).shrink().min_w(0.0).truncate();
        let pill = row().h(36.0).px(14.0).min_w(0.0).shrink().items_center().radius(tokens::RADIUS_PILL);
        elevate(pill.fill(p.raised.c()).child(words), p.lift)
    });
    if parts.is_none() && failed.is_none() {
        return None;
    }
    let act = parts.map(|(_, act)| elevate(act, p.lift));
    Some(row().min_w(0.0).shrink().gap(8.0).items_center().children(act).children(failed))
}

/// What allowed a merge (`allowedLabel`).
pub fn allowed(by: &MergeAllowed) -> String {
    match by {
        MergeAllowed::Person { by: None } => "Merged by the owner".into(),
        MergeAllowed::Person { by: Some(by) } => format!("Merged by {}", by.name),
        MergeAllowed::Approval { by: None, .. } => "Approved in the chat".into(),
        MergeAllowed::Approval { by: Some(None), .. } => "Approved by the owner".into(),
        MergeAllowed::Approval { by: Some(Some(by)), .. } => format!("Approved by {}", by.name),
        MergeAllowed::Rule => "Allowed by the merge rule".into(),
        MergeAllowed::Grant { by: None, .. } => "Allowed by a time grant".into(),
        MergeAllowed::Grant { by: Some(by), .. } => format!("Allowed by the time grant of {}", by.name),
    }
}
