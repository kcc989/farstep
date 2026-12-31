//! The project chat (`ThreadPage.ts` for the orchestrator, `Chat.ts`): replies with the
//! threads they started hanging under them, the composer, and the Threads rail.

use std::hash::{Hash, Hasher};

use rune::{El, PopupItem, PopupMenu, ScrollSpec, Tx, col, el, row};

use super::ask::{self, Asks};
use super::composer::composer;
use super::kept::{self, Seen};
use super::look::{glyph, project_icon, project_link};
use super::notice::Notice;
use super::parts::{
    activity_line, bar_tab, copy_button, elevate, icon, icon_button, label, link, loading_line, older_line,
    sending_messages, shared_files, tool_button, underlined, user_message, waiting_messages, working_dots,
};
use super::prose::{live_prose, message_prose, written_words};
use super::reactions;
use super::tasks::over_composer;
use super::thread::dock;
use super::threads::Listed;
use crate::app::{Route, State, ago, entry_at, send_text};
use crate::beside;
use crate::generated::contract::{
    ArtifactFormat, ArtifactTabChange, Attachment, Entry, EntryMessageDirection, ProjectButton, ProjectRef, Reaction,
    ReplyTo, SentComments, ThreadState, ThreadStatusGroup, ThreadSummary, WorkerReport,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{is_chat, is_pinned, pin};
use crate::replies::{self, Answering};
use crate::reveal::{Shown, shown, steady_id, writing};
use crate::sizes::{self, Part};
use crate::theme::sans;
use crate::web::steps_live;
use crate::{find, page, place};

/// A thread row under a message.
struct Link<'a> {
    thread_id: &'a str,
    title: &'a str,
}

/// The project chat as people read it (`chatItemsOf`).
enum Item<'a> {
    /// The last part: the message that it answers.
    User(At<'a>, &'a str, &'a [Attachment], Option<&'a ReplyTo>, Option<&'a SentComments>),
    Agent(At<'a>, &'a str, &'a [Attachment], Vec<Link<'a>>),
    FromThread {
        at: At<'a>,
        thread_id: &'a str,
        title: &'a str,
        text: &'a str,
        /// The other project that wrote it, in place of a thread of this one.
        project: Option<&'a ProjectRef>,
        report: Option<&'a WorkerReport>,
        /// What the thread showed in the turn it reports.
        attachments: &'a [Attachment],
    },
    /// A message that the agent sent to another project: the entry, the project and the text.
    ToProject(&'a str, &'a ProjectRef, &'a str),
    Threads(Vec<Link<'a>>),
    /// The entry it starts at, and what it says.
    Notice(&'a str, Notice<'a>),
    /// A card that waits for the person, or did: its entry.
    Ask(&'a Entry),
    /// The person's answer to a card.
    Said(&'a str, &'a str),
    /// A page got a tab in the side panel or lost it: the entry, the artifact and the change.
    Tab(&'a str, &'a str, &'a ArtifactTabChange),
    /// The agent saved a page or a document.
    Artifact {
        id: &'a str,
        artifact_id: &'a str,
        title: &'a str,
        version: f64,
        is_document: bool,
    },
}

/// The entry an item shows, and its time.
#[derive(Clone, Copy)]
struct At<'a> {
    id: &'a str,
    ms: f64,
}

fn add_link<'a>(links: &mut Vec<Link<'a>>, link: Link<'a>) {
    if !links.iter().any(|known| known.thread_id == link.thread_id) {
        links.push(link);
    }
}

fn items_of<'a>(shown: Shown<'a>, asks: &Asks<'a>) -> Vec<Item<'a>> {
    let mut items: Vec<Item<'a>> = Vec::new();
    // Where the items of the present turn start. A thread hangs under a reply of its own turn only.
    let mut turn_from = 0;
    let hang = |items: &mut Vec<Item<'a>>, link: Link<'a>, turn_from: usize| {
        let own = items.len() > turn_from;
        match items.last_mut() {
            Some(Item::Threads(links)) => add_link(links, link),
            Some(Item::Agent(_, _, _, links)) if own => add_link(links, link),
            _ => items.push(Item::Threads(vec![link])),
        }
    };
    // What a thread says has its title over it, so its row just before goes.
    let drop_row = |items: &mut Vec<Item<'a>>, thread_id: &str| {
        if let Some(Item::Threads(links)) = items.last_mut() {
            links.retain(|link| link.thread_id != thread_id);
            if links.is_empty() {
                items.pop();
            }
        }
    };
    for entry in shown.entries {
        let at = At { id: steady_id(entry), ms: entry_at(entry) };
        match entry {
            entry if ask::asks(entry) => {
                if asks.answered(entry).is_none() {
                    items.push(Item::Ask(entry));
                }
            }
            Entry::ApprovalDone { .. } | Entry::McpInputDone { .. } => {
                items.extend(asks.answer(entry).map(|answer| match answer {
                    ask::Answer::Card(card) => Item::Ask(card),
                    ask::Answer::Words(of, text) => Item::Said(of, text),
                }))
            }
            Entry::User { text, attachments, reply_to, comments, .. } => {
                let files = attachments.as_deref().unwrap_or_default();
                items.push(Item::User(at, text, files, reply_to.as_ref(), comments.as_ref()))
            }
            Entry::Assistant { text, attachments, .. } => {
                let Some(text) = shown.text(entry, text) else { continue };
                // A turn can start a thread with no words: its row stays when the next turn speaks.
                let held = match items.last() {
                    Some(Item::Threads(_)) if items.len() > turn_from => match items.pop() {
                        Some(Item::Threads(links)) => links,
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                items.push(Item::Agent(at, text, attachments.as_deref().unwrap_or_default(), held));
            }
            Entry::Routed { thread_id, title, .. } => hang(&mut items, Link { thread_id, title }, turn_from),
            Entry::Report { thread_id, report, attachments, .. } => {
                drop_row(&mut items, thread_id);
                items.push(Item::FromThread {
                    at,
                    thread_id,
                    title: "",
                    text: report.failure_cause.as_ref().unwrap_or(&report.summary),
                    project: None,
                    report: Some(report),
                    attachments: attachments.as_deref().unwrap_or_default(),
                });
            }
            Entry::Message { direction, thread_id, title, text, project, .. } => match direction {
                EntryMessageDirection::In => {
                    drop_row(&mut items, thread_id);
                    items.push(Item::FromThread {
                        at,
                        thread_id,
                        title,
                        text,
                        project: project.as_ref(),
                        report: None,
                        attachments: &[],
                    });
                }
                EntryMessageDirection::Out => match project {
                    Some(project) => items.push(Item::ToProject(at.id, project, text)),
                    None => hang(&mut items, Link { thread_id, title }, turn_from),
                },
            },
            Entry::Notice { text, edit, fault, .. } => {
                let (edit, fault) = (edit.as_ref(), fault.as_ref());
                if let Some(Item::Notice(_, last)) = items.last_mut()
                    && last.repeats(text, edit, fault)
                {
                    continue;
                }
                items.push(Item::Notice(at.id, Notice { text, edit, fault, times: 1 }));
            }
            Entry::StateChanged { state: ThreadState::Working, .. } => turn_from = items.len(),
            Entry::Artifact { id, artifact_id, tab: Some(change), .. } => {
                items.push(Item::Tab(id, artifact_id, change));
            }
            Entry::Artifact { id, artifact_id, title, version, format, .. } => items.push(Item::Artifact {
                id,
                artifact_id,
                title,
                version: version.0,
                is_document: *format == Some(ArtifactFormat::Markdown),
            }),
            _ => {}
        }
    }
    items
}

impl Item<'_> {
    /// The entry it starts at, or nothing when it stands with the item before it.
    fn id(&self) -> &str {
        match self {
            Item::User(at, ..) | Item::Agent(at, ..) | Item::FromThread { at, .. } => at.id,
            Item::ToProject(id, ..) | Item::Notice(id, ..) | Item::Tab(id, ..) | Item::Artifact { id, .. } => id,
            Item::Ask(entry) => steady_id(entry),
            Item::Threads(_) | Item::Said(..) => "",
        }
    }
}

/// The cards that wait for the person, and all other items. A card over the part that is here, the
/// first `skip` entries, has no other row.
fn parted<'a>(all: Shown<'a>, skip: usize, asks: &Asks<'a>) -> (Vec<Item<'a>>, Vec<Item<'a>>) {
    let waits = |item: &Item| matches!(item, Item::Ask(entry) if asks.waits(entry));
    let over = items_of(all.part(0..skip), asks).into_iter().filter(waits);
    let (here, items): (Vec<_>, Vec<_>) =
        items_of(all.part(skip..all.entries.len()), asks).into_iter().partition(waits);
    (over.chain(here).collect(), items)
}

/// The rows of the project chat, by the entry that each starts at (`place.rs`).
pub fn row_ids(s: &State) -> Vec<String> {
    let all = Shown::all(&s.data.entries);
    let (waiting, mut items) = parted(all, s.data.part.skip, &Asks::of(all.entries));
    items.extend(waiting);
    items.iter().map(|item| item.id().to_owned()).collect()
}

/// `next`: the thread that stands beside the chat.
pub fn view(s: &State, p: &Palette, next: Option<&str>, window: f32, title_at: f32) -> El {
    let split = next.is_some();
    if crate::app::conversation_on_show(s).is_some() {
        return super::thread::conversation(s, p, split, window - sizes::sidebar(s), title_at);
    }
    let name = project_name(s);
    // The side chat takes the place of the side panel.
    let shown = !split && !s.panel_hidden && s.side_chat.is_none();
    let inspecting = crate::inspector::on_show(s);
    let space = window - sizes::sidebar(s);
    let width = sizes::panel(s, space);
    let room = if shown { space - width } else { space };
    let full = shown && s.panel_full;
    let panel = shown.then(|| {
        let listed = Listed::of(s);
        let body = find::beside(s, || {
            if let Some(id) = page::on_show(s) {
                super::page::panel(s, p, width, id, None)
            } else if let Some(screen) = crate::screen::on_show(s) {
                col()
                    .w(width)
                    .h_full()
                    .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
                    .border_layout()
                    .child(super::screen::view(p, screen, s.screen.as_deref()))
            } else if crate::workflows::on_show(s) {
                find::mark(s, p, "workflows", super::workflows::panel(s, p, width))
            } else if s.issues.open {
                find::mark(s, p, "issues", super::issues::panel(s, p, width))
            } else if s.context.open {
                find::mark(s, p, "context", super::context::panel(s, p, width))
            } else {
                find::mark(s, p, "threads", super::threads::panel(s, p, width, &listed))
            }
        });
        let panel = col()
            .w(width)
            .h_full()
            // In full screen the button that shows the sidebar can stand before the tabs.
            .child(panel_head(s, p, width, if full && s.sidebar_hidden { title_at } else { 12.0 }, None, &listed))
            .child(row().w_full().grow(1.0).min_h(0.0).child(body));
        if context_width(s, split, window).is_some() { super::context::takes_files(s, p, panel) } else { panel }
    });
    let side = find::beside(s, || super::thread::side_chat(s, p, super::review::width(space, false)));
    let chat = col()
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(header(s, p, split, title_at))
        .children(inspecting.then(|| super::thread::chat_tabs(s, p, room)).flatten())
        // One width of text beside the panel and beside a thread: it must not wrap again on the way back.
        .child(row().w_full().grow(1.0).min_h(0.0).child(if inspecting {
            find::mark(s, p, "inspector", super::inspector::view(s, p, room))
        } else {
            main(s, p, name, next, split || shown, room)
        }));
    let handle = (shown && !full)
        .then(|| sizes::handle(p, Part::Panel, width, space).pin(None, Some(0.0), Some(width - 4.0), Some(0.0)));
    row().w_full().h_full().children((!full).then_some(chat)).children(panel).children(side).children(handle)
}

/// How wide the side panel is, while it shows Context: that part of the page takes files for itself.
pub fn context_width(s: &State, split: bool, window: f32) -> Option<f32> {
    let shown = has_panel(s) && !split && !s.panel_hidden && s.side_chat.is_none();
    let covered = page::on_show(s).is_some()
        || crate::screen::on_show(s).is_some()
        || s.issues.open
        || crate::workflows::on_show(s);
    (shown && s.context.open && !covered).then(|| sizes::panel(s, window - sizes::sidebar(s)))
}

fn project_name(s: &State) -> &str {
    s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or_default()
}

/// `.thread-head`: the chat's own bar, with the project's name, its menu and its settings. While
/// the side panel is closed, also the button that opens it.
fn header(s: &State, p: &Palette, split: bool, title_at: f32) -> El {
    let settings = Route::ProjectSettings(s.route.project_id().unwrap_or_default().to_owned());
    row()
        .w_full()
        .h(tokens::BAR_HEIGHT)
        .pl(title_at)
        .pr(12.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.bar_line.c())
        .children(
            s.data.project.as_ref().filter(|project| !is_chat(project)).map(|project| project_icon(p, project, 17.0)),
        )
        .child(label(project_name(s), sans(14.0, 21.0, 500.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(icon_button(p, &icons::MORE).help("More project actions").key("project-menu").on_press(project_menu))
        .child(el().grow(1.0))
        .child(link(icon_button(p, &icons::GEAR).help("Project settings"), settings).key("project-settings"))
        .children((!split && s.panel_hidden).then(|| panel_toggle(s, p)))
}

/// If the side panel of the page `s` has a bar over the thread that takes the panel's place.
pub fn has_panel(s: &State) -> bool {
    matches!(s.route, Route::Project(_)) && crate::app::conversation_on_show(s).is_none() && !s.data.denied
}

/// `.panel-head`: the side panel's own bar. The line at its left goes on down the panel. `over`: a
/// thread has the panel's place under it, and a tab gives the place back; `Some(false)`: the window
/// has no room for the chat beside it. The tabs start `lead` from the left.
pub fn panel_head(s: &State, p: &Palette, width: f32, lead: f32, over: Option<bool>, listed: &Listed) -> El {
    let chat_fits = over != Some(false);
    let over = over.is_some();
    // The pointer is on the thread's side, but the bar belongs to the page. With one side this does nothing.
    let back = move |s: &mut State| {
        if over {
            crate::beside::close(s);
        }
    };
    // A page with no tab is a part of the Context tab.
    let page = page::on_show(s).filter(|id| page::tab_of(s, id).is_some());
    let screen = crate::screen::on_show(s).map(crate::screen::tab_id);
    let added = page.or(screen.as_deref());
    let flows = crate::workflows::on_show(s) && added.is_none();
    let has_flows = crate::workflows::has_tab(s);
    let issues = s.issues.open && added.is_none();
    let context = s.context.open && !issues && added.is_none();
    // The pages of agents, then the screens of extensions.
    let pages = page::tabs(s).iter().map(|page| (page.artifact_id.clone(), &page.name, page.icon));
    let screens = crate::screen::tabs(s)
        .filter_map(|screen| screen.tab.as_ref().map(|tab| (crate::screen::tab_id(screen), &tab.name, tab.icon)));
    let pages: Vec<_> = pages.chain(screens).collect();
    // Added tabs make the row long: on a panel with no room for all names, only the tab on show has one.
    let short = match pages.len() + usize::from(has_flows) {
        0 => false,
        1 => width < 522.0,
        2 | 3 => width < 722.0,
        _ => width < 922.0,
    };
    let tab = |glyph, text: &str, on: bool, count: usize| {
        let t = bar_tab(p, 32.0, on)
            .child(icon(glyph, 15.0, p.ink.c()))
            .children((on || !short).then(|| label(text, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink.c())))
            .children((count > 0).then(|| {
                row().h(17.0).min_w(17.0).px(5.0).center().radius(tokens::RADIUS_PILL).fill(p.signal.c()).child(label(
                    count.to_string(),
                    sans(tokens::TYPE_MICRO, 17.0, 600.0),
                    p.sheet.c(),
                ))
            }));
        if short { t.help(text) } else { t }
    };
    let tabs = row()
        .gap(2.0)
        .items_center()
        .child(
            tab(&icons::THREADS, "Threads", !context && !issues && !flows && added.is_none(), listed.for_person())
                .key("tab-threads")
                .on_press(move |s: &mut State| {
                    back(s);
                    crate::context::show_threads(s);
                }),
        )
        .child(tab(&icons::REPORT, "Issues", issues, 0).key("tab-issues").on_press(move |s: &mut State| {
            back(s);
            crate::issues::show(s);
        }))
        .child(tab(&icons::BOOK, "Context", context, 0).key("tab-context").on_press(move |s: &mut State| {
            back(s);
            crate::context::show(s);
        }))
        .children(has_flows.then(|| {
            tab(&icons::NUMBER_LIST, "Workflows", flows, 0).key("tab-workflows").on_press(
                move |s: &mut State, tx: &mut Tx| {
                    back(s);
                    crate::workflows::show(s);
                    tx.scroll_into_view("tab-workflows");
                },
            )
        }))
        .children(pages.into_iter().map(|(id, name, icon)| {
            let key = format!("tab-page-{id}");
            tab(glyph(icon), name, added == Some(id.as_str()), 0).key(key.clone()).on_press(
                move |s: &mut State, tx: &mut Tx| {
                    back(s);
                    page::show(s, id.clone());
                    // Its name comes on now, and can go past the end of the row.
                    tx.scroll_into_view(key.clone());
                },
            )
        }));
    row()
        .w(width)
        .h(tokens::BAR_HEIGHT)
        .pl(lead)
        .pr(10.0)
        .gap(2.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, if over { 0.0 } else { 1.0 }], p.bar_line.c())
        .border_layout()
        // Many added tabs: the row moves sideways.
        .child(el().h(32.0).min_w(0.0).shrink().key("panel-tabs").scroll_x().child(tabs))
        .child(el().grow(1.0))
        .children(chat_fits.then(|| {
            icon_button(p, if s.panel_full { &icons::SHRINK } else { &icons::EXPAND })
                .help(if s.panel_full { "Show the chat again" } else { "Full screen" })
                .key("panel-full")
                .on_press(|s: &mut State| {
                    let page = s.side(false);
                    page.panel_full = !page.panel_full;
                })
        }))
        .child(if over {
            icon_button(p, &icons::PANEL_RIGHT).help("Close the side panel").key("panel-toggle").on_press(
                |s: &mut State| {
                    crate::beside::close(s);
                    (s.panel_hidden, s.panel_full) = (true, false);
                },
            )
        } else {
            panel_toggle(s, p)
        })
}

/// `.panel-toggle`: opens and closes the side panel. A dot says that a thread needs the owner
/// or has something to read.
fn panel_toggle(s: &State, p: &Palette) -> El {
    let hidden = s.panel_hidden;
    let dot = hidden && Listed::of(s).for_person() > 0;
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

fn main(s: &State, p: &Palette, name: &str, next: Option<&str>, split: bool, room: f32) -> El {
    let right = s.right;
    let by_id = |id: &str| s.data.threads.iter().find(|thread| thread.id == id);
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let opens = |row: El, thread_id: &str| {
        let (project_id, thread_id) = (project_id.clone(), thread_id.to_owned());
        row.on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()))
    };
    let row_of = |link_to: &Link| opens(thread_row(s, p, link_to, by_id(link_to.thread_id)), link_to.thread_id);
    let all = shown(&s.answer, &s.data.entries);
    let shown = all.part(s.data.part.skip..all.entries.len());
    let entries = shown.entries;
    let live = writing(&s.answer, &s.data.entries);
    let reacted = reactions::by_id(entries);
    let reactions_of = |id: &str| reacted.get(id).copied().unwrap_or_default();
    let is_out = |entry: &Entry| matches!(entry, Entry::Assistant { text, .. } if shown.text(entry, text).is_some());
    let last = entries.iter().rposition(is_out);
    // The answer that is being written is the last one there is.
    let live = live.is_some_and(|id| last.is_some_and(|index| steady_id(&entries[index]) == id));
    let asks = Asks::of(all.entries);
    let (waiting, mut items) = parted(all, s.data.part.skip, &asks);
    let newest = items.iter().rposition(|item| matches!(item, Item::Agent(..)));
    let activity = match entries.last() {
        _ if s.data.making.is_some() => crate::web::MAKING,
        _ if live => "Writing",
        Some(Entry::ToolCall { parent: Some(_), .. }) => steps_live(Some("Agent")),
        Some(Entry::ToolCall { name, .. }) => steps_live(Some(name)),
        _ => steps_live(None),
    };
    // Nothing came yet from a chat that is still opening: only then is it empty.
    let waits = s.data.thread.as_ref().is_some_and(|thread| thread.waiting.as_ref().is_some_and(|all| !all.is_empty()))
        || !crate::sending::on_show(s).is_empty();
    let empty = entries.is_empty() && s.settled && s.opening.is_done() && !waits;
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let count = items.len();
    // Until all of the chat is here, a question that has an answer looks open.
    items.extend(waiting.into_iter().filter(|_| s.settled));
    let look = kept::look(s, p);
    // The rows as `place.rs` knows them.
    let ids: Vec<String> = items.iter().map(|item| item.id().to_owned()).collect();
    let ends = place::ends(&s.data, ids.iter().map(String::as_str));
    let rows = items.len();
    let transcript = items.into_iter().enumerate().map(|(index, item)| {
        let written = live && newest == Some(index);
        // Pictures come later, the answer in progress grows, and other items are few.
        let version = |at: &At, parts: &dyn Fn(&mut dyn Hasher)| {
            let version = kept::hash_of(|mut state| {
                (look, at.id, ago(at.ms, s.now), Seen(reactions_of(at.id))).hash(&mut state);
                parts(state);
            });
            Some((format!("msg-{}", at.id), version))
        };
        // Two items have no entry of their own. Older rows that come in above do not change this name.
        let part = match item.id() {
            "" => format!("row-{}", rows - index),
            id => format!("msg-{id}"),
        };
        // The time and the buttons over a message are not words of it.
        let speaks = matches!(item, Item::User(..) | Item::Agent(..) | Item::FromThread { .. });
        let version = match &item {
            Item::User(at, text, [], reply_to, comments) => {
                version(at, &|mut state| (1, text, Seen(reply_to), Seen(comments)).hash(&mut state))
            }
            // The row of a thread shows all that goes on there.
            Item::Agent(at, text, [], links) if !written && links.is_empty() => {
                version(at, &|mut state| (2, text).hash(&mut state))
            }
            Item::FromThread { at, thread_id, title, text, project, report, attachments: [] } => {
                version(at, &|mut state| {
                    let title = by_id(thread_id).map_or(*title, |thread| &thread.title);
                    (3, thread_id, title, text, Seen(project), Seen(report)).hash(&mut state);
                })
            }
            _ => None,
        };
        let build = || match item {
            Item::User(at, text, attachments, reply_to, comments) => {
                let body = user_message(s, p, text, attachments, reply_to, comments);
                let own = Some(Answering::again(reply_to));
                message(s, p, at, reactions_of(at.id), text, Some(Answering::to(at.id, text, attachments)), own, body)
            }
            Item::Agent(at, text, attachments, links) => {
                let mut body =
                    col().w_full().child(if written { live_prose(text, p) } else { message_prose(s, text, p) });
                body = body.children(shared_files(s, p, attachments));
                if !links.is_empty() {
                    body = body.child(col().mt(10.0).children(links.iter().map(row_of)));
                }
                // The server has no message to answer while the agent still writes it.
                let answers = (!written).then(|| Answering::to(at.id, text, attachments));
                message(s, p, at, reactions_of(at.id), text, answers, None, body)
            }
            Item::FromThread { at, thread_id, title, text, project, report, attachments } => {
                let title = match by_id(thread_id) {
                    Some(thread) => &thread.title,
                    None if title.is_empty() => "A thread",
                    None => title,
                };
                let head = match project {
                    Some(project) => project_line(s, p, at.id, "From", project),
                    None => opens(from_thread_head(p, title), thread_id),
                };
                let mut body = col()
                    .w_full()
                    .child(head)
                    .child(el().h(4.0))
                    .child(message_prose(s, text, p))
                    .children(shared_files(s, p, attachments));
                if let Some(report) = report {
                    let pictures = more_pictures(report)
                        .map(|text| underlined(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()))
                        .map(|link| opens(link, thread_id).key(s.at(&format!("pictures-{}", at.id))));
                    body = body.child(report_meta(p, report).children(pictures));
                }
                let answers = Some(Answering::to(at.id, text, attachments));
                message(s, p, at, reactions_of(at.id), text, answers, None, body)
            }
            Item::ToProject(id, project, text) => sent_to_project(s, p, id, project, text),
            Item::Threads(links) => col().children(links.iter().map(row_of)),
            Item::Ask(entry) => ask::view(s, p, &asks, entry),
            Item::Said(of, text) => ask::said_view(s, p, of, text),
            Item::Tab(id, artifact_id, change) => super::page::tab_card(s, p, id, artifact_id, change, true),
            Item::Artifact { id, artifact_id, title, version, is_document } => {
                let artifact_id = artifact_id.to_owned();
                super::page::saved_card(p, id, title, version, is_document)
                    .on_press(move |s: &mut State| page::show_listed(s, artifact_id.clone()))
            }
            Item::Notice(id, notice) => super::notice::view(s, p, id, notice, index + 1 == count && !working),
        };
        match version {
            Some((key, version)) => find::kept(s, key, version, build),
            None if speaks => build(),
            None => find::mark(s, p, &part, build()),
        }
    });
    let foot = if s
        .data
        .project
        .as_ref()
        .is_some_and(|project| project.buttons.as_ref().and_then(Option::as_ref).is_some_and(|all| !all.is_empty()))
    {
        216.0
    } else {
        170.0
    };
    let transcript = transcript.zip(&ids).zip(ends).map(|((row, id), end)| {
        let row = col().w_full().child(row).child(place::end_mark(s, end, foot));
        if id.is_empty() { row } else { row.key(s.at(&format!("row-{id}"))) }
    });

    let project = s.data.project.as_ref().filter(|_| empty && !working);
    let start = project.map(|project| super::projects::start(s, p, project));

    let buttons = project_buttons(s, p);

    // The transcript runs under the dock, pinned to its newest message.
    let scroll = place::watched(s, col())
        .key(s.at("thread-scroll"))
        .w_full()
        .h_full()
        .pt(31.0)
        .px(if split { 24.0 } else { 40.0 })
        .pb(foot)
        .scroll(ScrollSpec { stick_bottom: true })
        .on_far_from_bottom(120.0, move |s: &mut State, far| s.side(right).set_far_up(far))
        .child(
            col()
                .w_full()
                .gap(30.0)
                .children(start)
                .children(older_line(s, p))
                .children(transcript)
                .children((working && (s.settled || crate::first::waits(s))).then(|| activity_line(s, p, activity)))
                .children(if s.settled { ask::from_threads(s, p, next) } else { Vec::new() })
                .children(loading_line(s, p))
                .children(
                    waiting_messages(s, p)
                        .into_iter()
                        .chain(sending_messages(s, p))
                        .map(|(key, message)| find::mark(s, p, &key, message).key(key)),
                ),
        );
    let over = over_composer(s, p).into_iter().chain(buttons).collect();
    // A narrow box has no place for a name.
    let hint = if room < 340.0 { "Message".to_owned() } else { format!("Message {name}") };
    let composer = composer(s, p, &hint);
    // A narrower chat has no place for the bar of Find: it goes over the whole page (`side`).
    let bar = (room >= 360.0).then(|| super::find::bar(s, p, 12.0)).flatten();
    col().grow(1.0).min_w(0.0).h_full().child(scroll).child(dock(p, split, over, composer)).children(bar)
}

/// `.composer-buttons`: the project's own buttons. A press sends the button's message.
fn project_buttons(s: &State, p: &Palette) -> Option<El> {
    let buttons = s.data.project.as_ref()?.buttons.as_ref()?.as_ref().filter(|buttons| !buttons.is_empty())?;
    let one = |button: &ProjectButton| {
        let message = button.message.clone();
        row()
            .h(30.0)
            .max_w_full()
            .px(12.0)
            .center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.raised.c())
            .border(1.0, p.line.c())
            .hover_fill(p.sunken.c())
            .child(label(&button.label, sans(13.0, 16.0, 500.0), p.ink2.c()).truncate())
            .help(button.message.clone())
            .key(s.at(&format!("project-button-{}", button.label)))
            .on_press(move |s: &mut State| send_text(s, message.clone(), Vec::new()))
    };
    Some(row().w_full().mb(8.0).gap(6.0).flex_wrap().children(buttons.iter().map(one)))
}

/// A message with its toolbar over it while it is hovered (`msgActions`): the time, React,
/// Reply, Copy, and for an own message Edit and send again.
#[allow(clippy::too_many_arguments)]
fn message(
    s: &State,
    p: &Palette,
    at: At<'_>,
    reactions: &[Reaction],
    text: &str,
    // What a reply to it answers; without one it has no Reply.
    answers: Option<Answering>,
    // For an own message: what it answers itself, which stays when it is sent again.
    own: Option<Option<Answering>>,
    body: El,
) -> El {
    let when = ago(at.ms, s.now);
    let chips =
        reactions::chips(s, p, at.id, reactions).map(|chips| if own.is_some() { chips.self_end() } else { chips });
    let when = if when == "now" { when } else { format!("{when} ago") };
    let reply = answers.map(|answers| {
        tool_button(p, &icons::REPLY, "Reply")
            .key(format!("reply-{}", at.id))
            .on_press(move |s: &mut State, tx: &mut Tx| replies::start(s, tx, answers.clone()))
    });
    let again = own.map(|answering| {
        let text = text.to_owned();
        tool_button(p, &icons::PEN, "Edit and send again").key(format!("again-{}", at.id)).on_press(
            move |s: &mut State, tx: &mut Tx| {
                s.answering = s.answering.take().or_else(|| answering.clone());
                write(s, tx, text.clone());
            },
        )
    });
    let bar = elevate(
        row().padding(3.0).gap(1.0).items_center().radius(tokens::RADIUS_CONTROL).fill(p.raised.c()),
        p.control,
    )
    .child(label(when, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).pl(6.0).pr(8.0))
    .child(reactions::button(s, p, at.id, reactions))
    .children(reply)
    .child(copy_button(s, p, at.id, text))
    .children(again)
    .group_opacity(0.0, 1.0)
    .pin(None, Some(-33.0), Some(0.0), None);
    let part = format!("msg-{}", at.id);
    let body = find::mark(s, p, &part, body);
    col().key(part).w_full().hover_group().child(body).children(chips).child(bar)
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

/// `.thread-row`: curve, bubble mark, title, and where the thread stands (`threadMark`).
fn thread_row(s: &State, p: &Palette, link: &Link, thread: Option<&ThreadSummary>) -> El {
    let title = thread.map(|thread| thread.title.as_str()).unwrap_or(link.title);
    let mut r = row()
        .h(32.0)
        .pl(2.0)
        .items_center()
        .child(curve(p, false))
        .child(el().w(11.0))
        .child(icon(&icons::THREAD, 15.0, p.ink3.c()))
        .child(el().w(7.0))
        .child(label(title, sans(tokens::TYPE_PROSE, 23.25, 400.0), p.ink3.c()).truncate());
    let known = thread.filter(|thread| crate::app::state_known(s, thread));
    let mark = known.and_then(|thread| match super::threads::status(s, thread).group {
        ThreadStatusGroup::Working => Some(working_dots(p.ink3.c())),
        ThreadStatusGroup::Resolved => Some(icon(&icons::READY, 14.0, p.ink3.c())),
        ThreadStatusGroup::Waiting => Some(el().size(6.0, 6.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())),
        ThreadStatusGroup::Idle => None,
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
        .child(label(title, sans(14.0, 21.0, 400.0), p.ink3.c()).truncate())
}

/// `.project-line`: which other project a message came from or went to.
fn project_line(s: &State, p: &Palette, id: &str, word: &str, project: &ProjectRef) -> El {
    row()
        .gap(5.0)
        .items_center()
        .child(label(word, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()))
        .child(project_link(p, s.at(&format!("project-of-{id}")), project, tokens::TYPE_CONTROL, 19.5).shrink())
}

/// `sentToProject`: what this project's agent sent to another one. A press on the head hides the words.
fn sent_to_project(s: &State, p: &Palette, id: &str, project: &ProjectRef, text: &str) -> El {
    let key = format!("sent-{id}");
    let open = !s.open_steps.contains(&key);
    let glyph = if open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
    let head = project_line(s, p, id, "Sent to", project)
        .self_start()
        .max_w_full()
        .child(icon(glyph, 13.0, p.ink3.c()))
        .key(s.at(&key))
        .help(if open { "Hide the message" } else { "Show the message" })
        .on_press(move |s: &mut State, tx: &mut Tx| {
            // All of it at once, as in `steps::toggle`.
            tx.instant();
            if !s.open_steps.remove(&key) {
                s.open_steps.insert(key.clone());
            }
        });
    let words = open.then(|| written_words(text, p, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3));
    col().w_full().gap(4.0).child(head).children(words)
}

/// `morePicturesLabel`: the link from a report to the pictures that stay in the thread.
fn more_pictures(report: &WorkerReport) -> Option<String> {
    let count = report.more_pictures.map_or(0.0, |count| count.0);
    let shown = report
        .files
        .iter()
        .flatten()
        .any(|file| file.content_type.starts_with("image/") || file.content_type.starts_with("video/"));
    let more = if shown { "more " } else { "" };
    let noun = if count == 1.0 { "picture" } else { "pictures" };
    (count > 0.0).then(|| format!("{count} {more}{noun}"))
}

/// `.from-thread-meta`: the pull request link and the test count under a report.
fn report_meta(p: &Palette, report: &WorkerReport) -> El {
    let style = sans(tokens::TYPE_META, 18.75, 400.0);
    let mut meta = row().w_full().flex_wrap().mt(8.0).gap(14.0);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn shape(entries: serde_json::Value) -> Vec<(&'static str, usize)> {
        let entries: Vec<Entry> = serde_json::from_value(entries).unwrap();
        items_of(Shown::all(&entries), &Asks::of(&entries))
            .iter()
            .map(|item| match item {
                Item::Agent(_, _, _, links) => ("agent", links.len()),
                Item::Threads(links) => ("threads", links.len()),
                _ => ("other", 0),
            })
            .collect()
    }

    #[test]
    fn a_thread_hangs_under_a_reply_of_its_own_turn_only() {
        let turn = serde_json::json!({ "_tag": "StateChanged", "id": "0", "at": 0, "state": "Working" });
        let start = serde_json::json!({ "_tag": "Routed", "id": "1", "at": 0, "threadId": "thr_a", "title": "A", "action": "started" });
        let said = serde_json::json!({ "_tag": "Assistant", "id": "2", "at": 0, "text": "Ready." });

        assert_eq!(shape(serde_json::json!([turn, start, said])), [("agent", 1)]);
        // Started with no words. Then the chat speaks of another thread.
        assert_eq!(shape(serde_json::json!([turn, start, turn, said])), [("threads", 1), ("agent", 0)]);
        assert_eq!(shape(serde_json::json!([turn, said, turn, start])), [("agent", 0), ("threads", 1)]);
    }
}
