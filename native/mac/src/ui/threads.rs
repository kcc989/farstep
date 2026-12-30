//! The Threads panel (`ThreadsPanel.ts`): the threads of a project by their state, first
//! those that wait on the person. Each thread is there once, also one with several pull requests, and
//! its icon is the one of its group. The merge queue has no list of its own: what it does with a change
//! stands on the row of the thread that made it, and the merges are in the thread.

use rune::{El, LineCap, ScrollSpec, Shape, Tx, canvas, col, el, row, text_input};

use super::flat;
use super::merging::waits;
use super::parts::{TEXT_BOX, button, dot, icon, label, left_text, state_glyph, unread_dot};
use crate::app::{Filter, Route, State, ago};
use crate::beside;
use crate::changes;
use crate::generated::contract::{
    AnswerBrokenMergePayloadAnswer, ArtifactSummary, ChangeRequestState, InboxChange, InboxChangeTone, MergeRecord,
    QueuedMerge, ThreadChange, ThreadKind, ThreadNow, ThreadNowKind, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::merging;
use crate::select::Options;
use crate::theme::sans;
use crate::thread_menu::{self, is_aside, is_due, reminder_text};
use crate::web::one_line;

#[derive(Clone, Copy, PartialEq)]
enum Group {
    Waiting,
    Working,
    Idle,
    Resolved,
}

/// Each group, the key of its fold, and its name.
const GROUPS: [(Group, &str, &str); 4] = [
    (Group::Waiting, "threads-waiting", "Waiting on you"),
    (Group::Working, "threads-working", "Working"),
    (Group::Idle, "threads-idle", "Idle"),
    (Group::Resolved, "threads-resolved", "Resolved"),
];

impl Group {
    /// The state that gives the group its icon (`groupState`).
    fn state(self) -> ThreadState {
        match self {
            Group::Waiting => ThreadState::WaitingOnYou,
            Group::Working => ThreadState::Working,
            Group::Idle => ThreadState::Idle,
            Group::Resolved => ThreadState::Resolved,
        }
    }
}

fn queued<'a>(s: &'a State, thread: &ThreadSummary) -> Option<&'a QueuedMerge> {
    s.data.merges.as_ref()?.queue.iter().find(|entry| entry.thread_id == thread.id)
}

fn open_of(s: &State, thread: &ThreadSummary) -> Option<InboxChange> {
    Some(thread)
        .filter(|thread| changes::has_open(thread))
        .and_then(|thread| changes::open_change(thread, &s.data.change_checks, &s.data.change_reviews, s.now))
}

fn group_of(s: &State, thread: &ThreadSummary) -> Group {
    if thread.state == ThreadState::Resolved {
        return Group::Resolved;
    }
    // Set aside by the person: it asks for nothing until its reminder is due.
    if !is_aside(thread) {
        if thread.state == ThreadState::WaitingOnYou || is_due(thread) {
            return Group::Waiting;
        }
        if changes::is_for_review(thread, s.data.merges.as_ref()) {
            let checked = changes::is_still_checked(thread, open_of(s, thread).as_ref(), s.now);
            return if checked { Group::Working } else { Group::Waiting };
        }
    }
    match thread.state {
        ThreadState::Working | ThreadState::Landing => Group::Working,
        _ if queued(s, thread).is_some() => Group::Working,
        _ => Group::Idle,
    }
}

/// The person has something to do or to read there (`isTheirs`).
fn is_theirs(thread: &ThreadSummary, group: Group) -> bool {
    group == Group::Waiting || changes::is_unread(thread)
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

/// The threads of a project in their order, each with its group. The panel and the count on its tab
/// need the same, so a redraw finds it once.
pub struct Listed<'a> {
    threads: Vec<(&'a ThreadSummary, Group)>,
    broken: Vec<&'a MergeRecord>,
}

impl<'a> Listed<'a> {
    pub fn of(s: &'a State) -> Self {
        let threads = workers(s).into_iter().map(|thread| (thread, group_of(s, thread))).collect();
        Self { threads, broken: broken(s) }
    }

    /// How many things in this project need the person or are there to read. A thread that is both
    /// counts once (`forPerson`).
    pub fn for_person(&self) -> usize {
        self.threads.iter().filter(|(thread, group)| is_theirs(thread, *group)).count() + self.broken.len()
    }
}

const FILTERS: [(Filter, &str, &str); 3] = [
    (Filter::Open, "open", "All"),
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
        .role(TEXT_BOX)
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

fn tone_ink(p: &Palette, tone: Option<InboxChangeTone>) -> rune::Color {
    match tone {
        Some(InboxChangeTone::Danger) => p.danger.c(),
        Some(InboxChangeTone::Signal) => p.signal.c(),
        None => p.ink3.c(),
    }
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
    let status = (!change.status.is_empty()).then(|| small(&change.status, tone_ink(p, change.tone)));
    row().pt(2.0).gap(9.0).flex_wrap().items_center().child(what).children(size).children(status)
}

/// More changes than this of one kind are a count (`NAMED`).
const NAMED: usize = 2;

/// The open or the merged changes of a thread (`pullLinks`).
fn pull_links(p: &Palette, key: &str, all: &[&ThreadChange], merged: bool) -> Vec<El> {
    let (glyph, tint, ink, word) = if merged {
        (&icons::MERGE_W2, p.ink3.c(), p.ink3.c(), "merged")
    } else {
        (&icons::PULL_REQUEST_W2, p.primary.c(), p.ink2.c(), "open")
    };
    let link = |text: &str| row().gap(5.0).items_center().child(icon(glyph, 14.0, tint)).child(small(text, ink));
    if all.len() > NAMED {
        return vec![link(&format!("{} {word}", all.len()))];
    }
    let named = |change: &&ThreadChange| {
        let title = format!("{} · {}", change.repository, if merged { "Merged" } else { "Open" });
        let Some(address) = change.url.clone() else {
            let number = change.number.map(|number| format!("#{}", number.0));
            return link(number.as_deref().unwrap_or("Change request")).help(title);
        };
        link(&format!("#{}", changes::number(&address))).help(title).key(format!("{key}-pull-{address}")).on_press(
            move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&address);
            },
        )
    };
    all.iter().map(named).collect()
}

/// `.rail-thread`: a glyph, the thread's name and age, and under them what it says and one button. All
/// of it opens the thread. The age is always last on its line, so the ages of all rows line up.
struct Line<'a> {
    key: String,
    glyph: El,
    thread_id: &'a str,
    title: &'a str,
    unread: bool,
    meta: Vec<El>,
    says: Option<String>,
    /// How long the step that it says has taken. A long step is cut, and its time never.
    time: Option<String>,
    /// The changes of the thread, on a branch that comes down from its glyph.
    branch: Option<El>,
    foot: Option<El>,
    act: Option<El>,
}

/// The line from the glyph of a row down to the middle of its branch (`.rail-thread::before`).
fn elbow(p: &Palette, says: bool, act: bool) -> El {
    // The parts of a row above its branch, as `line` lays them out.
    let height = match (says, act) {
        (true, _) => 33.5,
        (false, false) => 13.0,
        // The button is higher than the branch alone, which stands at its foot.
        (false, true) => 15.0,
    };
    let path = format!("M0.5 0V{}a6 6 0 0 0 6 6H14", height - 6.0);
    canvas(Shape::new().stroke_svg(&path, 1.0, LineCap::Butt, p.track.c())).size(14.0, height + 1.0).absolute(7.0, 24.0)
}

fn line(s: &State, p: &Palette, of: Line) -> El {
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let thread_id = of.thread_id.to_owned();
    let weight = if of.unread { 600.0 } else { 400.0 };
    let title = label(of.title, sans(tokens::TYPE_UI, 21.0, weight), p.ink.c()).grow(1.0).min_w(0.0).truncate();
    let mark = of.unread.then(|| unread_dot(p));
    let elbow = of.branch.is_some().then(|| elbow(p, of.says.is_some(), of.act.is_some()));
    let lines = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(1.0)
        .children(of.says.map(|says| {
            let words = small(&one_line(&says), p.ink3.c()).truncate();
            match &of.time {
                None => words.help(says),
                Some(time) => row()
                    .w_full()
                    .gap(4.0)
                    .child(words.shrink().min_w(0.0))
                    .child(small(&format!("· {time}"), p.ink3.c()))
                    .help(format!("{says} · {time}")),
            }
        }))
        .children(of.branch.map(|branch| branch.w_full().min_h(26.0).pt(4.0)))
        .children(of.foot);
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(1.0)
        .child(row().w_full().gap(8.0).items_center().child(title).children(mark).children(of.meta))
        .child(row().w_full().gap(9.0).items_end().child(lines).children(of.act));
    row()
        .key(of.key)
        .w_full()
        .min_h(37.0)
        .py(8.0)
        .px(10.0)
        .gap(12.0)
        .items_start()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().size(16.0, 21.0).child(el().size(16.0, 21.0).center().child(of.glyph)).children(elbow))
        .child(text)
        .on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()))
}

/// The step that a list shows: the agent's, else what goes on in the background (`stepOf`).
fn step_of(thread: &ThreadSummary) -> Option<ThreadNow> {
    if thread.now.is_some() {
        return thread.now.clone();
    }
    let task = thread.background.as_ref()?.first()?;
    (thread.doing.is_none() && thread.state == ThreadState::Working).then(|| ThreadNow {
        kind: ThreadNowKind::Command,
        title: task.title.clone(),
        started_at: task.started_at,
        usual_ms: None,
    })
}

/// "4 min · about 3 min left" (`stepTime`).
fn step_time(step: &ThreadNow, now: f64) -> String {
    // As soon as the lists are read again.
    crate::ages::until(now);
    let minutes = ((now - step.started_at.0) / 60_000.0).floor() as i64;
    let so = match minutes {
        ..1 => None,
        1..60 => Some(format!("{minutes} min")),
        _ => Some(format!("{} h {} min", minutes / 60, minutes % 60)),
    };
    so.into_iter().chain(left_text(step, now)).collect::<Vec<_>>().join(" · ")
}

/// What the thread needs from the person, does now, or said last (`lineOf`).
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
        .or_else(|| step_of(thread).map(|step| step.title))
        .or_else(|| thread.doing.clone())
        .or_else(|| {
            // The last report is old news while the agent works again.
            if thread.state == ThreadState::Working {
                return None;
            }
            thread.report.as_ref().map(|report| crate::replies::snippet(&report.summary))
        })
}

/// The newest page that the thread made (`.rail-thread-page`).
fn page_chip(p: &Palette, page: &ArtifactSummary) -> El {
    let id = page.id.clone();
    row()
        .shrink()
        .min_w(0.0)
        .gap(5.0)
        .items_center()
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
        .gap(12.0)
        .items_center()
        .child(el().size(16.0, 21.0).center().child(glyph))
        .child(field)
}

fn thread_row(s: &State, p: &Palette, thread: &ThreadSummary, group: Group) -> El {
    let sign_in = group == Group::Waiting && thread.reauth_url.is_some();
    let entry = queued(s, thread);
    let glyph = state_glyph(group.state(), sign_in, p, p.ink2.c());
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
    let change = open_of(s, thread);
    // The person said yes already: "Ready to merge" would ask for it once more.
    let status = change
        .as_ref()
        .filter(|change| !change.status.is_empty() && !(entry.is_some() && change.ready))
        .map(|change| small(&change.status, tone_ink(p, change.tone)));
    let now = changes::of(thread);
    let all = || changes::earlier_of(thread).iter().chain(now.iter());
    let open: Vec<_> =
        all().filter(|change| changes::is_open(change) && thread.state != ThreadState::Resolved).collect();
    let merged: Vec<_> = all().filter(|change| change.state == ChangeRequestState::Merged).collect();
    // The list of pages has the newest first.
    let page = s.context.pages.iter().find(|page| page.thread_id == thread.id);
    let hidden = thread.attachments_hidden == Some(true);
    let any = !open.is_empty() || !merged.is_empty() || page.is_some();
    let branch = (!hidden && any).then(|| {
        let links = pull_links(p, &key, &open, false).into_iter().chain(pull_links(p, &key, &merged, true));
        let parts = links.chain(status).chain(page.map(|page| page_chip(p, page)));
        // The space stands in each part, because a gap would also be between the lines.
        let part = |part: El| row().h(22.0).max_w_full().pr(12.0).items_center().child(part);
        row().flex_wrap().children(parts.map(part))
    });
    let press = |text: &str, on: bool| {
        let id = thread.id.clone();
        waits(s, button(p, text, false, 28.0))
            .key(format!("{key}-act"))
            .on_press(move |s: &mut State| merging::queue(s, id.clone(), on))
    };
    let act = match &change {
        _ if entry.is_some() => Some(press("Take out", false)),
        Some(change) if change.ready && group == Group::Waiting => Some(press("Merge", true)),
        _ if is_due(thread) => {
            let id = thread.id.clone();
            let done = button(p, "Done", false, 28.0).key(format!("{key}-done"));
            Some(done.on_press(move |s: &mut State| thread_menu::remind(s, id.clone(), None)))
        }
        _ => None,
    };
    let line_says = says(s, thread);
    let time = step_of(thread)
        .filter(|step| line_says.as_ref() == Some(&step.title))
        .map(|step| step_time(&step, s.now))
        .filter(|time| !time.is_empty());
    let meta = pin.into_iter().chain([when]).collect();
    let row = line(
        s,
        p,
        Line {
            key,
            glyph,
            thread_id: &thread.id,
            title: &thread.title,
            unread: changes::is_unread(thread),
            meta,
            says: line_says,
            time,
            branch,
            foot: None,
            act,
        },
    );
    // The row stays lit while its menu is open.
    let lit = s.thread_menu.as_ref().is_some_and(|menu| menu.thread_id == thread.id);
    let row = if lit { row.fill(p.sunken.c()) } else { row };
    let id = thread.id.clone();
    row.on_secondary_press(move |s: &mut State, at, _: &mut Tx| thread_menu::open(s, id.clone(), (at.x, at.y)))
}

fn broken_row(s: &State, p: &Palette, record: &MergeRecord) -> El {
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
        Line {
            key: key.clone(),
            glyph: icon(&icons::FAILED_W2, 15.0, p.danger.c()),
            thread_id: &record.thread_id,
            title: &record.title,
            unread: false,
            meta: vec![small(&ago(record.at.0, s.now), p.ink3.c())],
            says: Some(format!("{} failed after this merged. The queue waits.", record.repository)),
            time: None,
            branch: None,
            foot: Some(answers),
            act: None,
        },
    )
}

/// `.rail-group-fold`: a label that opens and closes what is under it. `mark`: what is under a closed
/// group that the person has to do or to read.
fn fold(p: &Palette, text: String, open: bool, key: &'static str, mark: Option<El>) -> El {
    let glyph = if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
    row()
        .w_full()
        .gap(5.0)
        .items_center()
        .child(label(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()))
        .child(icon(glyph, 13.0, p.ink3.c()))
        .child(row().grow(1.0))
        .children(mark.filter(|_| !open))
        .key(key)
        .on_press(move |s: &mut State| {
            s.thread_folds.insert(key, !open);
        })
}

fn section(head: El, rows: Vec<El>, first: bool) -> El {
    let above = if first { 12.0 } else { 20.0 };
    col().w_full().pt(above).child(row().w_full().px(10.0).pb(6.0).child(head)).children(rows)
}

/// The groups that have something in them.
fn groups(s: &State, p: &Palette, listed: &Listed) -> Vec<El> {
    let theirs = s.thread_filter == Filter::Waiting;
    let of = |group: Group| -> Vec<&ThreadSummary> {
        let threads = listed.threads.iter().filter(|(_, of)| *of == group);
        threads.filter(|(thread, _)| !theirs || is_theirs(thread, group)).map(|(thread, _)| *thread).collect()
    };
    let mut parts = Vec::new();
    for (group, key, title) in GROUPS {
        let threads = of(group);
        let extra: &[&MergeRecord] = if group == Group::Waiting { &listed.broken } else { &[] };
        let total = threads.len() + extra.len();
        if total == 0 {
            continue;
        }
        let shows = s.thread_folds.get(key).copied().unwrap_or(
            // What is over is closed at first, but not when the person looks for what is theirs.
            theirs || group != Group::Resolved,
        );
        let mark = match group {
            Group::Waiting => Some(dot(p.signal.c())),
            _ => threads.iter().any(|thread| changes::is_unread(thread)).then(|| unread_dot(p)),
        };
        let mut rows = Vec::new();
        if shows {
            rows.extend(extra.iter().map(|record| broken_row(s, p, record)));
            rows.extend(threads.into_iter().map(|thread| thread_row(s, p, thread, group)));
        }
        parts.push(section(fold(p, format!("{title} · {total}"), shows, key, mark), rows, parts.is_empty()));
    }
    parts
}

pub fn panel(s: &State, p: &Palette, width: f32, listed: &Listed) -> El {
    let words = s.thread_query.text.trim().to_lowercase();
    let list = |fits: &dyn Fn(&ThreadSummary) -> bool| -> Vec<El> {
        let threads = listed.threads.iter().filter(|(thread, _)| fits(thread));
        threads.map(|(thread, group)| thread_row(s, p, thread, *group)).collect()
    };
    let any = !listed.threads.is_empty();
    let (rows, none) = match s.thread_filter {
        _ if !words.is_empty() => {
            (list(&|thread| thread.title.to_lowercase().contains(&words)), "No thread has that in its title.")
        }
        Filter::Resolved => (list(&|thread| thread.state == ThreadState::Resolved), "No resolved threads."),
        Filter::Waiting => (groups(s, p, listed), "Nothing needs you."),
        Filter::Open => {
            let none = match (any, s.data.loaded) {
                (true, _) => "No open threads.",
                (false, true) => "No threads yet. Ask for some work and it shows up here.",
                (false, false) => "Loading",
            };
            (groups(s, p, listed), none)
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
        .children(failed)
        .child(body)
}
