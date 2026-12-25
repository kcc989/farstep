//! The Threads panel (`ThreadsPanel.ts`): the threads of a project by whose turn it is, the
//! person's first. The merge queue has no list of its own: what it does with a change stands on the
//! row of the thread that made it.

use rune::{El, ScrollSpec, Tx, col, el, row, text_input};

use super::flat;
use super::merging::{allowed, grant_text, waits};
use super::parts::{button, icon, label, state_glyph};
use crate::app::{Filter, Route, State, ago};
use crate::beside::open_thread;
use crate::changes;
use crate::generated::contract::{
    AnswerBrokenMergePayloadAnswer, ArtifactSummary, InboxChange, InboxChangeTone, MergeRecord, MergeRecordAfter,
    QueuedMerge, QueuedMergeState, ThreadKind, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::select::Options;
use crate::theme::sans;
use crate::thread_menu::{self, is_aside, is_due, reminder_text};

#[derive(Clone, Copy, PartialEq)]
enum Group {
    Waiting,
    Review,
    Unread,
    Working,
    Idle,
    Aside,
}

const GROUPS: [(Group, &str); 6] = [
    (Group::Waiting, "Waiting on you"),
    (Group::Review, "Ready for review"),
    (Group::Unread, "Unread messages"),
    (Group::Working, "Working"),
    (Group::Idle, "Idle"),
    (Group::Aside, "Reminder set"),
];

fn queued<'a>(s: &'a State, thread: &ThreadSummary) -> Option<&'a QueuedMerge> {
    s.data.merges.as_ref()?.queue.iter().find(|entry| entry.thread_id == thread.id)
}

fn group_of(s: &State, thread: &ThreadSummary) -> Group {
    match thread.state {
        _ if is_aside(thread) => Group::Aside,
        ThreadState::WaitingOnYou => Group::Waiting,
        _ if changes::is_for_review(thread, s.data.merges.as_ref()) => Group::Review,
        _ if is_due(thread) => Group::Waiting,
        ThreadState::Working | ThreadState::Landing => Group::Working,
        _ if queued(s, thread).is_some() => Group::Working,
        _ if changes::is_unread(thread, s.data.merges.as_ref()) => Group::Unread,
        _ => Group::Idle,
    }
}

/// Merges that broke the default branch, and no thread reverts them yet.
fn broken(s: &State) -> Vec<&MergeRecord> {
    let records = s.data.merges.iter().flat_map(|merges| &merges.records);
    records.filter(|record| merging::is_broken(record) && record.revert_thread_id.is_none()).collect()
}

fn workers(s: &State) -> Vec<&ThreadSummary> {
    let mut threads: Vec<_> = s.data.threads.iter().filter(|thread| thread.kind == ThreadKind::Worker).collect();
    let starred = |thread: &ThreadSummary| thread.starred == Some(true);
    threads.sort_by(|a, b| starred(b).cmp(&starred(a)).then(b.updated_at.0.total_cmp(&a.updated_at.0)));
    threads
}

/// How many things in this project wait for the person: the rule of the inbox (`needYou`).
pub fn need_you(s: &State) -> usize {
    let theirs = |thread: &&&ThreadSummary| {
        thread.state != ThreadState::Resolved && matches!(group_of(s, thread), Group::Waiting | Group::Review)
    };
    workers(s).iter().filter(theirs).count() + broken(s).len()
}

/// How many answers in this project nobody has read (`unreadIn`). They ask for nothing.
pub fn unread_in(s: &State) -> usize {
    workers(s).iter().filter(|thread| changes::is_unread(thread, s.data.merges.as_ref())).count()
}

const FILTERS: [(Filter, &str, &str); 3] = [
    (Filter::Open, "open", "Open"),
    (Filter::Waiting, "waiting", "Needs you"),
    (Filter::Resolved, "resolved", "Resolved"),
];

fn filter_menu(s: &mut State, tx: &mut Tx) {
    let now = FILTERS.iter().find(|(filter, ..)| *filter == s.thread_filter).map_or("", |(_, id, _)| id);
    let options = Options::new(FILTERS.map(|(_, id, title)| (id, title)), now);
    crate::select::open(s, tx, "thread-filter", options, |s: &mut State, picked| {
        if let Some((filter, ..)) = FILTERS.iter().find(|(_, id, _)| picked == *id) {
            s.thread_filter = *filter;
        }
    });
}

/// `.rail-search`: a search box and a filter.
fn search(s: &State, p: &Palette) -> El {
    let input = text_input(&s.thread_query, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key("thread-search")
        .label("Search threads")
        .placeholder("Search threads", p.ink3.c())
        .color(p.ink.c())
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .on_edit(|s: &mut State| &mut s.thread_query);
    let field = row()
        .grow(1.0)
        .min_w(0.0)
        .h(34.0)
        .px(10.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .child(icon(&icons::SEARCH, 15.0, p.ink3.c()))
        .child(input);
    let ink = if s.thread_filter == Filter::Open { p.ink2.c() } else { p.signal.c() };
    let filter = el()
        .size(36.0, 36.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::FILTER, 16.0, ink))
        .key("thread-filter")
        .help("Filter")
        .on_press(filter_menu);
    row().w_full().pt(10.0).pl(12.0).pr(10.0).pb(6.0).gap(4.0).items_center().child(field).child(filter)
}

fn small(text: &str, color: rune::Color) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), color)
}

/// The open change of a thread: its pull request, its size and what stands in its way
/// (`changeLine`).
pub fn change_line(p: &Palette, key: &str, change: &InboxChange) -> El {
    let what = match &change.url {
        Some(url) => {
            let address = url.clone();
            row()
                .gap(5.0)
                .items_center()
                .child(icon(&icons::PULL_REQUEST_W2, 14.0, p.primary.c()))
                .child(small(&format!("#{}", changes::number(url)), p.ink2.c()))
                .key(format!("{key}-pull"))
                .on_press(move |_: &mut State, tx: &mut Tx| {
                    let _ = tx.open_url_redacted(&address);
                })
        }
        None if change.number.is_some() => row()
            .gap(5.0)
            .items_center()
            .child(icon(&icons::PULL_REQUEST_W2, 14.0, p.primary.c()))
            .children(change.number.map(|number| small(&format!("#{}", number.0), p.ink2.c()))),
        None if change.count.0 == 1.0 => small("Change request", p.ink2.c()),
        None => small(&format!("{} changes", change.count.0), p.ink2.c()),
    };
    // A pull request from before Farstep counted its lines has none.
    let size = (change.insertions.0 + change.deletions.0 > 0.0).then(|| {
        row()
            .gap(4.0)
            .child(small(&format!("+{}", change.insertions.0), p.diff_add_ink.c()))
            .child(small(&format!("−{}", change.deletions.0), p.danger.c()))
    });
    let color = match change.tone {
        Some(InboxChangeTone::Danger) => p.danger.c(),
        Some(InboxChangeTone::Signal) => p.signal.c(),
        None => p.ink3.c(),
    };
    let status = (!change.status.is_empty()).then(|| small(&change.status, color));
    row().pt(2.0).gap(9.0).flex_wrap().items_center().child(what).children(size).children(status)
}

/// `.rail-thread`: a glyph, the thread's name and age over what it says, and one button. All of it
/// opens the thread.
struct Line<'a> {
    key: String,
    glyph: El,
    thread_id: &'a str,
    title: &'a str,
    meta: Vec<El>,
    says: Option<String>,
    foot: Option<El>,
    act: Option<El>,
}

fn line(s: &State, p: &Palette, room: bool, of: Line) -> El {
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let thread_id = of.thread_id.to_owned();
    let title = label(of.title, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c()).grow(1.0).min_w(0.0).truncate();
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(1.0)
        .child(row().w_full().gap(8.0).items_center().child(title).children(of.meta))
        .children(of.says.map(|says| small(&says, p.ink3.c()).truncate().help(says)))
        .children(of.foot);
    row()
        .key(of.key)
        .w_full()
        .min_h(36.0)
        .py(7.0)
        .px(10.0)
        .gap(9.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(
            row()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(9.0)
                .items_start()
                .child(el().size(15.0, 21.0).center().child(of.glyph))
                .child(text),
        )
        .children(of.act)
        .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
}

/// What the thread needs from the person, does now, or said in an answer to read.
fn says(s: &State, thread: &ThreadSummary) -> Option<String> {
    if thread.state == ThreadState::WaitingOnYou {
        return thread.ask.as_ref().map(|ask| ask.text.clone()).or_else(|| thread.waiting_reason.clone());
    }
    if is_due(thread) {
        return Some("You asked to be reminded.".into());
    }
    let held = || s.data.merges.as_ref()?.held.iter().find(|held| held.thread_id == thread.id);
    queued(s, thread)
        .map(|entry| entry.note.clone())
        .or_else(|| held().map(|held| held.reason.clone()))
        .or_else(|| thread.doing.clone())
        .or_else(|| {
            let report = thread.report.as_ref().filter(|_| changes::is_unread(thread, s.data.merges.as_ref()))?;
            Some(report.summary.clone())
        })
}

/// The newest page that the thread made (`.rail-thread-page`).
fn page_chip(p: &Palette, page: &ArtifactSummary) -> El {
    let id = page.id.clone();
    row()
        .h(20.0)
        .max_w(160.0)
        .px(7.0)
        .gap(5.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.bubble.c())
        .child(icon(&icons::REPORT, 13.0, p.ink2.c()))
        .child(small(&page.title, p.ink2.c()).shrink().min_w(0.0).truncate())
        .help(page.title.clone())
        .key(format!("thread-page-{id}"))
        .on_press(move |s: &mut State| crate::page::show_listed(s, id.clone()))
}

/// The thread's row while the person types a new name for it.
fn name_row(p: &Palette, glyph: El, name: &rune::TextEdit) -> El {
    let field = text_input(name, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key("thread-name")
        .label("Thread name")
        .grow(1.0)
        .h(28.0)
        .py(3.5)
        .px(8.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.thread_name.get_or_insert_with(Default::default).1)
        .on_submit(|s: &mut State, _| thread_menu::rename(s));
    row()
        .w_full()
        .py(4.0)
        .px(10.0)
        .gap(9.0)
        .items_center()
        .child(el().size(15.0, 21.0).center().child(glyph))
        .child(field)
}

fn thread_row(s: &State, p: &Palette, thread: &ThreadSummary, room: bool) -> El {
    let sign_in = thread.state == ThreadState::WaitingOnYou && thread.reauth_url.is_some();
    let entry = queued(s, thread);
    let glyph = match entry {
        Some(entry) if entry.state == QueuedMergeState::Merging => icon(&icons::MERGE_W2, 15.0, p.ink2.c()),
        Some(_) => icon(&icons::CLOCK_W2, 15.0, p.ink2.c()),
        None => state_glyph(thread.state, sign_in, p, p.ink2.c()),
    };
    if let Some((_, name)) = s.thread_name.as_ref().filter(|(id, _)| *id == thread.id) {
        return name_row(p, glyph, name);
    }
    let here = Route::Thread(thread.project_id.clone(), thread.id.clone());
    let aside = thread.reminder.as_ref().filter(|reminder| !reminder.due);
    let when = if let Some(reminder) = aside {
        small(&reminder_text(reminder.at.0, s.now), p.ink3.c())
    } else if sign_in {
        small("Sign in", p.signal.c())
    } else if crate::drafts::waits(s, &here) {
        small("Draft", p.ink3.c())
    } else {
        small(&ago(thread.updated_at.0, s.now), p.ink3.c())
    };
    let pin = (thread.starred == Some(true)).then(|| icon(&icons::PIN, 13.0, p.ink3.c()));
    let key = format!("panel-{}", thread.id);
    let change = Some(thread)
        .filter(|thread| changes::has_open(thread))
        .and_then(|thread| changes::open_change(thread, &s.data.change_checks, &s.data.change_reviews, s.now))
        .map(|change| match entry {
            // The person said yes already: "Ready to merge" would ask for it once more.
            Some(_) if change.ready => InboxChange { status: String::new(), tone: None, ready: false, ..change },
            _ => change,
        });
    // The list of pages has the newest first.
    let page = s.context.pages.iter().find(|page| page.thread_id == thread.id);
    let hidden = thread.attachments_hidden == Some(true);
    let foot = (!hidden && (change.is_some() || page.is_some())).then(|| {
        row()
            .gap(9.0)
            .flex_wrap()
            .items_center()
            .children(change.as_ref().map(|change| change_line(p, &key, change)))
            .children(page.map(|page| page_chip(p, page)))
    });
    let press = |text: &str, on: bool| {
        let id = thread.id.clone();
        waits(s, button(p, text, false, 28.0))
            .key(format!("{key}-act"))
            .on_press(move |s: &mut State| merging::queue(s, id.clone(), on))
    };
    let act = match &change {
        _ if entry.is_some() => Some(press("Take out", false)),
        Some(change) if change.ready => Some(press("Merge", true)),
        _ if is_due(thread) => {
            let id = thread.id.clone();
            let done = button(p, "Done", false, 28.0).key(format!("{key}-done"));
            Some(done.on_press(move |s: &mut State| thread_menu::remind(s, id.clone(), None)))
        }
        _ => None,
    };
    let meta = pin.into_iter().chain([when]).collect();
    let row = line(
        s,
        p,
        room,
        Line { key, glyph, thread_id: &thread.id, title: &thread.title, meta, says: says(s, thread), foot, act },
    );
    // The row stays lit while its menu is open.
    let lit = s.thread_menu.as_ref().is_some_and(|menu| menu.thread_id == thread.id);
    let row = if lit { row.fill(p.sunken.c()) } else { row };
    let id = thread.id.clone();
    row.on_secondary_press(move |s: &mut State, at, _: &mut Tx| thread_menu::open(s, id.clone(), (at.x, at.y)))
}

fn broken_row(s: &State, p: &Palette, record: &MergeRecord, room: bool) -> El {
    let key = format!("broken-{}", record.id);
    let act = |text: &str, name: &str, answer: AnswerBrokenMergePayloadAnswer| {
        let id = record.id.clone();
        waits(s, button(p, text, false, 28.0))
            .key(format!("{key}-{name}"))
            .on_press(move |s: &mut State| merging::answer(s, id.clone(), answer))
    };
    let answers = row()
        .pt(6.0)
        .gap(6.0)
        .flex_wrap()
        .child(act("Revert", "revert", AnswerBrokenMergePayloadAnswer::Revert))
        .child(act("Go on without a revert", "dismiss", AnswerBrokenMergePayloadAnswer::Dismiss));
    line(
        s,
        p,
        room,
        Line {
            key: key.clone(),
            glyph: icon(&icons::FAILED_W2, 15.0, p.danger.c()),
            thread_id: &record.thread_id,
            title: &record.title,
            meta: vec![small(&ago(record.at.0, s.now), p.ink3.c())],
            says: Some(format!("{} failed after this merged. The queue waits.", record.repository)),
            foot: Some(answers),
            act: None,
        },
    )
}

fn record_row(s: &State, p: &Palette, record: &MergeRecord, room: bool) -> El {
    let after = match record.after {
        MergeRecordAfter::Pending => ", checks run",
        MergeRecordAfter::Passed => ", checks passed",
        MergeRecordAfter::Failed => ", checks failed",
        MergeRecordAfter::Unknown => "",
    };
    line(
        s,
        p,
        room,
        Line {
            key: format!("merged-{}", record.id),
            glyph: icon(&icons::CHECK_W2, 15.0, p.ink2.c()),
            thread_id: &record.thread_id,
            title: &record.title,
            meta: vec![small(&ago(record.at.0, s.now), p.ink3.c())],
            says: Some(format!("{}{after}", allowed(&record.allowed))),
            foot: None,
            act: None,
        },
    )
}

/// `.rail-group-label`
fn group_label(p: &Palette, text: String) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c())
}

/// A label that opens and closes what is under it.
fn fold(p: &Palette, text: String, open: bool, key: &'static str, press: impl Fn(&mut State) + 'static) -> El {
    let glyph = if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
    row()
        .gap(5.0)
        .items_center()
        .child(group_label(p, text))
        .child(icon(glyph, 13.0, p.ink3.c()))
        .key(key)
        .on_press(press)
}

fn section(head: El, rows: Vec<El>) -> El {
    col().w_full().pt(12.0).child(row().px(10.0).pb(4.0).child(head)).children(rows)
}

/// The groups that have something in them, and the last merges.
fn groups(s: &State, p: &Palette, room: bool) -> Vec<El> {
    let broken = broken(s);
    let waiting_only = s.thread_filter == Filter::Waiting;
    let open: Vec<_> = workers(s).into_iter().filter(|thread| thread.state != ThreadState::Resolved).collect();
    let of = |group: Group| -> Vec<&ThreadSummary> {
        open.iter().copied().filter(|thread| group_of(s, thread) == group).collect()
    };
    let mut parts = Vec::new();
    for (group, title) in GROUPS {
        if waiting_only && !matches!(group, Group::Waiting | Group::Review | Group::Unread) {
            continue;
        }
        let threads = of(group);
        let extra: &[&MergeRecord] = if group == Group::Waiting { &broken } else { &[] };
        let total = threads.len() + extra.len();
        if total == 0 {
            continue;
        }
        let text = format!("{title} · {total}");
        // Open when nothing else is there.
        let (shows, head) = match group {
            Group::Idle => {
                let shows = s.idle_open.unwrap_or(parts.is_empty());
                (shows, fold(p, text, shows, "threads-idle", move |s| s.idle_open = Some(!shows)))
            }
            Group::Aside => {
                let shows = s.aside_open.unwrap_or(parts.is_empty());
                (shows, fold(p, text, shows, "threads-aside", move |s| s.aside_open = Some(!shows)))
            }
            _ => (true, group_label(p, text)),
        };
        let mut rows: Vec<El> = extra.iter().map(|record| broken_row(s, p, record, room)).collect();
        if shows {
            rows.extend(threads.into_iter().map(|thread| thread_row(s, p, thread, room)));
        }
        parts.push(section(head, rows));
    }
    let records = s.data.merges.as_ref().map(|merges| merges.records.as_slice()).unwrap_or_default();
    if !records.is_empty() && !waiting_only {
        let shows = s.merging.records;
        let head = fold(p, format!("Merged lately · {}", records.len()), shows, "merge-records", |s| {
            s.merging.records = !s.merging.records;
        });
        let rows =
            if shows { records.iter().map(|record| record_row(s, p, record, room)).collect() } else { Vec::new() };
        parts.push(section(head, rows));
    }
    parts
}

/// `.merge-strip`: for how long changes merge without a question.
fn grant(s: &State, p: &Palette) -> Option<El> {
    let grant = s.data.merges.as_ref()?.grant.as_ref()?;
    let end = waits(s, button(p, "End now", false, 28.0)).key("panel-grant-end").on_press(merging::end_grant);
    let strip = row()
        .w_full()
        .py(8.0)
        .px(10.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .child(icon(&icons::CLOCK, 15.0, p.ink2.c()))
        .child(label(grant_text(grant), sans(13.0, 19.5, 400.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0))
        .child(end);
    Some(row().w_full().pt(4.0).px(12.0).child(strip))
}

pub fn panel(s: &State, p: &Palette, width: f32, room: bool) -> El {
    let words = s.thread_query.text.trim().to_lowercase();
    let list = |fits: &dyn Fn(&ThreadSummary) -> bool| -> Vec<El> {
        workers(s).into_iter().filter(|thread| fits(thread)).map(|thread| thread_row(s, p, thread, room)).collect()
    };
    let any = s.data.threads.iter().any(|thread| thread.kind == ThreadKind::Worker);
    let (rows, none) = match s.thread_filter {
        _ if !words.is_empty() => {
            (list(&|thread| thread.title.to_lowercase().contains(&words)), "No thread has that in its title.")
        }
        Filter::Resolved => (list(&|thread| thread.state == ThreadState::Resolved), "No resolved threads."),
        Filter::Waiting => (groups(s, p, room), "Nothing needs you."),
        Filter::Open => {
            let none = match (any, s.data.loaded) {
                (true, _) => "No open threads.",
                (false, true) => "No threads yet. Ask for some work and it shows up here.",
                (false, false) => "Loading",
            };
            (groups(s, p, room), none)
        }
    };
    let body = if rows.is_empty() {
        let text =
            label(none, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wrap().align(rune::Align::Center).max_w(220.0);
        col().w_full().grow(1.0).center().child(text)
    } else {
        col()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .pt(2.0)
            .px(8.0)
            .pb(16.0)
            .key("threads-scroll")
            .scroll(ScrollSpec { stick_bottom: false })
            .children(rows)
    };
    let failed = s.merging.notice.as_ref().map(|text| row().w_full().pt(6.0).px(18.0).child(flat::bad(p, text)));
    col()
        .w(width)
        .h_full()
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(search(s, p))
        .children(grant(s, p))
        .children(failed)
        .child(body)
}
