//! One worker thread (`ThreadPage.ts` for a worker): its transcript as blocks, the reply
//! composer, and the rail with the thread's facts.

use super::parts::Words as _;
use std::hash::Hash;

use rune::{El, GrowthSpec, PopupItem, PopupMenu, ScrollSpec, Tx, col, el, row, text_input};

use super::ask::{self, Asks};
use super::cards;
use super::composer::composer;
use super::kept::{self, Seen, hash_of};
use super::look::{project_icon, project_link};
use super::mcp_input;
use super::notice::Notice;
use super::parts::{
    TEXT_BOX, activity_line, bar_tab, button, clock_time, copy_button, elevate, icon, icon_button, label, link,
    loading_line, older_line, quiet_button, scrolling_field, sending_messages, shared_files, spinner, state_glyph,
    step_link, tool_button, user_message, waiting_messages,
};
use super::prose::{live_prose, message_prose, prose_sized, words_to_allow};
use super::reactions;
use super::steps::{self, Call, Results};
use super::tasks::over_composer;
use crate::app::{Route, State, ago, delete_thread, fork, model_name, provider_name, rename_thread, star_thread};
use crate::app::{entry_at, open_share, resolve_thread, retry, submit_edit};
use crate::beside::on_side;
use crate::card::{Card, card_of, is_card_tool};
use crate::entries::Facts;
use crate::generated::color::Rgba;
use crate::generated::contract::EntryMcpInputDoneAction;
use crate::generated::contract::{
    ArtifactFormat, ArtifactTabChange, Attachment, Entry, EntryMessageDirection, Review, ReviewState, ThreadKind,
    ThreadState, ThreadStatus, ThreadStatusGroup, ThreadSummary,
};
use crate::generated::contract::{Forwarded, ProjectRef, ReplyTo, SentComments};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::is_chat;
use crate::menu::WARN;
use crate::reveal::{Shown, shown, steady_id, writing};
use crate::review::Place;
use crate::reviews::{ChatRun, RunAt};
use crate::sizes;
use crate::theme::sans;
use crate::web::steps_live;
use crate::{changes, find, place};

/// The transcript as the web app groups it (`blocksOf`).
enum Block<'a> {
    /// The fourth: where it came from, when a person did not write it.
    User(
        &'a str,
        &'a [Attachment],
        Option<&'a Forwarded>,
        Option<&'a str>,
        Option<&'a ReplyTo>,
        Option<&'a SentComments>,
    ),
    Agent(&'a str, &'a [Attachment]),
    /// Tool calls and thoughts in a row, folded into one summary line.
    Steps(Vec<Call<'a>>),
    /// A card a `cards` tool returned, in place of that tool's step.
    Card {
        card: Box<Card>,
        /// When the tool read it, and the input of the call, to read it again with.
        at: f64,
        input: &'a str,
    },
    Message {
        incoming: bool,
        thread_id: &'a str,
        title: &'a str,
        text: &'a str,
        /// The other project, in place of a thread of this one.
        project: Option<&'a ProjectRef>,
    },
    /// A page got a tab in the side panel, or lost it.
    Tab {
        artifact_id: &'a str,
        change: &'a ArtifactTabChange,
    },
    Artifact {
        artifact_id: &'a str,
        title: &'a str,
        version: f64,
        is_document: bool,
    },
    /// An MCP server asked the person for input.
    Input(mcp_input::Request<'a>),
    /// A page an MCP server sent with a tool result.
    App {
        app_id: &'a str,
        server: &'a str,
        tool: &'a str,
    },
    Notice(Notice<'a>),
    /// A card that waits for the person, or did.
    Ask(&'a Entry),
    /// The person's answer to a card that is not loaded here.
    Said(&'a str, &'a str),
}

/// Each block with the id of the entry that starts it, which keys it in the view.
fn blocks_of<'a>(shown: Shown<'a>, asks: &Asks<'a>) -> Vec<(&'a str, Block<'a>)> {
    let entries = shown.entries;
    let mut blocks: Vec<(&str, Block<'_>)> = Vec::new();
    let answered: std::collections::HashMap<&str, EntryMcpInputDoneAction> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::McpInputDone { input_id, action, .. } => Some((input_id.as_str(), *action)),
            _ => None,
        })
        .collect();
    let results = results_of(entries);
    // What a subagent does is in the row of the call that started it.
    let inside = steps::inside_of(entries);
    let nested: std::collections::HashSet<&str> = inside.values().flatten().map(|call| call.call_id).collect();
    let read_at: std::collections::HashMap<&str, f64> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::ToolResult { call_id, .. } => Some((call_id.as_str(), entry_at(entry))),
            _ => None,
        })
        .collect();
    for entry in entries {
        let id = steady_id(entry);
        if matches!(entry, Entry::ToolCall { call_id, .. } if nested.contains(call_id.as_str())) {
            continue;
        }
        // A card tool that answered is its card, not a step (`blocksOf`).
        if let Entry::ToolCall { call_id, name, input, .. } = entry
            && is_card_tool(name)
            && let Some((output, false)) = results.get(call_id.as_str())
            && let Some(card) = card_of(output)
        {
            let at = read_at.get(call_id.as_str()).copied().unwrap_or_default();
            blocks.push((id, Block::Card { card: Box::new(card), at, input }));
            continue;
        }
        match entry {
            entry if ask::asks(entry) => {
                if asks.answered(entry).is_none() {
                    blocks.push((id, Block::Ask(entry)));
                }
            }
            Entry::ApprovalDone { .. } | Entry::McpInputDone { .. } => {
                blocks.extend(asks.answer(entry).map(|answer| match answer {
                    ask::Answer::Card(card) => (steady_id(card), Block::Ask(card)),
                    ask::Answer::Words(of, text) => (id, Block::Said(of, text)),
                }))
            }
            Entry::User { text, attachments, forwarded, relayed, reply_to, comments, .. } => blocks.push((
                id,
                Block::User(
                    text,
                    attachments.as_deref().unwrap_or(&[]),
                    forwarded.as_ref(),
                    relayed.as_deref(),
                    reply_to.as_ref(),
                    comments.as_ref(),
                ),
            )),
            Entry::Assistant { text, attachments, .. } => {
                let text = shown.text(entry, text);
                blocks.extend(text.map(|text| (id, Block::Agent(text, attachments.as_deref().unwrap_or(&[])))))
            }
            Entry::Thinking { .. } | Entry::ToolCall { .. } => {
                let call = match entry {
                    Entry::ToolCall { id, call_id, name, input, .. } => Some(Call { id, call_id, name, input }),
                    _ => None,
                };
                match blocks.last_mut() {
                    Some((_, Block::Steps(calls))) => calls.extend(call),
                    _ => blocks.push((id, Block::Steps(call.into_iter().collect()))),
                }
            }
            Entry::Message { direction, thread_id, title, text, project, .. } => {
                let incoming = *direction == EntryMessageDirection::In;
                blocks.push((id, Block::Message { incoming, thread_id, title, text, project: project.as_ref() }))
            }
            Entry::Artifact { artifact_id, tab: Some(change), .. } => {
                blocks.push((id, Block::Tab { artifact_id, change }));
            }
            Entry::Artifact { artifact_id, title, version, format, .. } => blocks.push((
                id,
                Block::Artifact {
                    artifact_id,
                    title,
                    version: version.0,
                    is_document: *format == Some(ArtifactFormat::Markdown),
                },
            )),
            Entry::McpInput { input_id, server, tool, requests, .. } => {
                let done = answered.get(input_id.as_str()).copied();
                blocks.push((id, Block::Input(mcp_input::Request { input_id, server, tool, requests, done })))
            }
            Entry::McpApp { app_id, server, tool, .. } => blocks.push((id, Block::App { app_id, server, tool })),
            Entry::Notice { text, edit, fault, .. } => {
                let (edit, fault) = (edit.as_ref(), fault.as_ref());
                let again = match blocks.last_mut() {
                    Some((_, Block::Notice(last))) => last.repeats(text, edit, fault),
                    _ => false,
                };
                if !again {
                    blocks.push((id, Block::Notice(Notice { text, edit, fault, times: 1 })));
                }
            }
            _ => {}
        }
    }
    blocks
}

/// Each tool call's output and whether it failed, by call id.
fn results_of(entries: &[Entry]) -> Results<'_> {
    entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::ToolResult { call_id, output, is_error, .. } => {
                Some((call_id.as_str(), (output.as_str(), *is_error)))
            }
            _ => None,
        })
        .collect()
}

fn step_facts<'a>(s: &State, entries: &'a [Entry]) -> steps::Facts<'a> {
    let background = s.data.thread.as_ref().and_then(|thread| thread.background.as_deref());
    steps::Facts::new(entries, results_of(entries), background)
}

/// The cards of the transcript on show (`Facts::cards`).
pub fn cards_on_show(s: &State) -> &[(String, Card, f64, String)] {
    match s.route {
        Route::Thread(..) | Route::Project(_) => &s.data.entries.facts().cards,
        _ => &[],
    }
}

/// What each poll asks of a transcript (`entries.rs`).
pub fn facts_of(entries: &[Entry]) -> Facts {
    let mut facts = Facts::default();
    let results = results_of(entries);
    for entry in entries {
        match entry {
            Entry::McpApp { app_id, .. } => facts.apps.push(app_id.clone()),
            Entry::Artifact { id, .. } => facts.artifact = Some(id.clone()),
            Entry::ToolCall { call_id, name, .. } if name == "mcp__artifacts__comment_reply" => {
                facts.answers += usize::from(results.contains_key(call_id.as_str()));
            }
            Entry::Notice { edit: Some(edit), .. } => {
                facts.edits.insert(edit.project_id.clone(), edit.edit_id.clone());
            }
            _ => {}
        }
    }
    let blocks = blocks_of(Shown::all(entries), &Asks::of(entries));
    facts.cards = (blocks.into_iter())
        .filter_map(|(id, block)| match block {
            Block::Card { card, at, input } => Some((id.to_owned(), *card, at, input.to_owned())),
            _ => None,
        })
        .collect();
    facts
}

/// `McpAppFrame`: the App's page under a line that says whose it is.
fn app_card(s: &State, p: &Palette, app_id: &str, server: &str, tool: &str) -> El {
    let meta = sans(tokens::TYPE_META, tokens::TYPE_META * tokens::TYPE_UI_LEADING, 400.0);
    let line = || el().w_full().h(1.0).fill(p.line.c());
    let wait = |text: &str, color: Rgba| el().px(16.0).py(16.0).child(label(text, sans(14.0, 21.0, 400.0), color.c()));
    let frame = s.apps.get(app_id);
    let body = match frame.map(|frame| (frame, &frame.view)) {
        None | Some((_, None)) => wait("Loading the app", p.ink3),
        Some((_, Some(None))) => {
            let app = app_id.to_owned();
            // Without its frame the next draw makes one, which loads.
            let again = move |s: &mut State| drop(s.apps.remove(&app));
            col().w_full().padding(12.0).child(super::failed::part(p, "The app did not load", again))
        }
        Some((frame, Some(Some(view)))) => {
            frame.dark.set(p.canvas == tokens::DARK.canvas);
            let page = el().w_full().h(frame.height).radius(tokens::RADIUS_CARD).native_view(&frame.slot);
            col().w_full().children(view.prefers_border.then(line)).child(page)
        }
    };
    let head = el().w_full().px(14.0).py(10.0).child(label(format!("{server} · {tool}"), meta, p.ink3.c()).truncate());
    let card = col().w_full().max_w(640.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    let question = frame
        .and_then(|frame| frame.question.as_ref())
        .map(|question| col().w_full().child(line()).child(app_question(s, p, app_id, server, &question.text)));
    elevate(card, p.card).child(head).child(line()).child(body).children(question)
}

/// The App wants to send a message (`appQuestion`). It takes no focus and no keys: the App picks
/// the moment.
fn app_question(s: &State, p: &Palette, app_id: &str, server: &str, text: &str) -> El {
    let press = |button: El, name: &str, send: bool| {
        let id = app_id.to_owned();
        button
            .key(s.at(&format!("{name}-{app_id}")))
            .on_press(move |s: &mut State| crate::mcp_app::answer_question(s, &id, send))
    };
    let says = format!("{server} wants to send this message to the agent");
    let head = row()
        .w_full()
        .gap(10.0)
        .items_center()
        .child(icon(&icons::CHAT, 15.0, p.ink.c()))
        .child(label(says, sans(14.0, 21.0, 500.0), p.ink.c()).wraps().min_w(0.0));
    let buttons = row()
        .w_full()
        .gap(8.0)
        .child(el().grow(1.0))
        .child(press(quiet_button(p, "Cancel"), "app-cancel", false))
        .child(press(button(p, "Send", true, 32.0), "app-send", true));
    let asked = super::page::asked_text(p, words_to_allow(text, p, sans(14.0, 21.0, 400.0), p.ink));
    col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(head)
        .child(asked.key(s.at(&format!("app-text-{app_id}"))))
        .child(buttons)
}

/// The hosts whose favicons the transcript shows now.
pub fn favicon_hosts(s: &State) -> Vec<String> {
    let facts = step_facts(s, &s.data.entries);
    blocks_of(Shown::all(&s.data.entries), &Asks::of(&s.data.entries))
        .iter()
        .filter_map(|(id, block)| match block {
            Block::Steps(calls) => Some(steps::hosts_on_show(s, id, calls, &facts)),
            Block::Card { card, .. } => Some(cards::images_of(s.cards.get(*id).map_or(card, |(fresh, _)| fresh))),
            _ => None,
        })
        .flatten()
        .collect()
}

/// Where the thread on show stands. `None`: not known yet. The Merge button beside it has the same facts.
pub fn own_status(s: &State, thread: &ThreadSummary) -> Option<ThreadStatus> {
    let read = s.data.loaded || !s.data.reviews.is_empty() || !changes::has_open(thread);
    let queue = s.data.merges.as_ref().map(|merges| merges.queue.as_slice()).unwrap_or_default();
    (read && crate::app::state_known(s, thread))
        .then(|| changes::thread_status(thread, &s.data.change_checks, &s.data.reviews, queue, s.now))
}

/// If the thread's own panel is on show, in a thread `room` wide. It stands beside the chat where
/// both fit. In a small window and beside another chat (`split`) it waits, and opens over the chat.
/// The review pane and a page of an agent take its place.
fn details_on_show(s: &State, split: bool, room: f32) -> bool {
    let taken = s.review.is_some() || s.browser.is_some() || s.side_chat.is_some() || s.page.open.is_some();
    !taken && s.details.unwrap_or(!split && sizes::details_fit(room))
}

/// If the thread's pull requests are on show in place of its chat: the review pane and a page of an
/// agent stand beside the chat.
fn pulls_on_show(s: &State) -> bool {
    s.pulls && s.review.is_none() && s.browser.is_none() && s.side_chat.is_none() && s.page.open.is_none()
}

/// If the attempts at the thread's task are on show in place of its chat.
fn attempts_on_show(s: &State, thread: &ThreadSummary) -> bool {
    let free = s.review.is_none() && s.browser.is_none() && s.side_chat.is_none() && s.page.open.is_none();
    s.attempts.on && free && !s.pulls && thread.attempt.is_some()
}

/// Shows the thread's pull requests in place of its chat.
pub fn show_pulls(s: &mut State) {
    crate::review::close(s);
    crate::page::close(s);
    s.inspector.open = false;
    s.pulls = true;
    s.attempts.on = false;
}

/// Shows the attempts at the thread's task in place of its chat.
pub fn show_attempts(s: &mut State) {
    crate::review::close(s);
    crate::page::close(s);
    s.pulls = false;
    s.inspector.open = false;
    s.attempts.on = true;
}

/// Opens or closes the thread's own panel. What stands in its place gives way to it.
pub fn set_details(s: &mut State, open: bool) {
    s.details = Some(open);
    if open {
        crate::review::close(s);
        crate::page::close(s);
    }
}

/// `split`: another chat stands beside this one.
/// `bar`: the height of the thread's bar.
pub fn view(s: &State, p: &Palette, split: bool, room: f32, title_at: f32, bar: f32) -> El {
    let project = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or_default();
    let Some(thread) = crate::reviews::subject(s) else {
        return col().w_full().h_full();
    };
    // The pane of a review takes the place of the rail, and of the chat where both do not fit or
    // another chat stands beside. So does a page that an agent made.
    let page = s.page.open.as_deref().filter(|_| s.review.is_none() && s.browser.is_none() && s.side_chat.is_none());
    let alone = (s.review.is_some() || s.browser.is_some() || s.side_chat.is_some() || page.is_some())
        && (split || room <= 660.0);
    let details = details_on_show(s, split, room);
    let over = split || !sizes::details_fit(room);
    let pulls = pulls_on_show(s);
    let attempts = attempts_on_show(s, thread);
    let tabs = tabs(s, p, thread, page.is_some(), room);
    // Beside another chat the tabs stand in the bar.
    let (within, under) = if s.right { (tabs, None) } else { (None, tabs) };
    let bars = col()
        .w_full()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.bar_line.c())
        .border_layout()
        .child(header(s, p, project, thread, room, title_at, details, within).h(bar - 1.0))
        .children(under);
    let width = super::review::width(room, alone);
    let aside = find::beside(s, || match (&s.review, &s.browser, page) {
        _ if s.side_chat.is_some() => side_chat(s, p, width),
        (Some(pane), ..) => Some(super::review::view(s, p, pane, width)),
        (None, Some(pane), _) => Some(super::workspace_browser::view(s, p, pane, width)),
        (None, None, Some(id)) => Some(super::page::panel(s, p, width, id, None)),
        (None, None, None) => details.then(|| {
            let rail = find::mark(s, p, "rail", rail(s, p, project, thread));
            if !over {
                return rail;
            }
            elevate(rail.fill(p.sheet.c()), p.lift).pin(None, Some(0.0), Some(0.0), Some(0.0))
        }),
    });
    col().w_full().h_full().child(bars).child(
        row()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .children((!alone).then(|| {
                if pulls {
                    find::mark(s, p, "pulls", super::pulls::view(s, p, thread))
                } else if attempts {
                    let rail = if details && !over { tokens::RAIL_WIDTH } else { 0.0 };
                    find::mark(s, p, "attempts", super::attempts::view(s, p, thread, room - rail))
                } else if crate::inspector::on_show(s) {
                    let room = if details && !over { room - tokens::RAIL_WIDTH } else { room };
                    find::mark(s, p, "inspector", super::inspector::view(s, p, room))
                } else {
                    main(s, p, "Reply to this thread", split)
                }
            }))
            .children(aside),
    )
}

pub fn side_chat(s: &State, p: &Palette, width: f32) -> Option<El> {
    let pane = s.side_chat.as_ref()?;
    Some(find::mark(s, p, "side-chat", super::side_chat::view(s, p, pane, width)))
}

/// A standalone chat (`conversation` in `ThreadPage.ts`): its title, fork
/// and share, then the transcript at reading width with its steps. It has no rail, but a page that
/// the agent made opens beside the chat, or in its place where both do not fit in `room`.
pub fn conversation(s: &State, p: &Palette, split: bool, room: f32, title_at: f32) -> El {
    let name = crate::app::conversation_on_show(s).map(|project| project.name.as_str()).unwrap_or_default();
    let head = row()
        .h(tokens::BAR_HEIGHT)
        .pl(title_at)
        .pr(12.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.bar_line.c())
        .child(label(name, sans(14.0, 21.0, 500.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .children(s.data.thread.as_ref().and_then(|thread| super::folders::badge(s, p, thread, false)))
        .child(el().grow(1.0))
        .children(crate::side_chat::ON.then(|| {
            icon_button(p, &icons::CHAT)
                .help("Side chat: ask about this chat, and add nothing to it")
                .key("open-side-chat")
                .on_press(crate::side_chat::toggle)
        }))
        .child(
            icon_button(p, &icons::GLOBE)
                .help("Watch the agent's browser, or comment on your app")
                .key("open-browser")
                .on_press(crate::workspace_browser::toggle),
        )
        .child(icon_button(p, &icons::FORK).key("fork-thread").on_press(|s: &mut State| fork(s, None)))
        .child(icon_button(p, &icons::SHARE).key("share-thread").on_press(open_share));
    let page = s.page.open.as_deref().filter(|_| s.browser.is_none() && s.side_chat.is_none());
    let alone = (page.is_some() || s.browser.is_some() || s.side_chat.is_some()) && (split || room <= 660.0);
    let inspecting = crate::inspector::on_show(s);
    let tabs = inspecting.then(|| chat_tabs(s, p, room)).flatten();
    let width = super::review::width(room, alone);
    let aside = find::beside(s, || {
        let browser = s.browser.as_ref().map(|pane| super::workspace_browser::view(s, p, pane, width));
        [browser, side_chat(s, p, width), page.map(|id| super::page::panel(s, p, width, id, None))]
    });
    col().w_full().h_full().child(head).children(tabs).child(
        row()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .children((!alone).then(|| {
                if inspecting {
                    find::mark(s, p, "inspector", super::inspector::view(s, p, room))
                } else {
                    main(s, p, "Reply", split)
                }
            }))
            .children(aside.into_iter().flatten()),
    )
}

/// A reviewer's name in the navigation of its thread (`reviewerName`): with the repository, when
/// there are several.
fn reviewer_name(s: &State, review: &Review) -> String {
    let several = s.data.reviews.iter().any(|other| other.repository != review.repository);
    let place = review.repository.rsplit('/').next().unwrap_or_default();
    if several { format!("{}, {place}", review.agent_name) } else { review.agent_name.clone() }
}

/// `.thread-head`: a path, then state pill and Resolve. The path is the project, the thread and, on
/// the tab of a reviewer, that reviewer; each part before the last one leads up to it. `room`: the
/// width of the bar. `details`: the thread's own panel is on show. Beside another chat the bar has
/// Back, the title, the `tabs` and the menu, which has the rest.
#[allow(clippy::too_many_arguments)]
fn header(
    s: &State,
    p: &Palette,
    project: &str,
    thread: &ThreadSummary,
    room: f32,
    title_at: f32,
    details: bool,
    tabs: Option<El>,
) -> El {
    let project_id = &thread.project_id;
    let pill = |status: ThreadStatus| {
        let waits = status.group == ThreadStatusGroup::Waiting;
        let ink = if waits { p.signal.c() } else { p.ink2.c() };
        let glyph = if waits {
            el().size(6.0, 6.0).radius(tokens::RADIUS_PILL).fill(ink)
        } else {
            icon(&icons::CLOCK_W22, 12.0, ink)
        };
        row()
            .h(24.0)
            .px(9.0)
            .gap(6.0)
            .items_center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(glyph)
            .max_w(room * 0.25)
            .child(label(status.text.clone(), sans(tokens::TYPE_META, 18.75, 500.0), ink).truncate())
            .help(status.text)
    };
    let right = s.right;
    // The thread beside the page has its Close button there, and no way up to the project.
    let look = s.data.project.as_ref().filter(|project| !is_chat(project));
    // In a narrow window the title of the thread needs the width more.
    let tight = room < 720.0;
    let crumb = (!right && !tight).then(|| {
        [
            row().pr(10.0).children(look.map(|project| project_icon(p, project, 17.0))),
            link(
                label(project, sans(13.0, 19.5, 400.0), p.ink3.c()).truncate().max_w(room * 0.2),
                Route::Project(project_id.clone()),
            )
            .help(project),
            el().w(10.0),
            icon(&icons::FORWARD_W2, 12.0, p.ink3.c()),
            el().w(10.0),
        ]
    });
    // The pull requests are of the thread, also when its reviewer's page shows them.
    let reviewer = crate::app::thread_on_show(s)
        .filter(|shown| shown != &thread.id && !pulls_on_show(s) && !attempts_on_show(s, thread))
        .and_then(|shown| crate::reviews::read_by(&s.data.reviews, &shown))
        .map(|review| reviewer_name(s, review));
    // Beside another chat the bar over the reviewer's chat names it.
    let leaf = reviewer.as_ref().filter(|_| !right).map(|name| {
        [
            el().w(10.0),
            icon(&icons::FORWARD_W2, 12.0, p.ink3.c()),
            el().w(10.0),
            // The title before it gives way first. Only a name that is long itself is cut.
            row()
                .max_w(room * 0.3)
                .child(label(name, sans(14.0, 21.0, 500.0), p.ink.c()).shrink().min_w(0.0).truncate().help(name)),
        ]
    });
    let title = |weight: f32, ink: rune::Color| {
        label(&thread.title, sans(14.0, 21.0, weight), ink).shrink().min_w(0.0).truncate()
    };
    let head = row()
        .w_full()
        .pl(title_at)
        .pr(if right { 10.0 } else { 12.0 })
        .items_center()
        .children(crumb.into_iter().flatten())
        .child(match &s.renaming {
            // `.thread-rename-input`.
            Some(edit) => row()
                .role(TEXT_BOX)
                .min_w(240.0)
                .h(32.0)
                .px(10.0)
                .items_center()
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(
                    text_input(edit, sans(tokens::TYPE_PROSE, 21.0, 600.0))
                        .key(s.at("thread-rename"))
                        .label("Thread title")
                        .color(p.ink.c())
                        .on_edit(move |s: &mut State| {
                            s.side(right).renaming.get_or_insert_with(rune::TextEdit::default)
                        })
                        .on_submit(move |s: &mut State, _| on_side(s, right, rename_thread))
                        .grow(1.0),
                ),
            None if reviewer.is_some() => {
                step_link(title(400.0, p.ink3.c()).key(s.at("thread-up")), s, project_id, &thread.id)
                    .help(&thread.title)
            }
            // Beside another chat the tab on show is what stands out.
            None if right => title(400.0, p.ink3.c()).help(&thread.title),
            None => title(500.0, p.ink.c()).help(&thread.title),
        })
        // Beside another chat the width goes to the title.
        .children(
            (!right && !(tight && reviewer.is_some()))
                .then(|| own_status(s, thread))
                .flatten()
                .map(|status| row().pl(10.0).child(pill(status))),
        )
        .children(super::folders::badge(s, p, thread, right).map(|badge| row().pl(6.0).child(badge)))
        .children(leaf.into_iter().flatten())
        .child(el().grow(1.0));
    let head = head.children(tabs.map(|tabs| row().pl(12.0).min_w(0.0).child(tabs)));
    let share = icon_button(p, &icons::SHARE).key("share-thread").on_press(open_share);
    let panel = row().pl(10.0).child(details_toggle(s, p, details));
    // A reviewer whose original thread is not known: it is not renamed, resolved, forked or deleted by hand.
    if thread.kind == ThreadKind::Reviewer {
        return head.child(share).child(panel);
    }
    let more = icon_button(p, &icons::MORE).key(s.at("thread-menu")).help("More thread actions").on_press(thread_menu);
    // Beside another chat only the menu stays; the rest is in it.
    if right {
        return head.child(more.size(30.0, 30.0).ml(6.0));
    }
    let resolved = thread.state == ThreadState::Resolved;
    head.child(
        quiet_button(p, if resolved { "Reopen" } else { "Resolve" })
            .key("resolve-thread")
            .on_press(move |s: &mut State| resolve_thread(s, !resolved)),
    )
    .child(el().w(10.0))
    .child(share)
    .child(el().w(10.0))
    .child(more)
    .child(panel)
}

/// `.details-show` and `.details-hide`: opens and closes the thread's own panel.
fn details_toggle(s: &State, p: &Palette, details: bool) -> El {
    let right = s.right;
    icon_button(p, &icons::PANEL_RIGHT)
        .key(s.at("details-toggle"))
        .help(if details { "Hide details" } else { "Show details" })
        .on_press(move |s: &mut State| on_side(s, right, |s| set_details(s, !details)))
}

/// How a review stands, on its tab: it found a problem, also when it still works, it works, or it is good (`reviewGlyph`).
fn review_glyph(s: &State, p: &Palette, review: &Review, ink: rune::Color) -> El {
    if crate::reviews::is_running(review, s.now) && !crate::reviews::is_failing(review) {
        return spinner(13.0, p, ink);
    }
    match crate::reviews::open_problems(review) {
        0 if review.state == ReviewState::Done => icon(&icons::READY, 15.0, ink),
        0 => icon(&icons::INFO_W2, 15.0, ink),
        _ => icon(&icons::INFO_W2, 15.0, p.danger.c()),
    }
}

/// The reviews that have a chat to look at, each in the same place when it runs again (`reviewersOf`).
fn reviewers_of(s: &State) -> Vec<&Review> {
    let mut reviews: Vec<&Review> =
        s.data.reviews.iter().filter(|review| review.state != ReviewState::Skipped).collect();
    reviews.sort_by(|a, b| a.id.cmp(&b.id));
    reviews
}

/// The tabs of a chat with no other parts, which it has only while the session inspector is open.
pub fn chat_tabs(s: &State, p: &Palette, room: f32) -> Option<El> {
    let tabs = tabs(s, p, s.data.thread.as_ref()?, false, room)?;
    let line = [0.0, 0.0, 1.0, 0.0];
    Some(el().w_full().h(41.0).pt(6.0).border_sides(line, p.bar_line.c()).border_layout().child(tabs))
}

/// `.thread-tabs`: the one navigation of a thread, under its bar, or in it beside another chat. The
/// bar and the panel are of the thread on every tab; a tab changes only what is between them. A new
/// part of a thread gets a tab here, not a link of its own. All review agents share one, so the row
/// stays short. A page beside the chat has a tab while it is open. `room`: the width of the thread.
fn tabs(s: &State, p: &Palette, thread: &ThreadSummary, page: bool, room: f32) -> Option<El> {
    let right = s.right;
    let shown = crate::app::thread_on_show(s)?;
    let home = shown == thread.id;
    let changes = s.review.is_some();
    let pulls = pulls_on_show(s);
    let attempts = attempts_on_show(s, thread);
    let browser = s.browser.is_some();
    let inspector = crate::inspector::on_show(s);
    let side = s.side_chat.is_some();
    let chat_on = !changes && !page && !pulls && !attempts && !browser && !side && !inspector;
    let ink = p.ink.c();
    // The names need room: on a narrow thread only the tab on show keeps its own.
    let short = right && room < 760.0;
    let tall = if right { 28.0 } else { 32.0 };
    let tab = |key: &str, name: &str, glyph: El, on: bool| {
        let text = (on || !short).then(|| label(name, sans(tokens::TYPE_CONTROL, 19.5, 400.0), ink));
        bar_tab(p, tall, on).child(glyph).children(text).label(name).key(s.at(&format!("thread-tab-{key}")))
    };
    // The chat on show closes what stands beside it; another one opens on this side.
    let opens = |tab: El, id: &str| {
        if shown == id {
            tab.on_press(move |s: &mut State| {
                on_side(s, right, |s| {
                    crate::review::close(s);
                    crate::page::close(s);
                    s.pulls = false;
                    s.attempts.on = false;
                    s.inspector.open = false;
                });
            })
        } else {
            step_link(tab, s, &thread.project_id, id)
        }
    };
    let on = chat_on && home;
    let chat = opens(tab("chat", "Chat", icon(&icons::CHAT, 15.0, ink), on).help("Chat"), &thread.id);
    let tries = thread.attempt.is_some().then(|| {
        tab("attempts", "Attempts", icon(&icons::FORK, 15.0, ink), attempts)
            .help("Compare the attempts at this task and keep one")
            .on_press(move |s: &mut State| on_side(s, right, show_attempts))
    });
    // It is about the thread, so a reviewer's page can show it too.
    let all = changes::of(thread).len() + changes::earlier_of(thread).len();
    let counted = |count: usize| {
        (count > 1).then(|| {
            let count = label(count.to_string(), sans(tokens::TYPE_MICRO, 17.0, 600.0), p.ink2.c());
            row().h(17.0).min_w(17.0).px(5.0).center().radius(tokens::RADIUS_PILL).fill(p.sunken.c()).child(count)
        })
    };
    let pull = (all > 0).then(|| {
        let name = super::pulls::name(changes::of(thread).iter().chain(changes::earlier_of(thread)));
        tab("pulls", &name, icon(&icons::PULL_REQUEST, 15.0, ink), pulls)
            .children(counted(all))
            .help("The checks, the reviews and the merge")
            .on_press(move |s: &mut State| on_side(s, right, show_pulls))
    });
    let diff = crate::review::can_open(s, thread).then(|| {
        let tab = tab("changes", "Changes", icon(&icons::CODE_BLOCK, 15.0, ink), changes);
        let (project_id, id) = (thread.project_id.clone(), thread.id.clone());
        // From a reviewer's tab: the change that it reads.
        let read = crate::reviews::read_by(&s.data.reviews, &shown).map(|review| review.repository.clone());
        tab.help("Read the diff and comment on lines").on_press(move |s: &mut State| {
            if !home {
                crate::beside::step_to_changes(s, right, project_id.clone(), id.clone(), Place::of(read.clone()));
            } else if !changes {
                on_side(s, right, crate::review::toggle);
            }
        })
    });
    let reviews = reviewers_of(s);
    // What the tab stands for: a problem first, then a review that works.
    let first = (reviews.iter().find(|review| crate::reviews::open_problems(review) > 0))
        .or_else(|| reviews.iter().find(|review| crate::reviews::is_running(review, s.now)))
        .or_else(|| reviews.iter().find(|review| review.state != ReviewState::Done))
        .or(reviews.first());
    let reviewers = first.map(|first| {
        let several = reviews.len() > 1;
        // The one on show stays: the bar over its chat has the way to the others.
        let here = reviews.iter().find(|review| review.reviewer_id == shown);
        let name = if several { "Reviews" } else { first.agent_name.as_str() };
        let tab = tab("reviews", name, review_glyph(s, p, first, ink), chat_on && here.is_some());
        let says: Vec<String> = reviews
            .iter()
            .map(|review| format!("{}: {}", reviewer_name(s, review), crate::reviews::state_text(review, s.now)))
            .collect();
        // Several agents have a list of their own, and each its runs.
        let runs = if several { 0 } else { first.runs.as_ref().map_or(0, Vec::len) + 1 };
        opens(tab.children(counted(runs)).help(says.join("\n")), &here.unwrap_or(first).reviewer_id)
    });
    let open = page.then(|| tab("page", "Artifact", icon(&icons::REPORT, 15.0, ink), true));
    let open = open.or_else(|| browser.then(|| tab("browser", "Browser", icon(&icons::GLOBE, 15.0, ink), true)));
    let open = open.or_else(|| {
        inspector.then(|| {
            tab("inspector", "Session", icon(&icons::CHART, 15.0, ink), true)
                .help("The prompt, the context and the model calls")
        })
    });
    let open = open.or_else(|| side.then(|| tab("side-chat", "Side chat", icon(&icons::CHAT, 15.0, ink), true)));
    // One tab has nowhere to go.
    if tries.is_none() && pull.is_none() && diff.is_none() && reviews.is_empty() && open.is_none() {
        return None;
    }
    let height = if right { tall } else { 40.0 };
    let row = row()
        .px(if right { 0.0 } else { 14.0 })
        .gap(2.0)
        .h(height)
        .items_start()
        .child(chat)
        .children(tries)
        .children(pull)
        .children(diff)
        .children(reviewers)
        .children(open);
    if right {
        return Some(row.key(s.at("thread-tabs")));
    }
    // Many tabs, or a narrow thread: the row moves sideways.
    Some(el().w_full().h(height).key(s.at("thread-tabs")).scroll_x().child(row))
}

/// `.thread-menu`: Resolve and Share beside another chat, Fork, Pin or Unpin, Rename, and
/// Delete, which asks again before it deletes.
fn thread_menu(s: &mut State, tx: &mut Tx) {
    let thread = crate::reviews::subject(s);
    let starred = thread.and_then(|thread| thread.starred).unwrap_or(false);
    let resolved = thread.is_some_and(|thread| thread.state == ThreadState::Resolved);
    let can_try = thread.is_some_and(crate::attempts::can_start);
    let right = s.right;
    let details = details_on_show(s, true, 0.0);
    let inspecting = crate::inspector::on_show(s);
    let menu = PopupMenu::new()
        .items(right.then(|| PopupItem::new("details", if details { "Hide details" } else { "Show details" })))
        .items(right.then(|| PopupItem::new("resolve", if resolved { "Reopen" } else { "Resolve" })))
        .items([
            PopupItem::new("browser", if s.browser.is_some() { "Close browser" } else { "Open browser" }),
            PopupItem::new("inspector", if inspecting { "Close session inspector" } else { "Inspect session" }),
        ])
        .items(crate::side_chat::ON.then(|| {
            PopupItem::new("side-chat", if s.side_chat.is_some() { "Close side chat" } else { "Open side chat" })
        }))
        .items([PopupItem::new("fork", "Fork thread")])
        .items(can_try.then(|| PopupItem::new("attempts", "Try several times")))
        .items(right.then(|| PopupItem::new("share", "Share or export")))
        .items([
            PopupItem::new("pin", if starred { "Unpin" } else { "Pin" }),
            PopupItem::new("rename", "Rename"),
            PopupItem::new("delete", "Delete").destructive(true),
        ]);
    let anchor = s.at("thread-menu");
    tx.popup_menu(menu, anchor.clone(), move |s: &mut State, picked, tx| match picked {
        Some("details") => on_side(s, right, |s| set_details(s, !details)),
        Some("resolve") => on_side(s, right, move |s| resolve_thread(s, !resolved)),
        Some("browser") => on_side(s, right, crate::workspace_browser::toggle),
        Some("inspector") => on_side(s, right, crate::inspector::toggle),
        Some("side-chat") => on_side(s, right, |s| crate::side_chat::toggle(s, tx)),
        Some("fork") => on_side(s, right, |s| fork(s, None)),
        Some("attempts") => {
            let says = "Other threads do this task again from the start, and you keep the best one. Each costs about as much as this one.";
            let totals = (2..=crate::attempts::LIMIT)
                .map(|total| PopupItem::new(total.to_string(), format!("{total} attempts, with this one")));
            let ask = PopupMenu::new().item(PopupItem::new(WARN, says).enabled(false)).items(totals);
            tx.popup_menu(ask, anchor.clone(), move |s: &mut State, picked, _| {
                if let Some(total) = picked.and_then(|picked| picked.parse().ok()) {
                    on_side(s, right, |s| crate::attempts::start(s, total));
                }
            });
        }
        Some("share") => on_side(s, right, open_share),
        Some("pin") => on_side(s, right, |s| star_thread(s, !starred)),
        Some("rename") => {
            let s = s.side(right);
            let title = crate::reviews::subject(s).map(|thread| thread.title.clone()).unwrap_or_default();
            s.renaming = Some(rune::TextEdit::new(title));
        }
        Some("delete") => {
            let confirm = PopupMenu::new().items([
                PopupItem::new(WARN, "Delete this thread and its transcript? This cannot be undone.").enabled(false),
                PopupItem::new("confirm", "Delete thread").destructive(true),
            ]);
            tx.popup_menu(confirm, anchor.clone(), move |s: &mut State, picked, _| {
                if picked == Some("confirm") {
                    on_side(s, right, delete_thread);
                }
            });
        }
        _ => {}
    });
}

/// `.turn-tools`: the row under a message, shown while the message is hovered, or always.
fn turn_tools(shown: bool, tools: impl IntoIterator<Item = El>) -> El {
    let rest = if shown { 1.0 } else { 0.0 };
    row().h(28.0).mt(4.0).gap(2.0).items_center().group_opacity(rest, 1.0).children(tools)
}

fn turn_time(p: &Palette, at: f64) -> El {
    label(clock_time(at), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).px(6.0).group_opacity(0.0, 1.0)
}

/// An owner message while it is edited, in its own place (`editBox`).
fn edit_box(s: &State, p: &Palette, text: &rune::TextEdit) -> El {
    let right = s.right;
    let input = text_input(text, sans(tokens::TYPE_PROSE, 24.025, 400.0))
        .key(s.at("turn-edit"))
        .label("Edit message")
        .px(4.0)
        .color(p.ink.c())
        .on_edit(move |s: &mut State| s.side(right).edit_text())
        .on_submit(move |s: &mut State, _| on_side(s, right, submit_edit));
    let note = "Removes the messages after this one.";
    let files = matches!(s.route, Route::Thread(..)).then(|| {
        super::mcp_input::check(p, "Bring the files back to that point too", !s.edit_keeps_files)
            .pl(4.0)
            .key("edit-files")
            .on_press(|s: &mut State| s.edit_keeps_files = !s.edit_keeps_files)
    });
    let foot = row()
        .w_full()
        .gap(6.0)
        .items_center()
        .child(
            label(note, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
                .wraps()
                .pl(4.0)
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0),
        )
        .child(button(p, "Cancel", false, 32.0).key("edit-cancel").on_press(|s: &mut State| s.editing = None))
        .child(button(p, "Send", true, 32.0).key("edit-send").on_press(submit_edit));
    elevate(
        col().w_full().max_w(640.0).padding(12.0).gap(10.0).radius(tokens::RADIUS_COMPOSER).fill(p.raised.c()),
        p.control,
    )
    .role(TEXT_BOX)
    .child(scrolling_field(s.at("turn-edit-scroll"), 320.0, input).w_full())
    .children(files)
    .child(foot)
}

/// What a block is in its turn, for the space above it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Turn {
    User,
    /// Text between two steps, and the text that ends a turn.
    Text,
    Answer,
    Steps,
    Other,
}

/// The space between two blocks: one turn reads as one piece, and an owner message stands off
/// the turn before it, with its tools in the space below it.
fn gap(above: Turn, below: Turn) -> f32 {
    match (above, below) {
        (Turn::Steps, Turn::Text | Turn::Answer) | (Turn::Text, Turn::Steps) => 10.0,
        (Turn::Answer, _) => 16.0,
        (Turn::User, _) | (_, Turn::User) => 28.0,
        _ => 16.0,
    }
}

/// The height under the transcript, where the message box stands.
const FOOT: f32 = 190.0;

type Blocks<'a> = Vec<(&'a str, Block<'a>)>;

/// The cards that wait for the person, and all other blocks of `shown`. A card over the part that is
/// here, in the first `skip` entries of `all`, has no other row.
fn parted<'a>(all: Shown<'a>, shown: Shown<'a>, skip: usize, asks: &Asks<'a>) -> (Blocks<'a>, Blocks<'a>) {
    let over = all.part(0..skip);
    let open: std::collections::HashSet<&str> =
        over.entries.iter().chain(shown.entries).filter(|entry| asks.waits(entry)).map(steady_id).collect();
    let waits = |(id, _): &(&str, Block<'_>)| open.contains(id);
    let (here, blocks): (Vec<_>, Vec<_>) = blocks_of(shown, asks).into_iter().partition(waits);
    (blocks_of(over, asks).into_iter().filter(waits).chain(here).collect(), blocks)
}

/// The rows of the thread on show, by the entry that each starts at (`place.rs`).
fn thread_row_ids(s: &State) -> Vec<String> {
    let all = Shown::all(&s.data.entries);
    let skip = s.data.part.skip;
    let (waits, blocks) = parted(all, all.part(skip..all.entries.len()), skip, &Asks::of(all.entries));
    blocks.into_iter().chain(waits).map(|(id, _)| id.to_owned()).collect()
}

/// The same for the chat on show, of a project too.
pub fn row_ids(s: &State) -> Vec<String> {
    let project = matches!(s.route, Route::Project(_)) && crate::app::conversation_on_show(s).is_none();
    if project { super::chat::row_ids(s) } else { thread_row_ids(s) }
}

/// `.thread-scroll` pinned to the newest entry, with the composer dock floating over its foot.
fn main(s: &State, p: &Palette, placeholder: &str, split: bool) -> El {
    let right = s.right;
    let read_only = crate::reviews::read_only(s);
    let title_of = |id: &str| s.data.threads.iter().find(|thread| thread.id == id).map(|thread| thread.title.as_str());
    let all = shown(&s.answer, &s.data.entries);
    let runs = if read_only { runs_here(s) } else { Vec::new() };
    let (run, part) = crate::reviews::pick_run(&runs, s.data.entries.len(), s.run.as_ref());
    // The chat shows a run that ended, also while a newer one works.
    let past = run + 1 < runs.len();
    // The text that is written now can still be held back at the end.
    let shown = all.part(part.start.max(s.data.part.skip)..part.end);
    let entries = shown.entries;
    let live = writing(&s.answer, &s.data.entries).filter(|_| !past);
    let results = results_of(entries);
    let facts = step_facts(s, entries);
    let asks = Asks::of(if read_only { entries } else { all.entries });
    let reacted = reactions::by_id(entries);
    let reactions_of = |id: &str| reacted.get(id).copied().unwrap_or_default();
    let (waits, mut blocks) = parted(all, shown, s.data.part.skip, &asks);
    let unsent = crate::first::unsent(s);
    let working = !past
        && (crate::first::waits(s)
            || s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working));
    let at_rest = !working && s.data.thread.as_ref().is_some_and(|thread| thread.state != ThreadState::Resolved);
    let last_reply = blocks.iter().rposition(|(_, block)| matches!(block, Block::Agent(..)));
    let times: std::collections::HashMap<&str, f64> =
        entries.iter().map(|entry| (steady_id(entry), entry_at(entry))).collect();
    let at_of = |id: &str| times.get(id).copied().unwrap_or_default();
    // What the line under the transcript says, for the whole turn (`activityOf`).
    let activity = match blocks.last() {
        _ if s.data.making.is_some() => crate::web::MAKING,
        _ if live.is_some() => "Writing",
        Some((_, Block::Steps(calls))) => {
            steps_live(calls.iter().rev().find(|call| !results.contains_key(call.call_id)).map(|call| call.name))
        }
        _ => steps_live(None),
    };
    // That line says that the agent thinks: a block with no step yet adds nothing.
    if working && matches!(blocks.last(), Some((_, Block::Steps(calls))) if calls.is_empty()) {
        blocks.pop();
    }
    let last = blocks.len();
    // Until all of the thread is here, a question that has an answer looks open.
    blocks.extend(waits.into_iter().filter(|_| s.settled));
    let kinds: Vec<Turn> = (blocks.iter().enumerate())
        .map(|(index, (_, block))| match block {
            Block::User(..) | Block::Said(..) => Turn::User,
            Block::Steps(_) => Turn::Steps,
            // Text between two steps of one turn: its tools float, so they take no room in the turn.
            Block::Agent(..) => match blocks.get(index + 1) {
                Some((_, Block::User(..) | Block::Said(..))) => Turn::Answer,
                Some((_, Block::Ask(card))) if asks.answered(card).is_some() => Turn::Answer,
                _ if last_reply == Some(index) && !working => Turn::Answer,
                _ => Turn::Text,
            },
            _ => Turn::Other,
        })
        .collect();
    let look = kept::look(s, p);
    let ends = place::ends(&s.data, blocks.iter().map(|(id, _)| *id));
    let transcript = blocks.into_iter().enumerate().map(|(index, (id, block))| {
        // Pictures come later, the answer in progress grows, and other blocks are few.
        let keeps = match &block {
            Block::User(_, files, ..) => files.is_empty() && s.editing.as_ref().is_none_or(|(edited, _)| edited != id),
            Block::Agent(_, files) => files.is_empty() && live != Some(id),
            Block::Steps(_) | Block::Message { .. } => true,
            _ => false,
        };
        let newest = last_reply == Some(index) && !working;
        let version = keeps.then(|| {
            hash_of(|mut state| {
                (look, read_only, id, at_of(id).to_bits(), Seen(reactions_of(id))).hash(&mut state);
                match &block {
                    Block::User(text, _, forwarded, relayed, reply_to, comments) => {
                        let origin = origin_of(*relayed, text).and_then(|origin| origin.thread);
                        let opens = [s.step_open(&format!("brief-{id}")), s.step_open(&format!("forwarded-{id}"))];
                        (1, text, relayed, origin.map(|(id, _)| title_now(s, id)), opens, unsent).hash(&mut state);
                        (Seen(forwarded), Seen(reply_to), Seen(comments)).hash(&mut state);
                    }
                    Block::Agent(text, _) => (2, text, newest, kinds[index] == Turn::Text).hash(&mut state),
                    Block::Steps(calls) => {
                        3.hash(&mut state);
                        steps::version(s, id, calls, &facts, state);
                    }
                    Block::Message { incoming, thread_id, title, text, project } => {
                        let title = title_of(thread_id).unwrap_or(title);
                        (4, incoming, thread_id, title, text, Seen(project)).hash(&mut state);
                    }
                    _ => {}
                }
            })
        });
        let key = s.at(id);
        // The time and the buttons under a message are not words of it.
        let speaks = matches!(block, Block::User(..) | Block::Agent(..));
        let words = |view: El| find::mark(s, p, &key, view);
        let build = || match block {
            // Before reviewers were read only, a person could write to one: that is a message like any other.
            Block::User(text, _, _, Some(_), ..) if read_only => words(brief_card(s, p, id, text)),
            Block::User(text, _, _, relayed, ..) if let Some(origin) = origin_of(relayed, text) => {
                let tools = [
                    turn_time(p, at_of(id)),
                    reactions::button(s, p, id, reactions_of(id)),
                    copy_button(s, p, id, origin.text),
                ];
                col()
                    .w_full()
                    .hover_group()
                    .child(words(origin_card(s, p, &origin)))
                    .children(reactions::chips(s, p, id, reactions_of(id)).map(|chips| chips.self_end()))
                    .child(turn_tools(false, tools).mt(0.0).pin(None, None, Some(0.0), Some(-28.0)))
            }
            Block::User(text, attachments, forwarded, _, reply_to, comments) => {
                match s.editing.as_ref().filter(|(edited, _)| edited == id) {
                    Some((_, draft)) => row().w_full().justify_end().child(edit_box(s, p, draft)),
                    None => {
                        let edit = tool_button(p, &icons::PEN, "Edit").key(format!("edit-{id}")).on_press({
                            let (id, text) = (id.to_owned(), text.to_owned());
                            move |s: &mut State, tx: &mut Tx| {
                                s.editing = Some((id.clone(), rune::TextEdit::new(text.clone())));
                                s.edit_keeps_files = false;
                                tx.focus(s.at("turn-edit"), false);
                            }
                        });
                        col()
                            .w_full()
                            .items_end()
                            .hover_group()
                            .child(words(user_message(s, p, text, attachments, reply_to, comments)))
                            .children(forwarded.map(|forwarded| forwarded_line(s, p, id, forwarded)))
                            .children(reactions::chips(s, p, id, reactions_of(id)))
                            .children((!unsent).then(|| {
                                // In the space below the bubble, out of the flow.
                                turn_tools(
                                    false,
                                    [
                                        Some(turn_time(p, at_of(id))),
                                        (!read_only).then(|| reactions::button(s, p, id, reactions_of(id))),
                                        Some(copy_button(s, p, id, text)),
                                        (!read_only).then_some(edit),
                                    ]
                                    .into_iter()
                                    .flatten(),
                                )
                                .mt(0.0)
                                .pin(None, None, Some(0.0), Some(-28.0))
                            }))
                    }
                }
            }
            Block::Agent(text, attachments) => {
                let again = (newest && !read_only)
                    .then(|| tool_button(p, &icons::RELOAD, "Retry").key("retry").on_press(retry));
                let branch = tool_button(p, &icons::FORK, "Fork from here").key(format!("fork-{id}")).on_press({
                    let id = id.to_owned();
                    move |s: &mut State| fork(s, Some(id.clone()))
                });
                let writing = live == Some(id);
                let tools = [
                    (!read_only).then(|| reactions::button(s, p, id, reactions_of(id))),
                    Some(copy_button(s, p, id, text)),
                    again,
                    (!read_only).then_some(branch),
                    Some(turn_time(p, at_of(id))),
                ];
                let tools = turn_tools(newest, tools.into_iter().flatten());
                let tools = if kinds[index] == Turn::Text {
                    elevate(tools.h(32.0).mt(0.0).px(2.0).radius(tokens::RADIUS_CONTROL).fill(p.raised.c()), p.control)
                        .pin(None, Some(-30.0), Some(0.0), None)
                } else {
                    tools.ml(-6.0)
                };
                let body = col()
                    .w_full()
                    .child(if writing { live_prose(text, p) } else { message_prose(s, text, p) })
                    .children(shared_files(s, p, attachments));
                col()
                    .w_full()
                    .hover_group()
                    .child(words(body))
                    .children(reactions::chips(s, p, id, reactions_of(id)))
                    .child(tools)
            }
            Block::Steps(calls) => steps::view(s, p, id, &calls, &facts),
            Block::Card { card, at, input } => cards::view(s, p, id, &card, at, input),
            Block::Message { incoming, thread_id, title, text, project } => {
                let meta = sans(tokens::TYPE_META, 18.75, 400.0);
                let routed = row().shrink().border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).child(
                    label(title_of(thread_id).unwrap_or(title), sans(tokens::TYPE_META, 18.75, 500.0), p.ink.c())
                        .truncate(),
                );
                col()
                    .w_full()
                    .py(14.0)
                    .px(18.0)
                    .gap(6.0)
                    .radius(tokens::RADIUS_CARD)
                    .fill(p.sunken.c())
                    .border(1.0, p.line.c())
                    .child(
                        row()
                            .w_full()
                            .gap(6.0)
                            .items_center()
                            .child(icon(
                                if incoming { &icons::BACK_W2 } else { &icons::ARROW_RIGHT_W2 },
                                14.0,
                                p.ink3.c(),
                            ))
                            .child(label(if incoming { "From" } else { "To" }, meta, p.ink3.c()))
                            .child(match project {
                                Some(project) => {
                                    let key = s.at(&format!("project-of-{id}"));
                                    project_link(p, key, project, tokens::TYPE_META, 18.75).shrink()
                                }
                                None => link(
                                    routed,
                                    Route::Thread(
                                        s.route.project_id().unwrap_or_default().to_owned(),
                                        thread_id.to_owned(),
                                    ),
                                ),
                            }),
                    )
                    .child(message_prose(s, text, p))
            }
            Block::Tab { artifact_id, change } => super::page::tab_card(s, p, id, artifact_id, change, false),
            Block::Artifact { artifact_id, title, version, is_document } => {
                let open = artifact_id.to_owned();
                super::page::saved_card(p, id, title, version, is_document)
                    .on_press(move |s: &mut State| crate::page::show_listed(s, open.clone()))
            }
            Block::Input(request) => mcp_input::view(s, p, request),
            Block::App { app_id, server, tool } => app_card(s, p, app_id, server, tool),
            Block::Notice(notice) => super::notice::view(s, p, id, notice, index + 1 == last && at_rest),
            Block::Ask(entry) => ask::view(s, p, &asks, entry),
            Block::Said(of, text) => ask::said_view(s, p, of, text),
        };
        let build = || if speaks { build() } else { words(build()) };
        let view = match version {
            Some(version) => find::kept(s, key.clone(), version, build),
            None => build().key(key.clone()),
        };
        (id.to_owned(), view)
    });

    let activity = (working && (s.settled || crate::first::waits(s))).then(|| activity_line(s, p, activity));
    let loading = loading_line(s, p).filter(|_| !past);
    let banner = waiting_banner(s, p).filter(|_| !past && s.settled);
    let sending = sending_messages(s, p);
    let ahead = kinds.len()
        + usize::from(activity.is_some())
        + usize::from(loading.is_some())
        + waiting_messages(s, p).len()
        + usize::from(banner.is_some());
    let own_part = |(id, view): (String, El)| {
        let view = find::mark(s, p, &id, view);
        (id, view)
    };
    // The gaps of `.transcript`. Here each row has its gap in its own height: the stack glides
    // heights as rows grow, come and go, and a gap would jump.
    let rows = transcript
        .chain(activity.map(|line| ("activity".to_owned(), line)))
        .chain(loading.map(|line| ("loading".to_owned(), line)))
        .chain(waiting_messages(s, p).into_iter().map(own_part))
        // Under the last message, where the person looks for the answer.
        .chain(banner.map(|banner| ("banner".to_owned(), banner)))
        .chain(sending.into_iter().map(own_part))
        .enumerate()
        .map(|(index, (id, row))| {
            // After the last block: what goes on, what waits, and what is on its way.
            let rest = if index < ahead { Turn::Other } else { Turn::User };
            let kind = |index: usize| kinds.get(index).copied().unwrap_or(rest);
            let above = if index == 0 { 0.0 } else { gap(kind(index - 1), kind(index)) };
            let end = ends.get(index).filter(|_| !read_only).map(|end| place::end_mark(s, *end, FOOT));
            col().key(s.at(&format!("row-{id}"))).w_full().pt(above).child(row).children(end)
        });
    let column = col()
        .key(if s.data.entries.is_empty() { "transcript-empty" } else { "transcript" })
        .w_full()
        .max_w(tokens::READING_WIDTH)
        .children(older_line(s, p).map(|line| line.mb(16.0)))
        .children(rows);
    // A thread that opens shows its newest text at once; what comes after that glides in.
    let column = if s.opening.is_done() { column.growth(GrowthSpec::default()) } else { column };

    // `.transcript`: at most the reading width, centred in a wide sheet.
    let scroll = place::watched(s, col())
        .key(s.at(&if past { format!("thread-scroll-{}", runs[run].id) } else { "thread-scroll".into() }))
        .w_full()
        .h_full()
        .items_center()
        .pt(36.0)
        .px(if split { 24.0 } else { 40.0 })
        .pb(FOOT)
        .scroll(ScrollSpec { stick_bottom: true })
        .on_far_from_bottom(120.0, move |s: &mut State, far| s.side(right).set_far_up(far))
        .child(column);
    let foot = if read_only { super::reviews::reviewer_bar(s, p) } else { composer(s, p, placeholder) };
    let dock = dock(p, split, over_composer(s, p), foot);
    let bar = read_only.then(|| run_bar(s, p, &runs, runs.get(run), past)).flatten();
    let scroll = row().w_full().grow(1.0).min_h(0.0).child(scroll).children(super::find::bar(s, p, 12.0));
    col().grow(1.0).min_w(0.0).h_full().children(bar).child(scroll).child(dock)
}

/// The runs in the chat of the reviewer on show.
fn runs_here(s: &State) -> Vec<ChatRun> {
    let read = crate::app::thread_on_show(s).and_then(|id| crate::reviews::read_by(&s.data.reviews, &id));
    let made: Vec<_> = crate::reviews::subject(s)
        .filter(|thread| thread.kind == ThreadKind::Worker)
        .map(|thread| changes::of(thread).iter().chain(changes::earlier_of(thread)).cloned().collect())
        .unwrap_or_default();
    crate::reviews::chat_runs(&s.data.entries, read, &made, s.now)
}

/// Which review agent is on show, and the way to the others.
fn reviewer_pick(s: &State, p: &Palette) -> Option<El> {
    let reviews = reviewers_of(s);
    let shown = crate::app::thread_on_show(s)?;
    let here = reviews.iter().find(|review| review.reviewer_id == shown).filter(|_| reviews.len() > 1)?;
    let right = s.right;
    let name = reviewer_name(s, here);
    // As wide as the name: the room is for the run.
    let width = (name.chars().count() as f32 * 7.5 + 52.0).min(240.0);
    let pick = super::general::select_box(p, &name).key(s.at("reviewer-pick")).label("Review agent to show");
    Some(pick.w(width).on_press(move |s: &mut State, tx: &mut Tx| {
        let Some(now) = crate::app::thread_on_show(s) else { return };
        let Some(project_id) = s.route.project_id().map(str::to_owned) else { return };
        let rows: Vec<(String, String)> =
            reviewers_of(s).into_iter().map(|review| (review.reviewer_id.clone(), reviewer_name(s, review))).collect();
        let anchor = s.at("reviewer-pick");
        let shown = now.clone();
        crate::select::open(s, tx, anchor, crate::select::Options::new(rows, now), move |s: &mut State, id| {
            if id != shown {
                crate::beside::step(s, right, project_id.clone(), id.to_owned());
            }
        });
    }))
}

/// `.run-bar`: over a reviewer's chat, which reviewer and which of its runs is on show, and the way to
/// the others.
fn run_bar(s: &State, p: &Palette, runs: &[ChatRun], run: Option<&ChatRun>, past: bool) -> Option<El> {
    let reviewer = reviewer_pick(s, p);
    if reviewer.is_none() && run.is_none() {
        return None;
    }
    let name = run.map(|run| {
        if runs.len() < 2 {
            label(&run.name, sans(14.0, 21.0, 400.0), p.ink.c()).shrink().min_w(0.0).truncate()
        } else {
            super::general::select_box(p, &run.name)
                .key(s.at("run-pick"))
                .label("Run to show")
                .max_w(420.0)
                .shrink()
                .min_w(0.0)
                .on_press(|s: &mut State, tx: &mut Tx| {
                    let runs = runs_here(s);
                    let (at, _) = crate::reviews::pick_run(&runs, s.data.entries.len(), s.run.as_ref());
                    let Some(now) = runs.get(at).map(|run| run.id.clone()) else { return };
                    let newest = runs.last().map(|run| run.id.clone());
                    let rows = runs.into_iter().rev().map(|run| (run.id, run.name));
                    let anchor = s.at("run-pick");
                    crate::select::open(
                        s,
                        tx,
                        anchor,
                        crate::select::Options::new(rows, now),
                        move |s: &mut State, id| {
                            // The newest one stays the newest when the next run starts.
                            s.run = (newest.as_deref() != Some(id)).then(|| RunAt::Entry(id.to_owned()));
                        },
                    );
                })
        }
    });
    let back = past
        .then(|| quiet_button(p, "Go to the newest").key(s.at("run-newest")).on_press(|s: &mut State| s.run = None));
    let when =
        run.map(|run| label(format!("{} ago", ago(run.at, s.now)), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
    let bar = row()
        .w_full()
        .min_h(54.0)
        .py(8.0)
        .px(14.0)
        .gap(12.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .children(reviewer)
        .children(name)
        .children(when)
        .child(el().grow(1.0))
        .children(back);
    Some(bar)
}

/// `.composer-dock`: the message box over the foot of the transcript, which runs down to the box
/// and fades out just above it. The cards and chips in `over` float on the transcript.
pub fn dock(p: &Palette, split: bool, over: Vec<El>, composer: El) -> El {
    let side = if split { 20.0 } else { 40.0 };
    let line = || col().w_full().px(side).items_center();
    let column = || col().w_full().max_w(tokens::COMPOSER_WIDTH);
    let fade = el().h(24.0).linear_gradient(std::f32::consts::PI, [(0.0, p.sheet_clear.c()), (1.0, p.sheet.c())]).pin(
        Some(0.0),
        None,
        Some(0.0),
        Some(0.0),
    );
    col()
        .pin(Some(0.0), None, Some(0.0), Some(0.0))
        .child(line().child(column().children(over)))
        // Takes no room, and stands behind the cards and chips.
        .child(el().w_full().h(0.0).paint_order(-1).child(fade))
        .child(line().pb(10.0).fill(p.sheet.c()).child(column().child(composer)))
}

/// Why the thread waits, as Markdown. What the agent's last message says is not said again
/// (`waitingWords`).
fn waiting_words<'a>(reason: &'a str, missing: bool, entries: &[Entry]) -> &'a str {
    let said = entries.iter().rev().find_map(|entry| match entry {
        Entry::Assistant { text, .. } if !text.trim().is_empty() => Some(text.trim()),
        _ => None,
    });
    match said {
        Some(said) if reason.trim() == said => "Answer the message above to go on.",
        Some(said) if missing && reason.trim().ends_with(said) => {
            "The agent ended its turn with no report. Check its message above to see if the work is done."
        }
        _ => reason,
    }
}

/// `.banner`: why the thread waits on you, with Sign in again when a credential expired.
fn waiting_banner(s: &State, p: &Palette) -> Option<El> {
    let thread = s.data.thread.as_ref().filter(|thread| thread.state == ThreadState::WaitingOnYou)?;
    // The error at the end of the chat says it already.
    if super::notice::ends_with_fault(&s.data.entries) {
        return None;
    }
    // The card in the chat asks already.
    if thread.ask.is_some() {
        return None;
    }
    let missing = thread.report.as_ref().is_some_and(|report| report.missing == Some(true));
    let words = waiting_words(thread.waiting_reason.as_deref()?, missing, &s.data.entries);
    let title = label("Waiting on you", sans(tokens::TYPE_UI, 21.0, 600.0), p.ink.c());
    let glyph = state_glyph(ThreadState::WaitingOnYou, thread.reauth_url.is_some(), p, p.ink2.c());
    let mut banner = row()
        .w_full()
        .py(12.0)
        .px(14.0)
        .gap(10.0)
        .items_start()
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(row().h(21.0).items_center().child(glyph))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(title).child(prose_sized(words, p, tokens::TYPE_UI)));
    if let Some(url) = thread.reauth_url.clone() {
        banner = banner.child(
            button(p, "Sign in again", false, 32.0)
                .key("banner-sign-in")
                .on_press(move |s: &mut State| super::accounts::sign_in_again(s, &url)),
        );
    }
    Some(banner.key("waiting-banner"))
}

/// Edits the last owner message in its place; false when there is none.
pub fn start_edit(s: &mut State, tx: &mut Tx) -> bool {
    // The project chat has no edit in place.
    if !matches!(s.route, Route::Thread(..)) && crate::app::conversation_on_show(s).is_none() {
        return false;
    }
    let last = s.data.entries.iter().rev().find_map(|entry| match entry {
        // An agent's task is not the person's to edit.
        Entry::User { id, text, relayed, .. } if origin_of(relayed.as_deref(), text).is_none() => {
            Some((id.clone(), rune::TextEdit::new(text.clone())))
        }
        _ => None,
    });
    s.editing = last;
    s.edit_keeps_files = false;
    tx.focus(s.at("turn-edit"), false);
    s.editing.is_some()
}

/// `briefCard`: the task that Farstep gives a reviewer, one line that opens to the whole text.
fn brief_card(s: &State, p: &Palette, id: &str, text: &str) -> El {
    let brief = crate::reviews::brief_of(text);
    let key = format!("brief-{id}");
    let open = s.step_open(&key);
    let toggle = (!brief.parts.is_empty()).then(|| {
        row()
            .min_h(28.0)
            .gap(6.0)
            .items_center()
            .child(label("Show the full task", sans(14.0, 21.0, 400.0), p.ink3.c()))
            .child(steps::chevron(p, open))
            .key(key.clone())
            .on_press(steps::toggle(key))
    });
    let parts = brief.parts.iter().filter(|_| open).map(|part| {
        let heading = part.heading.map(|heading| {
            el().pb(6.0).child(label(heading, sans(tokens::TYPE_PROSE, 24.025, 600.0), p.ink.c()).wraps())
        });
        col().w_full().pt(12.0).children(heading).child(message_prose(s, &part.text, p))
    });
    col()
        .w_full()
        .py(14.0)
        .px(18.0)
        .gap(6.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label("Task from Farstep", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .child(label(brief.title, sans(tokens::TYPE_PROSE, 24.025, 400.0), p.ink.c()).wraps().w_full().selectable(true))
        .children(toggle)
        .children(parts)
}

/// `Origin` in the contract: a task that another agent gave to this thread.
struct Origin<'a> {
    /// The id and the title of its thread; none for the project chat and for an outside agent.
    thread: Option<(&'a str, &'a str)>,
    /// The name of the outside agent that wrote it.
    outside: Option<&'a str>,
    /// The task, without the line that says who gives it.
    text: &'a str,
}

/// `originOf`: which agent gave this task. None for a person's words and for what Farstep writes.
fn origin_of<'a>(relayed: Option<&str>, text: &'a str) -> Option<Origin<'a>> {
    if relayed? == "route" {
        return Some(Origin { thread: None, outside: None, text });
    }
    if relayed? == "outside" {
        let (name, rest) = text.strip_prefix("Message from the outside agent \"")?.split_once('"')?;
        let (_, said) = rest.split_once("\n\n")?;
        return Some(Origin { thread: None, outside: Some(name), text: said });
    }
    let (title, rest) = text.strip_prefix("Task from the thread \"")?.split_once("\" (id thr_")?;
    let (number, task) = rest.split_once("):\n\n")?;
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let start = text.len() - rest.len() - "thr_".len();
    Some(Origin { thread: Some((&text[start..start + "thr_".len() + number.len()], title)), outside: None, text: task })
}

/// Who started this thread (`starterOf`): the id of the thread whose agent did, with the title that
/// it has now, or no id and the name of an outside agent.
fn starter_of(s: &State) -> Option<(Option<&str>, &str)> {
    let origin = s.data.entries.iter().find_map(|entry| match entry {
        Entry::User { text, relayed, .. } => Some(origin_of(relayed.as_deref(), text)),
        _ => None,
    })??;
    match origin.thread {
        Some((id, title)) => Some((Some(id), title_now(s, id).unwrap_or(title))),
        None => origin.outside.map(|name| (None, name)),
    }
}

fn title_now<'a>(s: &'a State, id: &str) -> Option<&'a str> {
    s.data.threads.iter().find(|thread| thread.id == id).map(|thread| thread.title.as_str())
}

/// `.thread-origin`: a card that starts with where the task is from.
fn origin_card(s: &State, p: &Palette, origin: &Origin<'_>) -> El {
    let project = s.route.project_id().unwrap_or_default().to_owned();
    let (says, title, route) = match origin.thread {
        Some((id, title)) => {
            ("Started by the agent in", title_now(s, id).unwrap_or(title), Route::Thread(project, id.to_owned()))
        }
        None => ("From the agent in", "the project chat", Route::Project(project)),
    };
    let says = origin.outside.map_or(says.to_owned(), |name| format!("From {name}, an agent outside Farstep"));
    let from = el()
        .shrink()
        .min_w(0.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(label(title, sans(tokens::TYPE_UI, 20.25, 500.0), p.ink.c()).shrink().truncate());
    let head = row()
        .w_full()
        .pb(12.0)
        .gap(8.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(icon(if origin.outside.is_some() { &icons::PLUG_W2 } else { &icons::FORK_W2 }, 16.0, p.ink2.c()))
        .child(
            row()
                .shrink()
                .min_w(0.0)
                .gap(4.0)
                .child(label(says, sans(tokens::TYPE_UI, 20.25, 400.0), p.ink2.c()).truncate())
                .children(origin.outside.is_none().then(|| link(from, route).key("origin"))),
        );
    col()
        .w_full()
        .py(14.0)
        .px(18.0)
        .gap(12.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(head)
        .child(message_prose(s, origin.text, p))
}

/// `.msg-forwarded`: under a message that the project chat passed on. It opens to the chat's note.
fn forwarded_line(s: &State, p: &Palette, id: &str, forwarded: &Forwarded) -> El {
    let from = label("Forwarded from project chat", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
    if forwarded.note.is_empty() {
        return from.mt(6.0);
    }
    let key = format!("forwarded-{id}");
    let open = s.step_open(&key);
    let note = open
        .then(|| prose_sized(&forwarded.note, &Palette { prose: p.ink2, ..*p }, tokens::TYPE_META).shrink().min_w(0.0));
    col()
        .mt(6.0)
        .gap(4.0)
        .items_end()
        .child(
            row()
                .gap(6.0)
                .items_center()
                .child(from)
                .child(steps::chevron(p, open))
                .key(key.clone())
                .on_press(steps::toggle(key)),
        )
        .children(note.map(|note| row().max_w(480.0).justify_end().child(note)))
}

/// `.rail` for a worker: who started the thread and where it runs.
fn rail(s: &State, p: &Palette, project: &str, thread: &ThreadSummary) -> El {
    let fact = |key: &str, value: String| {
        row()
            .py(8.0)
            .gap(12.0)
            .justify_between()
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .border_layout()
            .child(label(key, sans(13.0, 19.5, 400.0), p.ink3.c()))
            .child(label(value, sans(13.0, 19.5, 400.0), p.ink.c()).shrink().truncate())
    };
    let none = if s.data.loaded { "Not chosen yet" } else { "Loading" };
    let runs_on = thread.model.as_ref().or(crate::app::inherited_model(s));
    let model = runs_on.map(|choice| model_name(&choice.model)).unwrap_or_else(|| none.into());
    let credential = runs_on
        .and_then(|choice| s.data.credentials.iter().find(|credential| credential.id == choice.credential_id))
        .map(|credential| provider_name(credential.provider).to_owned())
        .unwrap_or_else(|| none.into());
    // A reviewer has no branch of its own and sends no report.
    let own = thread.kind == ThreadKind::Worker;
    let facts = col()
        .child(el().mb(6.0).child(label("Thread", sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c())))
        .child(match starter_of(s).filter(|_| own) {
            Some((None, name)) => fact("Started by", name.to_owned()),
            Some((Some(id), title)) => link(
                fact("Started by", title.to_owned()),
                Route::Thread(s.route.project_id().unwrap_or_default().to_owned(), id.to_owned()),
            )
            .key("started-by"),
            None => fact("Started by", project.to_owned()),
        })
        .child(fact("Model", model))
        .child(fact("Credential", credential))
        .children(
            (own && crate::review::on_branch(s, thread))
                .then(|| fact("Branch", thread.branch.clone().unwrap_or_default())),
        )
        .child(match &thread.folder {
            Some(folder) => fact("Folder", format!("{} on {}", folder.name, folder.mac)),
            None => fact(
                "Container",
                match thread.state {
                    _ if !crate::app::state_known(s, thread) => "Loading".into(),
                    ThreadState::Working => "Running".into(),
                    _ if crate::reviews::takes_messages(thread) => "Asleep, resumes on reply".into(),
                    _ => "Asleep".into(),
                },
            ),
        })
        .children(own.then(|| {
            let sent = match thread.report {
                None => "Not sent yet".into(),
                Some(_) => format!("Sent {} ago", ago(thread.updated_at.0, s.now)),
            };
            fact("Report", sent)
        }));
    let mut panel = col()
        .w(tokens::RAIL_WIDTH)
        .h_full()
        .pt(20.0)
        .pl(21.0)
        .pr(20.0)
        .gap(22.0)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c());
    // Before there is a pull request, the pushed branch can be reviewed.
    let open = changes::of(thread).is_empty().then(|| super::review::opener_of_branch(s, p, thread)).flatten();
    panel = panel.children(open.map(|open| row().w_full().child(open)));
    panel.key("rail").scroll(ScrollSpec { stick_bottom: false }).child(facts)
}
