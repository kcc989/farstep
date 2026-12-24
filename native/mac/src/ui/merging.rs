//! Merging (`Merging.ts`): the rule and the grant in Project settings, and the queue in the Threads
//! panel.

use rune::{El, PopupMenu, Tx, col, el, row, text_input};

use super::controls::switch;
use super::flat;
use super::general::{field_box, select_box};
use super::parts::{button, icon, label, segmented, setting_head};
use crate::app::{State, ago};
use crate::beside::open_thread;
use crate::generated::contract::{
    AnswerBrokenMergePayloadAnswer, MergeAllowed, MergeGrant, MergeRecord, MergeRecordAfter, MergeRule, MergeRuleMode,
    QueuedMergeState, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::theme::{mono, sans};

/// "9:44 PM", with the day when it is not today (`clockOf`).
fn clock_of(at: f64) -> String {
    let zone = jiff::tz::TimeZone::system();
    let Ok(stamp) = jiff::Timestamp::from_millisecond(at as i64) else { return String::new() };
    let time = stamp.to_zoned_datetime(zone.clone());
    let today = jiff::Timestamp::now().to_zoned_datetime(zone).date() == time.date();
    time.strftime(if today { "%-I:%M %p" } else { "%a %-I:%M %p" }).to_string()
}

fn grant_text(grant: &MergeGrant) -> String {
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

fn waits(s: &State, element: El) -> El {
    if s.merging.busy { element.opacity(0.45) } else { element }
}

/* ---------- Project settings ---------- */

fn scope_menu(s: &mut State, tx: &mut Tx) {
    let slugs: Vec<String> =
        s.data.project.iter().flat_map(|project| project.repositories.iter().map(|repo| repo.slug.clone())).collect();
    let names = slugs.iter().map(|slug| (slug.clone(), slug.clone()));
    let items = std::iter::once((String::new(), "All repositories".to_owned())).chain(names);
    let selected = s.merging.scope.clone().unwrap_or_default();
    tx.popup_menu(PopupMenu::picker(items, &selected), "merge-scope", |s: &mut State, picked, _| {
        if let Some(slug) = picked {
            merging::pick_scope(s, (!slug.is_empty()).then(|| slug.to_string()));
        }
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
        "Only a person can change this. Changes merge one at a time, each brought up to date and checked again first.",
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

/// "Merge when ready" at the foot of the review pane, for a change that can go in the queue.
pub fn queue_button(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let merges = s.data.merges.as_ref()?;
    let is_ready = thread.state == ThreadState::ReadyForReview && crate::changes::has_open(thread);
    if !is_ready || merges.queue.iter().any(|entry| entry.thread_id == thread.id) {
        return None;
    }
    let id = thread.id.clone();
    let right = s.right;
    Some(waits(s, button(p, "Merge when ready", true, 36.0)).key(s.at("review-merge")).on_press(
        move |s: &mut State| {
            // The chat and the change's card say how the merge goes, so the pane gives the room back.
            crate::beside::on_side(s, right, crate::review::close);
            merging::queue(s, id.clone(), true);
        },
    ))
}

/// "Merge when ready" on the change of a thread at rest, or the way out of the queue.
pub fn when_ready(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let waiting = s.data.merges.as_ref()?.queue.iter().find(|entry| entry.thread_id == thread.id);
    let ready = thread.state == ThreadState::ReadyForReview && crate::changes::has_open(thread);
    if waiting.is_none() && !ready {
        return None;
    }
    let (id, on) = (thread.id.clone(), waiting.is_none());
    let text = if on { "Merge when ready" } else { "Take out of the queue" };
    let act = waits(s, button(p, text, on, 36.0))
        .key("merge-when-ready")
        .on_press(move |s: &mut State| merging::queue(s, id.clone(), on));
    Some(
        col()
            .w_full()
            .gap(6.0)
            .children(waiting.map(|entry| flat::note(p, entry.note.clone())))
            .child(row().child(act))
            .children(s.merging.notice.as_ref().map(|text| flat::bad(p, text))),
    )
}

/* ---------- The Threads panel ---------- */

/// What allowed a merge (`allowedLabel`).
fn allowed(by: &MergeAllowed) -> String {
    match by {
        MergeAllowed::Person { by: None } => "Merged by hand".into(),
        MergeAllowed::Person { by: Some(by) } => format!("Merged by {}", by.name),
        MergeAllowed::Approval { .. } => "Approved in the chat".into(),
        MergeAllowed::Rule => "Allowed by the merge rule".into(),
        MergeAllowed::Grant { by: None, .. } => "Allowed by a time grant".into(),
        MergeAllowed::Grant { by: Some(by), .. } => format!("Allowed by the time grant of {}", by.name),
    }
}

/// `.merge-item`: a glyph, the thread's name over a note, and what can be done.
fn item(s: &State, p: &Palette, key: String, room: bool, glyph: El, thread: (&str, &str), note: &str) -> (El, El) {
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let (thread_id, title) = (thread.0.to_owned(), thread.1);
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(1.0)
        .child(
            row()
                .w_full()
                .child(label(title, sans(13.0, 19.5, 400.0), p.ink.c()).truncate())
                .key(format!("{key}-open"))
                .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone())),
        )
        .child(label(note, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap());
    (row().key(key).w_full().gap(9.0).items_start().child(el().size(15.0, 20.0).center().child(glyph)), text)
}

fn part(p: &Palette, title: &str, rows: Vec<El>) -> Option<El> {
    let head = label(title, sans(tokens::TYPE_META, tokens::TYPE_META * 1.5, 500.0), p.ink3.c());
    (!rows.is_empty()).then(|| col().w_full().gap(8.0).child(head).children(rows))
}

fn broken_row(s: &State, p: &Palette, record: &MergeRecord, room: bool) -> El {
    let note = format!("{} failed after this merged. The queue waits.", record.repository);
    let glyph = icon(&icons::FAILED, 15.0, p.danger.c());
    let key = format!("broken-{}", record.id);
    let (line, text) = item(s, p, key.clone(), room, glyph, (&record.thread_id, &record.title), &note);
    let act = |text: &str, name: &str, answer: AnswerBrokenMergePayloadAnswer| {
        let id = record.id.clone();
        waits(s, button(p, text, false, 32.0))
            .key(format!("{key}-{name}"))
            .on_press(move |s: &mut State| merging::answer(s, id.clone(), answer))
    };
    let first = match &record.revert_thread_id {
        None => act("Revert", "revert", AnswerBrokenMergePayloadAnswer::Revert),
        Some(thread_id) => {
            let (project_id, thread_id) = (s.route.project_id().unwrap_or_default().to_owned(), thread_id.clone());
            button(p, "See the revert", false, 32.0)
                .key(format!("{key}-see"))
                .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
        }
    };
    let go_on = act("Go on without a revert", "dismiss", AnswerBrokenMergePayloadAnswer::Dismiss);
    line.child(text.child(row().pt(6.0).gap(8.0).child(first).child(go_on)))
}

/// At the top of the Threads panel: a grant, what broke, what asks, the queue and the last merges.
pub fn panel(s: &State, p: &Palette, room: bool) -> Option<El> {
    let merges = s.data.merges.as_ref()?;
    if merges.grant.is_none() && merges.held.is_empty() && merges.queue.is_empty() && merges.records.is_empty() {
        return None;
    }
    let grant = merges.grant.as_ref().map(|grant| {
        row()
            .w_full()
            .py(8.0)
            .px(10.0)
            .gap(10.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
            .child(icon(&icons::CLOCK, 15.0, p.ink2.c()))
            .child(label(grant_text(grant), sans(13.0, 19.5, 400.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0))
            .child(waits(s, button(p, "End now", false, 32.0)).key("panel-grant-end").on_press(merging::end_grant))
    });
    let queued = |text: &str, key: &str, thread_id: &str, on: bool| {
        let id = thread_id.to_owned();
        waits(s, button(p, text, false, 32.0))
            .key(format!("{key}-act"))
            .on_press(move |s: &mut State| merging::queue(s, id.clone(), on))
    };
    let broken = merges.records.iter().filter(|record| merging::is_broken(record));
    let broken: Vec<El> = broken.map(|record| broken_row(s, p, record, room)).collect();
    let held = merges.held.iter().map(|held| {
        let title =
            s.data.threads.iter().find(|thread| thread.id == held.thread_id).map_or(&held.repository, |t| &t.title);
        let key = format!("held-{}-{}", held.thread_id, held.repository);
        let dot = el().size(8.0, 8.0).radius(tokens::RADIUS_PILL).fill(p.signal.c());
        let (line, text) = item(s, p, key.clone(), room, dot, (&held.thread_id, title), &held.reason);
        line.child(text).child(queued("Merge", &key, &held.thread_id, true))
    });
    let waiting = merges.queue.iter().map(|entry| {
        let glyph = if entry.state == QueuedMergeState::Merging { &icons::MERGE } else { &icons::CLOCK };
        let key = format!("queued-{}", entry.id);
        let glyph = icon(glyph, 15.0, p.ink2.c());
        let (line, text) = item(s, p, key.clone(), room, glyph, (&entry.thread_id, &entry.title), &entry.note);
        line.child(text).child(queued("Take out", &key, &entry.thread_id, false))
    });
    let count = merges.records.len();
    let more = (count > 0).then(|| {
        let glyph = if s.merging.records { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
        row()
            .gap(6.0)
            .items_center()
            .child(label(format!("{count} merged lately"), sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c()))
            .child(icon(glyph, 12.0, p.ink3.c()))
            .key("merge-records")
            .on_press(|s: &mut State| s.merging.records = !s.merging.records)
    });
    let records = s.merging.records.then(|| {
        col().w_full().gap(8.0).children(merges.records.iter().map(|record| {
            let after = match record.after {
                MergeRecordAfter::Pending => ", checks run",
                MergeRecordAfter::Passed => ", checks passed",
                MergeRecordAfter::Failed => ", checks failed",
                MergeRecordAfter::Unknown => "",
            };
            let note = format!("{}{after}", allowed(&record.allowed));
            let glyph = icon(&icons::CHECK_W2, 15.0, p.ink2.c());
            let key = format!("merged-{}", record.id);
            let (line, text) = item(s, p, key, room, glyph, (&record.thread_id, &record.title), &note);
            line.child(text).child(label(ago(record.at.0, s.now), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        }))
    });
    Some(
        col()
            .w_full()
            .pt(4.0)
            .px(18.0)
            .pb(12.0)
            .gap(12.0)
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .border_layout()
            .children(grant)
            .children(s.merging.notice.as_ref().map(|text| flat::bad(p, text)))
            .children(part(p, "Broke the default branch", broken))
            .children(part(p, "Needs your yes to merge", held.collect()))
            .children(part(p, "Merge queue", waiting.collect()))
            .children(more)
            .children(records),
    )
}
