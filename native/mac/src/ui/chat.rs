//! The project chat (`ThreadPage.ts` for the orchestrator, `Chat.ts`): replies with the
//! threads they started hanging under them, the composer, and the Threads rail.

use rune::{El, PopupItem, PopupMenu, ScrollSpec, Tx, col, el, row, text_input};

use super::composer::composer;
use super::look::{glyph, project_icon};
use super::notice::Notice;
use super::parts::{
    activity_line, copy_button, elevate, icon, icon_button, label, link, shared_files, state_glyph, tool_button,
    underlined, user_message, waiting_messages, working_dots,
};
use super::prose::{live_prose, message_prose};
use super::reactions;
use super::tasks::over_composer;
use super::thread::dock;
use crate::app::{Filter, Route, State, ago, entry_at, send_text};
use crate::beside::open_thread;
use crate::changes::{self, Tone};
use crate::generated::contract::{
    AgentEditRef, ArtifactTabChange, Attachment, Entry, EntryMessageDirection, Fault, ProjectButton, Reaction,
    ThreadChange, ThreadKind, ThreadState, ThreadSummary, WorkerReport,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{is_chat, is_pinned, pin};
use crate::page;
use crate::reveal::{shown, steady_id, writing};
use crate::sizes::{self, Part};
use crate::theme::sans;
use crate::web::steps_live;

/// A thread row under a message.
struct Link {
    thread_id: String,
    title: String,
}

/// The project chat as people read it (`chatItemsOf`).
enum Item {
    User(At, String, Vec<Attachment>),
    Agent(At, String, Vec<Attachment>, Vec<Link>),
    FromThread {
        at: At,
        thread_id: String,
        title: String,
        text: String,
        report: Option<WorkerReport>,
        /// What the thread showed in the turn it reports.
        attachments: Vec<Attachment>,
    },
    Threads(Vec<Link>),
    /// The entry it starts at, its text, what else it has, and how many times in a row it came.
    Notice(String, String, Option<AgentEditRef>, Option<Fault>, usize),
    /// A page got a tab in the side panel or lost it: the entry, the artifact and the change.
    Tab(String, String, ArtifactTabChange),
}

/// The entry an item shows, and its time.
struct At {
    id: String,
    ms: f64,
}

fn items_of(entries: &[Entry]) -> Vec<Item> {
    let mut items: Vec<Item> = Vec::new();
    let hang = |items: &mut Vec<Item>, link: Link| match items.last_mut() {
        Some(Item::Agent(_, _, _, links) | Item::Threads(links)) => {
            if !links.iter().any(|known| known.thread_id == link.thread_id) {
                links.push(link);
            }
        }
        _ => items.push(Item::Threads(vec![link])),
    };
    // What a thread says has its title over it, so its row just before goes.
    let drop_row = |items: &mut Vec<Item>, thread_id: &str| {
        if let Some(Item::Threads(links)) = items.last_mut() {
            links.retain(|link| link.thread_id != thread_id);
            if links.is_empty() {
                items.pop();
            }
        }
    };
    for entry in entries {
        let at = At { id: steady_id(entry).to_owned(), ms: entry_at(entry) };
        match entry {
            Entry::User { text, attachments, .. } => {
                items.push(Item::User(at, text.clone(), attachments.clone().unwrap_or_default()))
            }
            Entry::Assistant { text, attachments, .. } => {
                let held = match items.last() {
                    Some(Item::Threads(_)) => match items.pop() {
                        Some(Item::Threads(links)) => links,
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                items.push(Item::Agent(at, text.clone(), attachments.clone().unwrap_or_default(), held));
            }
            Entry::Routed { thread_id, title, .. } => {
                hang(&mut items, Link { thread_id: thread_id.clone(), title: title.clone() })
            }
            Entry::Report { thread_id, report, attachments, .. } => {
                drop_row(&mut items, thread_id);
                items.push(Item::FromThread {
                    at,
                    thread_id: thread_id.clone(),
                    title: String::new(),
                    text: report.failure_cause.clone().unwrap_or_else(|| report.summary.clone()),
                    report: Some(report.clone()),
                    attachments: attachments.clone().unwrap_or_default(),
                });
            }
            Entry::Message { direction, thread_id, title, text, .. } => match direction {
                EntryMessageDirection::In => {
                    drop_row(&mut items, thread_id);
                    items.push(Item::FromThread {
                        at,
                        thread_id: thread_id.clone(),
                        title: title.clone(),
                        text: text.clone(),
                        report: None,
                        attachments: Vec::new(),
                    });
                }
                EntryMessageDirection::Out => {
                    hang(&mut items, Link { thread_id: thread_id.clone(), title: title.clone() })
                }
            },
            Entry::Notice { text, edit, fault, .. } => {
                if let Some(Item::Notice(_, said, was, wrong, times)) = items.last_mut() {
                    let mut last = Notice { text: said, edit: was.as_ref(), fault: wrong.as_ref(), times: *times };
                    if last.repeats(text, edit.as_ref(), fault.as_ref()) {
                        *times = last.times;
                        continue;
                    }
                }
                items.push(Item::Notice(at.id, text.clone(), edit.clone(), fault.clone(), 1));
            }
            Entry::Artifact { id, artifact_id, tab: Some(change), .. } => {
                items.push(Item::Tab(id.clone(), artifact_id.clone(), change.clone()));
            }
            _ => {}
        }
    }
    items
}

pub fn view(s: &State, p: &Palette, split: bool, window: f32, title_at: f32) -> El {
    if crate::app::conversation_on_show(s).is_some() {
        return super::thread::conversation(s, p, split, title_at);
    }
    let name = project_name(s);
    let room = window >= crate::beside::ROOM;
    let shown = !split && !s.panel_hidden;
    let chat = col()
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(header(s, p, split, title_at))
        .child(row().w_full().grow(1.0).min_h(0.0).child(main(s, p, name, split, room)));
    let space = window - sizes::sidebar(s);
    let width = sizes::panel(s, window, space);
    let full = shown && s.panel_full;
    let panel = shown.then(|| {
        let body = if let Some(id) = page::on_show(s) {
            super::page::panel(s, p, width, id)
        } else if s.issues.open {
            super::issues::panel(s, p, width, room)
        } else if s.context.open {
            super::context::panel(s, p, width)
        } else {
            threads_panel(s, p, width, room)
        };
        col()
            .w(width)
            .h_full()
            .child(panel_head(s, p, width, title_at))
            .child(row().w_full().grow(1.0).min_h(0.0).child(body))
    });
    let handle = (shown && !full)
        .then(|| sizes::handle(p, Part::Panel, width, space).pin(None, Some(0.0), Some(width - 4.0), Some(0.0)));
    row().w_full().h_full().children((!full).then_some(chat)).children(panel).children(handle)
}

fn project_name(s: &State) -> &str {
    s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or("Project")
}

/// `.thread-head`: the chat's own bar, with the project's name, its menu and its settings. While
/// the side panel is closed, also the button that opens it.
fn header(s: &State, p: &Palette, split: bool, title_at: f32) -> El {
    let settings = Route::ProjectSettings(s.route.project_id().unwrap_or_default().to_owned());
    row()
        .w_full()
        .h(56.0)
        .pl(title_at)
        .pr(16.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .children(
            s.data.project.as_ref().filter(|project| !is_chat(project)).map(|project| project_icon(p, project, 17.0)),
        )
        .child(label(project_name(s), sans(14.0, 21.0, 600.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(icon_button(p, &icons::MORE).help("More project actions").key("project-menu").on_press(project_menu))
        .child(el().grow(1.0))
        .child(link(icon_button(p, &icons::GEAR).help("Project settings"), settings).key("project-settings"))
        .children((!split && s.panel_hidden).then(|| panel_toggle(s, p)))
}

/// `.panel-head`: the side panel's own bar. The line at its left goes on down the panel.
fn panel_head(s: &State, p: &Palette, width: f32, title_at: f32) -> El {
    // A page with no tab is a part of the Context tab.
    let page = page::on_show(s).filter(|id| page::tab_of(s, id).is_some());
    let issues = s.issues.open && page.is_none();
    let context = s.context.open && !issues && page.is_none();
    let pages = page::tabs(s);
    // Pages make the row long: on a narrow panel only the tab on show keeps its name.
    let short = !pages.is_empty() && width < 580.0;
    let waiting = s.data.threads.iter().filter(|thread| is_waiting(thread)).count();
    let tab = |glyph, text: &str, on: bool, count: Option<usize>| {
        let mut t = row()
            .h(32.0)
            .px(10.0)
            .gap(7.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .child(icon(glyph, 15.0, if on { p.ink.c() } else { p.ink3.c() }))
            .children(
                (on || !short).then(|| {
                    label(text, sans(tokens::TYPE_CONTROL, 19.5, 500.0), if on { p.ink.c() } else { p.ink3.c() })
                }),
            )
            .children(count.map(|count| {
                row().h(17.0).min_w(17.0).px(5.0).center().radius(tokens::RADIUS_PILL).fill(p.signal.c()).child(label(
                    count.to_string(),
                    sans(tokens::TYPE_MICRO, 17.0, 600.0),
                    p.sheet.c(),
                ))
            }));
        if on {
            t = t.fill(p.bubble.c());
        }
        if short { t.help(text) } else { t }
    };
    row()
        .w(width)
        .h(56.0)
        // In full screen the button that shows the sidebar can stand before the tabs.
        .pl(if s.panel_full && s.sidebar_hidden { title_at } else { 12.0 })
        .pr(10.0)
        .gap(2.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 1.0], p.line.c())
        .border_layout()
        .child(
            tab(&icons::THREADS, "Threads", !context && !issues && page.is_none(), (waiting > 0).then_some(waiting))
                .key("tab-threads")
                .on_press(crate::context::show_threads),
        )
        .child(tab(&icons::REPORT, "Issues", issues, None).key("tab-issues").on_press(crate::issues::show))
        .child(tab(&icons::BOOK, "Context", context, None).key("tab-context").on_press(crate::context::show))
        .children(pages.iter().map(|known| {
            let id = known.artifact_id.clone();
            tab(glyph(known.icon), &known.name, page == Some(id.as_str()), None)
                .key(format!("tab-page-{id}"))
                .on_press(move |s: &mut State| page::show(s, id.clone()))
        }))
        .child(el().grow(1.0))
        .child(
            icon_button(p, if s.panel_full { &icons::SHRINK } else { &icons::EXPAND })
                .help(if s.panel_full { "Show the chat again" } else { "Full screen" })
                .key("panel-full")
                .on_press(|s: &mut State| s.panel_full = !s.panel_full),
        )
        .child(panel_toggle(s, p))
}

/// `.panel-toggle`: opens and closes the side panel. A dot says that a thread needs the owner.
fn panel_toggle(s: &State, p: &Palette) -> El {
    let hidden = s.panel_hidden;
    let dot = hidden && s.data.threads.iter().any(is_waiting);
    icon_button(p, &icons::PANEL_RIGHT)
        .children(dot.then(|| {
            el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c()).pin(None, Some(7.0), Some(6.0), None)
        }))
        .help(if hidden { "Open the side panel" } else { "Close the side panel" })
        .key("panel-toggle")
        .on_press(|s: &mut State| {
            s.panel_hidden = !s.panel_hidden;
            s.panel_full = false;
        })
}

/// What is not needed often enough for its own button (`projectMenu`).
fn project_menu(s: &mut State, tx: &mut Tx) {
    let Some(project) = &s.data.project else { return };
    let id = project.id.clone();
    // The sidebar's list has the newest pin.
    let pinned = is_pinned(s.data.projects.iter().find(|known| known.id == id).unwrap_or(project));
    let menu = PopupMenu::new()
        .item(PopupItem::new("pin", if pinned { "Unpin" } else { "Pin" }))
        .item(PopupItem::new("share", "Share or export"));
    tx.popup_menu(menu, "project-menu", move |s: &mut State, picked, _| match picked {
        Some("pin") => pin(s, id, !pinned),
        Some("share") => crate::app::open_share(s),
        _ => {}
    });
}

fn main(s: &State, p: &Palette, name: &str, split: bool, room: bool) -> El {
    let right = s.right;
    let by_id = |id: &str| s.data.threads.iter().find(|thread| thread.id == id);
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let opens = |row: El, thread_id: &str| {
        let (project_id, thread_id) = (project_id.clone(), thread_id.to_owned());
        row.on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
    };
    let row_of = |link_to: &Link| opens(thread_row(p, link_to, by_id(&link_to.thread_id)), &link_to.thread_id);
    let entries = shown(&s.answer, &s.data.entries);
    let live = writing(&s.answer, &s.data.entries);
    let reacted = reactions::by_id(&entries);
    let reactions_of = |id: &str| reacted.get(id).copied().unwrap_or_default();
    let last = entries.iter().rposition(|entry| matches!(entry, Entry::Assistant { .. }));
    // The answer that is being written is the last one there is.
    let live = live.is_some_and(|id| last.is_some_and(|index| steady_id(&entries[index]) == id));
    let items = items_of(&entries);
    let newest = items.iter().rposition(|item| matches!(item, Item::Agent(..)));
    let activity = match entries.last() {
        _ if s.data.making.is_some() => crate::web::MAKING,
        _ if live => "Writing",
        Some(Entry::ToolCall { name, .. }) => steps_live(Some(name)),
        _ => steps_live(None),
    };
    // Nothing came yet from a chat that is still opening: only then is it empty.
    let waits = s.data.thread.as_ref().is_some_and(|thread| thread.waiting.as_ref().is_some_and(|all| !all.is_empty()));
    let empty = entries.is_empty() && s.opening.is_done() && !waits;
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let count = items.len();
    let transcript = items.into_iter().enumerate().map(|(index, item)| match item {
        Item::User(at, text, attachments) => {
            message(s, p, &at, reactions_of(&at.id), &text, true, user_message(s, p, &text, &attachments))
        }
        Item::Agent(at, text, attachments, links) => {
            let mut body = col().w_full().child(if live && newest == Some(index) {
                live_prose(&text, p)
            } else {
                message_prose(s, &text, p)
            });
            body = body.children(shared_files(s, p, &attachments));
            if !links.is_empty() {
                body = body.child(col().mt(10.0).children(links.iter().map(row_of)));
            }
            message(s, p, &at, reactions_of(&at.id), &text, false, body)
        }
        Item::FromThread { at, thread_id, title, text, report, attachments } => {
            let title = by_id(&thread_id).map(|thread| thread.title.clone()).unwrap_or(if title.is_empty() {
                "A thread".into()
            } else {
                title
            });
            let mut body = col()
                .w_full()
                .child(opens(from_thread_head(p, &title), &thread_id))
                .child(el().h(4.0))
                .child(message_prose(s, &text, p))
                .children(shared_files(s, p, &attachments));
            if let Some(report) = report {
                body = body.child(report_meta(p, &report));
            }
            message(s, p, &at, reactions_of(&at.id), &text, false, body)
        }
        Item::Threads(links) => col().children(links.iter().map(row_of)),
        Item::Tab(id, artifact_id, change) => super::page::tab_card(s, p, &id, &artifact_id, &change, true),
        Item::Notice(id, text, edit, fault, times) => {
            let notice = Notice { text: &text, edit: edit.as_ref(), fault: fault.as_ref(), times };
            super::notice::view(s, p, &id, notice, index + 1 == count && !working)
        }
    });

    let project = s.data.project.as_ref().filter(|_| empty && !working);
    let start = project.map(|project| super::projects::start(s, p, project));

    let buttons = project_buttons(s, p);

    // The transcript runs under the dock, pinned to its newest message.
    let scroll = col()
        .key(s.at("thread-scroll"))
        .w_full()
        .h_full()
        .pt(31.0)
        .px(if split { 24.0 } else { 40.0 })
        .pb(if buttons.is_some() { 216.0 } else { 170.0 })
        .scroll(ScrollSpec { stick_bottom: true })
        .on_far_from_bottom(120.0, move |s: &mut State, far| s.side(right).set_far_up(far))
        .child(
            col()
                .w_full()
                .gap(30.0)
                .children(start)
                .children(transcript)
                .children(working.then(|| activity_line(s, p, activity)))
                .children(waiting_messages(s, p).into_iter().map(|(key, message)| message.key(key))),
        );
    let content = col().w_full().children(over_composer(s, p, room)).children(buttons).child(composer(
        s,
        p,
        &format!("Message {name}"),
    ));
    col().grow(1.0).min_w(0.0).h_full().child(scroll).child(dock(p, split, content))
}

/// `.composer-buttons`: the project's own buttons. A press sends the button's message.
fn project_buttons(s: &State, p: &Palette) -> Option<El> {
    let buttons = s.data.project.as_ref()?.buttons.as_ref()?.as_ref().filter(|buttons| !buttons.is_empty())?;
    let one = |button: &ProjectButton| {
        let message = button.message.clone();
        row()
            .h(30.0)
            .px(12.0)
            .center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.raised.c())
            .border(1.0, p.line.c())
            .hover_fill(p.sunken.c())
            .child(label(&button.label, sans(13.0, 16.0, 500.0), p.ink2.c()))
            .help(button.message.clone())
            .key(s.at(&format!("project-button-{}", button.label)))
            .on_press(move |s: &mut State| send_text(s, message.clone(), Vec::new()))
    };
    Some(row().w_full().mb(8.0).gap(6.0).flex_wrap().children(buttons.iter().map(one)))
}

/// A message with its toolbar over it while it is hovered (`msgActions`): the time, React,
/// Reply, Copy, and for an own message Edit and send again.
fn message(s: &State, p: &Palette, at: &At, reactions: &[Reaction], text: &str, own: bool, body: El) -> El {
    let when = ago(at.ms, s.now);
    let chips = reactions::chips(s, p, &at.id, reactions).map(|chips| if own { chips.self_end() } else { chips });
    let when = if when == "now" { when } else { format!("{when} ago") };
    let quote: String = text.lines().map(|line| format!("> {line}\n")).collect();
    let reply = move |s: &mut State, tx: &mut Tx| write(s, tx, format!("{quote}\n"));
    let again = own.then(|| {
        let text = text.to_owned();
        tool_button(p, &icons::PEN, "Edit and send again")
            .key(format!("again-{}", at.id))
            .on_press(move |s: &mut State, tx: &mut Tx| write(s, tx, text.clone()))
    });
    let bar = elevate(
        row().padding(3.0).gap(1.0).items_center().radius(tokens::RADIUS_CONTROL).fill(p.raised.c()),
        p.control,
    )
    .child(label(when, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).pl(6.0).pr(8.0))
    .child(reactions::button(s, p, &at.id, reactions))
    .child(tool_button(p, &icons::REPLY, "Reply").key(format!("reply-{}", at.id)).on_press(reply))
    .child(copy_button(s, p, &at.id, text))
    .children(again)
    .group_opacity(0.0, 1.0)
    .pin(None, Some(-33.0), Some(0.0), None);
    col().key(format!("msg-{}", at.id)).w_full().hover_group().child(body).children(chips).child(bar)
}

/// Puts text in the message box before what is typed there.
fn write(s: &mut State, tx: &mut Tx, text: String) {
    let typed = s.draft.text.trim();
    s.set_draft(if typed.is_empty() { text } else { format!("{text}\n{typed}") });
    tx.focus(s.at("composer"), false);
}

/// `.thread-curve`: a 14 × 12 quarter round joining a row to the message above.
fn curve(p: &Palette, up: bool) -> El {
    let color = p.ink3.c().alpha(if up { 1.0 } else { 0.45 });
    let base = el().size(14.0, 12.0);
    if up {
        base.mt(10.0).border_sides([1.0, 0.0, 0.0, 1.0], color).corners([10.0, 0.0, 0.0, 0.0])
    } else {
        base.mb(10.0).border_sides([0.0, 0.0, 1.0, 1.0], color).corners([0.0, 0.0, 0.0, 10.0])
    }
}

/// `.thread-row`: curve, bubble mark, title, and the thread's state (`threadStatus`).
fn thread_row(p: &Palette, link: &Link, thread: Option<&ThreadSummary>) -> El {
    let title = thread.map(|thread| thread.title.as_str()).unwrap_or(&link.title);
    let mut r = row()
        .h(32.0)
        .pl(2.0)
        .items_center()
        .child(curve(p, false))
        .child(el().w(11.0))
        .child(icon(&icons::THREAD, 15.0, p.ink3.c()))
        .child(el().w(7.0))
        .child(label(title, sans(tokens::TYPE_PROSE, 23.25, 400.0), p.ink3.c()));
    let mark = thread.and_then(|thread| match thread.state {
        ThreadState::Working | ThreadState::Landing => Some(working_dots(p.ink3.c())),
        ThreadState::Resolved | ThreadState::ReadyForReview => Some(icon(&icons::READY, 14.0, p.ink3.c())),
        ThreadState::WaitingOnYou => Some(el().size(6.0, 6.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())),
        ThreadState::Idle => None,
    });
    if let Some(mark) = mark {
        r = r.child(el().w(7.0)).child(mark);
    }
    r
}

/// `.from-thread-head`: the small header over a thread's reply.
fn from_thread_head(p: &Palette, title: &str) -> El {
    row()
        .h(26.0)
        .pl(2.0)
        .items_center()
        .child(curve(p, true))
        .child(el().w(11.0))
        .child(icon(&icons::THREAD, 14.0, p.ink3.c()))
        .child(el().w(7.0))
        .child(label(title, sans(14.0, 21.0, 400.0), p.ink3.c()))
}

/// `.from-thread-meta`: the pull request link and the test count under a report.
fn report_meta(p: &Palette, report: &WorkerReport) -> El {
    let style = sans(tokens::TYPE_META, 18.75, 400.0);
    let mut meta = row().mt(8.0).gap(14.0);
    if let Some(url) = &report.pr_url {
        let number = url.rsplit('/').next().unwrap_or("");
        meta = meta.child(underlined(format!("PR #{number}"), style, p.ink2.c()));
    }
    if report.tests_passed.is_some() || report.tests_failed.is_some() {
        let failed = report.tests_failed.map(|n| n.0).unwrap_or(0.0);
        let tests = if failed > 0.0 {
            format!("{failed} failed")
        } else {
            format!("{} passed", report.tests_passed.map(|n| n.0).unwrap_or(0.0))
        };
        meta = meta.child(label(format!("Tests {tests}"), style, p.ink3.c()));
    }
    meta
}

fn is_waiting(thread: &ThreadSummary) -> bool {
    thread.kind == ThreadKind::Worker && thread.state == ThreadState::WaitingOnYou
}

/// The threads the panel lists (`listed`): what needs the owner, then changes that are ready to
/// merge, then starred threads, then the newest. A search looks through all of them.
fn listed(s: &State) -> Vec<&ThreadSummary> {
    let words = s.thread_query.text.trim().to_lowercase();
    let fits = |thread: &ThreadSummary| match s.thread_filter {
        _ if !words.is_empty() => thread.title.to_lowercase().contains(&words),
        Filter::Open => thread.state != ThreadState::Resolved,
        Filter::Waiting => thread.state == ThreadState::WaitingOnYou,
        Filter::Resolved => thread.state == ThreadState::Resolved,
    };
    let rank = |thread: &ThreadSummary| match thread.state {
        ThreadState::WaitingOnYou => 0,
        ThreadState::ReadyForReview if changes::has_open(thread) => 1,
        _ if thread.starred == Some(true) => 2,
        _ => 3,
    };
    let mut threads: Vec<_> =
        s.data.threads.iter().filter(|thread| thread.kind == ThreadKind::Worker && fits(thread)).collect();
    threads.sort_by(|a, b| rank(a).cmp(&rank(b)).then(b.updated_at.0.total_cmp(&a.updated_at.0)));
    threads
}

const FILTERS: [(Filter, &str, &str); 3] = [
    (Filter::Open, "open", "Open"),
    (Filter::Waiting, "waiting", "Needs you"),
    (Filter::Resolved, "resolved", "Resolved"),
];

fn filter_menu(s: &mut State, tx: &mut Tx) {
    let now = s.thread_filter;
    let items = FILTERS.map(|(filter, id, title)| PopupItem::new(id, title).checked(filter == now));
    tx.popup_menu(PopupMenu::new().items(items), "thread-filter", |s: &mut State, picked, _| {
        if let Some((filter, ..)) = FILTERS.iter().find(|(_, id, _)| picked == Some(*id)) {
            s.thread_filter = *filter;
        }
    });
}

/// `.rail-threads`: a search box, a filter and a plain list of threads.
fn threads_panel(s: &State, p: &Palette, width: f32, room: bool) -> El {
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
    let head = row().w_full().pt(10.0).pl(12.0).pr(10.0).pb(6.0).gap(4.0).items_center().child(field).child(filter);

    let threads = listed(s);
    let body = if threads.is_empty() {
        let any = s.data.threads.iter().any(|thread| thread.kind == ThreadKind::Worker);
        let text = match s.thread_filter {
            _ if !any && !s.data.loaded => "Loading",
            _ if !any => "No threads yet. Ask for some work and it shows up here.",
            _ if !s.thread_query.text.trim().is_empty() => "No thread has that in its title.",
            Filter::Open => "No open threads.",
            Filter::Waiting => "Nothing needs you.",
            Filter::Resolved => "No resolved threads.",
        };
        let text =
            label(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wrap().align(rune::Align::Center).max_w(220.0);
        col().w_full().grow(1.0).center().child(text)
    } else {
        col()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .pt(2.0)
            .px(8.0)
            .pb(12.0)
            .key("threads-scroll")
            .scroll(ScrollSpec { stick_bottom: false })
            .children(threads.into_iter().map(|thread| panel_row(s, p, thread, room)))
    };
    col()
        .w(width)
        .h_full()
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(head)
        .children(super::merging::panel(s, p, room))
        .child(body)
}

/// `.rail-thread-change`: the open pull request or change request of a thread (`railChange`).
fn change_line(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let changes = changes::of(thread);
    let open: Vec<_> = changes.iter().filter(|change| changes::is_open(change)).collect();
    let status = changes::status(thread, &s.data.change_checks, &s.data.change_reviews, s.now);
    let status = status.map(|(word, tone)| {
        let color = match tone {
            Tone::Danger => p.danger.c(),
            Tone::Signal => p.signal.c(),
            Tone::Quiet => p.ink3.c(),
        };
        (word, color)
    });
    let sum = |of: fn(&ThreadChange) -> f64| open.iter().map(|change| of(change)).sum::<f64>();
    let what = match open.as_slice() {
        [ThreadChange { url: Some(url), .. }] => {
            row().child(label(format!("Pull request #{}", changes::number(url)), small, p.ink3.c()))
        }
        several => {
            let name =
                if several.len() == 1 { "Change request ".into() } else { format!("{} changes ", several.len()) };
            row()
                .child(label(name, small, p.ink3.c()))
                .child(label(format!("+{}", sum(|change| change.insertions.0)), small, p.signal.c()))
                .child(label(format!(" −{}", sum(|change| change.deletions.0)), small, p.danger.c()))
        }
    };
    what.children(
        status.map(|(word, color)| row().child(label(" · ", small, p.ink3.c())).child(label(word, small, color))),
    )
}

/// `.rail-thread`: a thread's state, title, open change and age.
fn panel_row(s: &State, p: &Palette, thread: &ThreadSummary, room: bool) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let sign_in = thread.state == ThreadState::WaitingOnYou && thread.reauth_url.is_some();
    let open = Route::Thread(thread.project_id.clone(), thread.id.clone());
    let meta = if sign_in {
        label("Sign in", small, p.signal.c())
    } else if crate::drafts::waits(s, &open) {
        label("Draft", small, p.ink3.c())
    } else {
        label(ago(thread.updated_at.0, s.now), small, p.ink3.c())
    };
    let title = label(&thread.title, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c());
    let (project_id, thread_id) = (thread.project_id.clone(), thread.id.clone());
    row()
        .key(format!("panel-{}", thread.id))
        .w_full()
        .min_h(36.0)
        .py(6.0)
        .px(10.0)
        .gap(9.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().w(15.0).center().child(state_glyph(thread.state, sign_in, p, p.ink2.c())))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(1.0).child(title.truncate()).children(
            match &thread.waiting_reason {
                // What the thread wants from the person says more than its change.
                Some(reason) if thread.state == ThreadState::WaitingOnYou => {
                    Some(label(reason, small, p.ink3.c()).truncate())
                }
                _ => changes::has_open(thread).then(|| change_line(s, p, thread)),
            },
        ))
        .children((thread.starred == Some(true)).then(|| icon(&icons::STAR, 13.0, p.ink3.c())))
        .child(meta)
        .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
}
