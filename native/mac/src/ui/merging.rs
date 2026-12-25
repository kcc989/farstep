//! Merging (`Merging.ts`): the rule and the grant in Project settings, and the buttons on a change.
//! The queue shows in the Threads panel (`threads.rs`).

use rune::{El, Tx, col, el, row, text_input};

use super::controls::switch;
use super::flat;
use super::general::{field_box, select_box};
use super::parts::{button, elevate, icon, label, segmented, setting_head};
use crate::app::State;
use crate::generated::contract::{
    MergeAllowed, MergeGrant, MergeRule, MergeRuleMode, Merges, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::select::Options;
use crate::theme::{mono, sans};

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

pub fn waits(s: &State, element: El) -> El {
    if s.merging.busy { element.opacity(0.45) } else { element }
}

/* ---------- Project settings ---------- */

fn scope_menu(s: &mut State, tx: &mut Tx) {
    let slugs: Vec<String> =
        s.data.project.iter().flat_map(|project| project.repositories.iter().map(|repo| repo.slug.clone())).collect();
    let names = slugs.iter().map(|slug| (slug.clone(), slug.clone()));
    let items = std::iter::once((String::new(), "All repositories".to_owned())).chain(names);
    let selected = s.merging.scope.clone().unwrap_or_default();
    crate::select::open(s, tx, "merge-scope", Options::new(items, selected), |s: &mut State, picked| {
        merging::pick_scope(s, (!picked.is_empty()).then(|| picked.to_owned()));
    });
}

fn conditions(s: &State, p: &Palette, rule: &MergeRule) -> El {
    let checks =
        switch(p, rule.needs_checks).key("merge-checks").label("It has checks").on_press(merging::toggle_checks);
    let proof =
        switch(p, rule.needs_proof).key("merge-proof").label("It is proved to work").on_press(merging::toggle_proof);
    let lines = field_box(p, 38.0).w(104.0).items_center().child(
        text_input(&s.merging.lines, sans(14.0, 21.0, 400.0))
            .key("merge-lines")
            .label("Most changed lines")
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.merging.lines)
            .on_submit(|s: &mut State, _| merging::save_typed(s))
            .grow(1.0),
    );
    let paths = field_box(p, 132.0).child(
        text_input(&s.merging.paths, mono(13.0, 19.5, 400.0))
            .key("merge-paths")
            .label("Files that always ask, one pattern on each line")
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.merging.paths)
            .grow(1.0),
    );
    let save = merging::typed(s)
        .then(|| row().child(waits(s, button(p, "Save", true, 32.0)).key("merge-save").on_press(merging::save_typed)));
    col()
        .w_full()
        .gap(10.0)
        .child(flat::note(
            p,
            "A change merges by itself when its thread reports that it is done, its checks passed and its review has no open high finding. It asks you when one of these does not hold:",
        ))
        .child(flat::line(p, None, "It has checks", "Off: a change in a repository with no checks merges too.", [checks]))
        .child(flat::line(
            p,
            None,
            "It is proved to work",
            "On: the verifier ran the finished change, and every scenario passed. Turn it on in Review agents.",
            [proof],
        ))
        .child(flat::line(p, None, "Its size is under the limit", "Added and removed lines together. Empty: any size.", [lines]))
        .child(label("It changes none of these files", sans(14.0, 21.0, 500.0), p.ink.c()))
        .child(paths)
        .child(flat::note(p, "One pattern on each line."))
        .children(save)
}

fn grant_part(s: &State, p: &Palette, grant: Option<&MergeGrant>) -> El {
    let line = match grant {
        Some(grant) => row()
            .w_full()
            .gap(12.0)
            .items_center()
            .child(icon(&icons::CLOCK, 15.0, p.ink2.c()))
            .child(label(grant_text(grant), sans(14.0, 21.0, 400.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0))
            .child(waits(s, button(p, "End now", false, 36.0)).key("grant-end").on_press(merging::end_grant)),
        None => {
            let hours = segmented(
                p,
                &[(1, "1 hour"), (3, "3 hours"), (8, "8 hours"), (24, "24 hours")],
                s.merging.hours,
                |s, hours| {
                    s.merging.hours = hours;
                },
            );
            let all = row()
                .gap(8.0)
                .items_center()
                .child(switch(p, s.merging.all_paths))
                .child(label("Also the files that always ask", sans(13.0, 19.5, 400.0), p.ink.c()))
                .key("grant-all")
                .on_press(|s: &mut State| s.merging.all_paths = !s.merging.all_paths);
            row()
                .w_full()
                .gap(12.0)
                .items_center()
                .child(hours)
                .child(all)
                .child(el().grow(1.0))
                .child(waits(s, button(p, "Allow", false, 36.0)).key("grant-allow").on_press(merging::grant))
        }
    };
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Merge without asking for a while",
            "For when you are away. Finished changes merge when their checks pass, whatever the rule above says. It ends by itself.",
        ))
        .child(line)
}

/// The merge rule and the grant.
pub fn settings(s: &State, p: &Palette) -> Vec<El> {
    let (Some(merges), Some(rule)) = (&s.data.merges, merging::rule(s)) else { return Vec::new() };
    let own = merging::is_own(s);
    let several = s.data.project.as_ref().is_some_and(|project| project.repositories.len() > 1);
    let mut part = col().w_full().gap(12.0).child(setting_head(
        p,
        "Merge finished changes",
        "Only a person can change this. A change that you say yes to merges when its checks pass. The others go one at a time, each brought up to date and checked again first.",
    ));
    if several {
        let shown = s.merging.scope.as_deref().unwrap_or("All repositories");
        part = part.child(select_box(p, shown).key("merge-scope").on_press(scope_menu));
    }
    if s.merging.scope.is_some() {
        let own_switch = switch(p, own)
            .key("merge-own")
            .label("Its own rule")
            .on_press(move |s: &mut State| merging::set_own(s, !own));
        part = part.child(flat::line(
            p,
            None,
            "Its own rule",
            "Off: it follows the rule for all repositories.",
            [own_switch],
        ));
    }
    if own {
        let modes = [(MergeRuleMode::Ask, "Ask me each time"), (MergeRuleMode::Auto, "By itself")];
        part = part.child(row().child(segmented(p, &modes, rule.mode, merging::set_mode)));
        if rule.mode == MergeRuleMode::Auto {
            part = part.child(conditions(s, p, rule));
        }
    }
    part = part.children(s.merging.notice.as_ref().map(|text| flat::bad(p, text)));
    vec![part, grant_part(s, p, merges.grant.as_ref())]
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

/// `.pr-card-actions`: Merge and "Review changes" on the card of a change.
pub fn card_actions(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let (note, act) = merge_parts(s, p, thread, "merge-change".to_owned()).unzip();
    let openers = super::review::openers(s, p, thread);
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
