//! One worker thread (`ThreadPage.ts` for a worker): its transcript as blocks, the reply
//! composer, and the rail with the pull request card and the thread's facts.

use rune::{El, GrowthSpec, PopupItem, PopupMenu, ScrollSpec, Tx, col, el, row, text_input};

use super::cards;
use super::composer::{almost_full, composer};
use super::look::project_icon;
use super::mcp_input;
use super::notice::Notice;
use super::parts::{
    activity_line, button, clock_time, copy_button, elevate, icon, icon_button, label, link, quiet_button,
    shared_files, tool_button, user_message, waiting_messages,
};
use super::prose::{live_prose, message_prose, prose};
use super::reactions;
use super::reviews;
use super::steps::{self, Call, Results};
use super::tasks::over_composer;
use crate::app::answer_approval;
use crate::app::{Route, State, ago, delete_thread, fork, model_name, provider_name, rename_thread, star_thread};
use crate::app::{entry_at, open_share, resolve_thread, retry, submit_deny, submit_edit};
use crate::beside::on_side;
use crate::card::{Card, card_of, is_card_tool};
use crate::changes;
use crate::generated::color::{Rgba, Shadow};
use crate::generated::contract::Forwarded;
use crate::generated::contract::{
    ArtifactTabChange, Attachment, CheckState, Entry, EntryMessageDirection, PullRequestCheck, ThreadChange,
    ThreadKind, ThreadState, ThreadSummary,
};
use crate::generated::contract::{EntryApprovalDoneDecision, EntryMcpInputDoneAction};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::is_chat;
use crate::mcp_input::choose;
use crate::reveal::{shown, steady_id, writing};
use crate::theme::{mono, sans};
use crate::web::steps_live;

/// The transcript as the web app groups it (`blocksOf`).
enum Block<'a> {
    User(&'a str, &'a [Attachment], Option<&'a Forwarded>),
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
    /// An agent asked to run a tool, and the answer when there is one.
    Approval {
        approval_id: &'a str,
        tool: &'a str,
        input: &'a str,
        /// Why auto mode stopped the call; none when a rule asked.
        reason: Option<&'a str>,
        done: Option<EntryApprovalDoneDecision>,
    },
    /// The agent's own question to the owner (`ask_owner`), with choices to press.
    Question {
        input_id: &'a str,
        text: &'a str,
        choices: Vec<String>,
        done: Option<EntryMcpInputDoneAction>,
    },
}

/// The choices of a question: the `enum` of its one field. None: the owner writes the answer.
fn choices_of(schema: Option<&str>) -> Vec<String> {
    schema
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .and_then(|form| form.pointer("/properties/answer/enum").cloned())
        .and_then(|list| serde_json::from_value(list).ok())
        .unwrap_or_default()
}

/// Each block with the id of the entry that starts it, which keys it in the view.
fn blocks_of(entries: &[Entry]) -> Vec<(&str, Block<'_>)> {
    let mut blocks: Vec<(&str, Block<'_>)> = Vec::new();
    let decided: std::collections::HashMap<&str, EntryApprovalDoneDecision> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::ApprovalDone { approval_id, decision, .. } => Some((approval_id.as_str(), *decision)),
            _ => None,
        })
        .collect();
    let answered: std::collections::HashMap<&str, EntryMcpInputDoneAction> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::McpInputDone { input_id, action, .. } => Some((input_id.as_str(), *action)),
            _ => None,
        })
        .collect();
    let results = results_of(entries);
    let read_at: std::collections::HashMap<&str, f64> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::ToolResult { call_id, .. } => Some((call_id.as_str(), entry_at(entry))),
            _ => None,
        })
        .collect();
    for entry in entries {
        let id = steady_id(entry);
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
            Entry::User { text, attachments, forwarded, .. } => {
                blocks.push((id, Block::User(text, attachments.as_deref().unwrap_or(&[]), forwarded.as_ref())))
            }
            Entry::Assistant { text, attachments, .. } => {
                blocks.push((id, Block::Agent(text, attachments.as_deref().unwrap_or(&[]))))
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
            Entry::Message { direction, thread_id, title, text, .. } => blocks.push((
                id,
                Block::Message { incoming: *direction == EntryMessageDirection::In, thread_id, title, text },
            )),
            Entry::Artifact { artifact_id, tab: Some(change), .. } => {
                blocks.push((id, Block::Tab { artifact_id, change }));
            }
            Entry::Artifact { artifact_id, title, version, .. } => {
                blocks.push((id, Block::Artifact { artifact_id, title, version: version.0 }))
            }
            Entry::McpInput { input_id, tool, requests, .. } if tool == "ask_owner" => {
                let Some(request) = requests.first() else { continue };
                blocks.push((
                    id,
                    Block::Question {
                        input_id,
                        text: &request.message,
                        choices: choices_of(request.schema.as_deref()),
                        done: answered.get(input_id.as_str()).copied(),
                    },
                ))
            }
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
            Entry::Approval { approval_id, tool, input, reason, .. } => blocks.push((
                id,
                Block::Approval {
                    approval_id,
                    tool,
                    input,
                    reason: reason.as_deref(),
                    done: decided.get(approval_id.as_str()).copied(),
                },
            )),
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

/// The cards of the transcript on show: the id of each one's block, the card as the agent's
/// tool read it, when, and the input of that call.
pub fn cards_on_show(s: &State) -> Vec<(String, Card, f64, String)> {
    if !matches!(s.route, Route::Thread(..) | Route::Project(_)) {
        return Vec::new();
    }
    blocks_of(&s.data.entries)
        .into_iter()
        .filter_map(|(id, block)| match block {
            Block::Card { card, at, input } => Some((id.to_owned(), *card, at, input.to_owned())),
            _ => None,
        })
        .collect()
}

/// The MCP Apps of the transcript on show, by app id.
pub fn apps_on_show(s: &State) -> Vec<String> {
    s.data
        .entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::McpApp { app_id, .. } => Some(app_id.clone()),
            _ => None,
        })
        .collect()
}

/// `McpAppFrame`: the App's page under a line that says whose it is.
fn app_card(s: &State, p: &Palette, app_id: &str, server: &str, tool: &str) -> El {
    let meta = sans(tokens::TYPE_META, tokens::TYPE_META * tokens::TYPE_UI_LEADING, 400.0);
    let line = || el().w_full().h(1.0).fill(p.line.c());
    let wait = |text: &str, color: Rgba| el().px(16.0).py(16.0).child(label(text, sans(14.0, 21.0, 400.0), color.c()));
    let frame = s.apps.get(app_id);
    let body = match frame.map(|frame| (frame, &frame.view)) {
        None | Some((_, None)) => wait("Loading the app", p.ink3),
        Some((_, Some(None))) => wait("The app could not load.", p.danger),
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
        .child(label(says, sans(14.0, 21.0, 500.0), p.ink.c()).wrap().shrink().min_w(0.0));
    let buttons = row()
        .w_full()
        .gap(8.0)
        .child(el().grow(1.0))
        .child(press(quiet_button(p, "Cancel"), "app-cancel", false))
        .child(press(button(p, "Send", true, 32.0), "app-send", true));
    let asked = super::page::asked_text(p, text.to_owned(), sans(14.0, 21.0, 400.0));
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
    let results = results_of(&s.data.entries);
    blocks_of(&s.data.entries)
        .iter()
        .filter_map(|(id, block)| match block {
            Block::Steps(calls) => Some(steps::hosts_on_show(s, id, calls, &results)),
            Block::Card { card, .. } => Some(cards::images_of(s.cards.get(*id).map_or(card, |(fresh, _)| fresh))),
            _ => None,
        })
        .flatten()
        .collect()
}

pub fn state_label(state: ThreadState) -> &'static str {
    match state {
        ThreadState::WaitingOnYou => "Waiting on you",
        ThreadState::ReadyForReview => "Ready for review",
        ThreadState::Working => "Working",
        ThreadState::Landing => "Landing",
        ThreadState::Idle => "Idle",
        ThreadState::Resolved => "Resolved",
    }
}

/// With `split` another chat stands beside this one, and there is no room for the rail.
pub fn view(s: &State, p: &Palette, split: bool, room: f32, title_at: f32) -> El {
    let project = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or("Project");
    let Some(thread) = &s.data.thread else {
        return col().w_full().h_full();
    };
    // The pane of a review takes the place of the rail, and of the chat where both do not fit.
    // So does a page that an agent made.
    let page = s.page.open.as_deref().filter(|_| s.review.is_none() && !split);
    let alone = (s.review.is_some() && split) || ((s.review.is_some() || page.is_some()) && room <= 660.0);
    col().w_full().h_full().child(header(s, p, project, &thread.project_id, thread, title_at)).child(
        row()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .children((!alone).then(|| main(s, p, "Reply to this thread", split)))
            .children(match (&s.review, page) {
                (Some(pane), _) => Some(super::review::view(s, p, pane, super::review::width(room, alone))),
                (None, Some(id)) => Some(super::page::panel(s, p, super::review::width(room, alone), id)),
                (None, None) => (!split).then(|| rail(s, p, project, thread)),
            }),
    )
}

/// A standalone chat (`conversation` in `ThreadPage.ts`): its title, fork
/// and share, then the transcript at reading width with its steps. It has no rail.
pub fn conversation(s: &State, p: &Palette, split: bool, title_at: f32) -> El {
    let name = crate::app::conversation_on_show(s).map(|project| project.name.as_str()).unwrap_or("Chat");
    let head = row()
        .h(56.0)
        .pl(title_at)
        .pr(16.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(label(name, sans(14.0, 21.0, 600.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(el().grow(1.0))
        .child(icon_button(p, &icons::FORK).key("fork-thread").on_press(|s: &mut State| fork(s, None)))
        .child(icon_button(p, &icons::SHARE).key("share-thread").on_press(open_share));
    col().w_full().h_full().child(head).child(row().grow(1.0).min_h(0.0).child(main(s, p, "Reply", split)))
}

/// `.thread-head`: crumb, title, state pill and Resolve.
fn header(s: &State, p: &Palette, project: &str, project_id: &str, thread: &ThreadSummary, title_at: f32) -> El {
    let glyph = match thread.state {
        ThreadState::WaitingOnYou => el().size(6.0, 6.0).radius(tokens::RADIUS_PILL).fill(p.signal.c()),
        ThreadState::ReadyForReview => icon(&icons::READY_W22, 12.0, p.ink2.c()),
        _ => icon(&icons::CLOCK_W22, 12.0, p.ink2.c()),
    };
    let pill_ink = if thread.state == ThreadState::WaitingOnYou { p.signal.c() } else { p.ink2.c() };
    let pill = row()
        .h(24.0)
        .px(9.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(glyph)
        .child(label(state_label(thread.state), sans(tokens::TYPE_META, 18.75, 500.0), pill_ink));
    let right = s.right;
    // The thread beside the page has its Close button there, and no way up to the project.
    let look = s.data.project.as_ref().filter(|project| !is_chat(project));
    let crumb = (!right).then(|| {
        [
            row().pr(10.0).children(look.map(|project| project_icon(p, project, 17.0))),
            link(label(project, sans(13.0, 19.5, 400.0), p.ink3.c()), Route::Project(project_id.to_owned())),
            el().w(10.0),
            icon(&icons::FORWARD_W2, 12.0, p.ink3.c()),
            el().w(10.0),
        ]
    });
    let head = row()
        .w_full()
        .h(56.0)
        .pl(title_at)
        .pr(16.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .children(crumb.into_iter().flatten())
        .child(match &s.renaming {
            // `.thread-rename-input`.
            Some(edit) => row()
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
            None => label(&thread.title, sans(14.0, 21.0, 600.0), p.ink.c())
                .shrink()
                .min_w(0.0)
                .truncate()
                .help(&thread.title),
        })
        // Beside another chat the width goes to the title.
        .children((!right).then(|| row().pl(10.0).child(pill)))
        .child(el().grow(1.0));
    let share = icon_button(p, &icons::SHARE).key("share-thread").on_press(open_share);
    // A reviewer's thread belongs to its change: it is not renamed, resolved, forked or deleted by hand.
    if thread.kind == ThreadKind::Reviewer {
        return head.child(share);
    }
    let more = icon_button(p, &icons::MORE).key(s.at("thread-menu")).help("More thread actions").on_press(thread_menu);
    // Beside another chat only the full-page button and the menu stay; the rest is in the menu.
    if right {
        let expand = icon_button(p, &icons::EXPAND).key("beside-expand").help("Open as a full page");
        return head.child(expand.on_press(crate::beside::expand)).child(el().w(10.0)).child(more);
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
}

/// `.thread-menu`: Resolve and Share beside another chat, Fork, Star or Unstar, Rename, and
/// Delete, which asks again before it deletes.
fn thread_menu(s: &mut State, tx: &mut Tx) {
    let thread = s.data.thread.as_ref();
    let starred = thread.and_then(|thread| thread.starred).unwrap_or(false);
    let resolved = thread.is_some_and(|thread| thread.state == ThreadState::Resolved);
    let right = s.right;
    let menu = PopupMenu::new()
        .items(right.then(|| PopupItem::new("resolve", if resolved { "Reopen" } else { "Resolve" })))
        .items([PopupItem::new("fork", "Fork thread")])
        .items(right.then(|| PopupItem::new("share", "Share or export")))
        .items([
            PopupItem::new("star", if starred { "Unstar" } else { "Star" }),
            PopupItem::new("rename", "Rename"),
            PopupItem::new("delete", "Delete"),
        ]);
    let anchor = s.at("thread-menu");
    tx.popup_menu(menu, anchor.clone(), move |s: &mut State, picked, tx| match picked {
        Some("resolve") => on_side(s, right, move |s| resolve_thread(s, !resolved)),
        Some("fork") => on_side(s, right, |s| fork(s, None)),
        Some("share") => on_side(s, right, open_share),
        Some("star") => on_side(s, right, |s| star_thread(s, !starred)),
        Some("rename") => {
            let s = s.side(right);
            let title = s.data.thread.as_ref().map(|thread| thread.title.clone()).unwrap_or_default();
            s.renaming = Some(rune::TextEdit::new(title));
        }
        Some("delete") => {
            let confirm = PopupMenu::new().items([
                PopupItem::new("warn", "Delete this thread and its transcript? This cannot be undone.").enabled(false),
                PopupItem::new("confirm", "Delete thread"),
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
        .w_full()
        .max_h(320.0)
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
                .wrap()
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
    .child(input)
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

/// `.thread-scroll` pinned to the newest entry, with the composer dock floating over its foot.
fn main(s: &State, p: &Palette, placeholder: &str, split: bool) -> El {
    let right = s.right;
    let title_of = |id: &str| s.data.threads.iter().find(|thread| thread.id == id).map(|thread| thread.title.as_str());
    let entries = shown(&s.answer, &s.data.entries);
    let live = writing(&s.answer, &s.data.entries);
    let results = results_of(&entries);
    let reacted = reactions::by_id(&entries);
    let reactions_of = |id: &str| reacted.get(id).copied().unwrap_or_default();
    let mut blocks = blocks_of(&entries);
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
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
    let kinds: Vec<Turn> = (blocks.iter().enumerate())
        .map(|(index, (_, block))| match block {
            Block::User(..) => Turn::User,
            Block::Steps(_) => Turn::Steps,
            // Text between two steps of one turn: its tools float, so they take no room in the turn.
            Block::Agent(..) => match blocks.get(index + 1) {
                Some((_, Block::User(..))) => Turn::Answer,
                _ if last_reply == Some(index) && !working => Turn::Answer,
                _ => Turn::Text,
            },
            _ => Turn::Other,
        })
        .collect();
    let transcript = blocks.into_iter().enumerate().map(|(index, (id, block))| {
        let view = match block {
            Block::User(text, attachments, forwarded) => {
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
                            .child(user_message(s, p, text, attachments))
                            .children(forwarded.map(|forwarded| forwarded_line(p, forwarded)))
                            .children(reactions::chips(s, p, id, reactions_of(id)))
                            .child(
                                // In the space below the bubble, out of the flow.
                                turn_tools(
                                    false,
                                    [
                                        turn_time(p, at_of(id)),
                                        reactions::button(s, p, id, reactions_of(id)),
                                        copy_button(s, p, id, text),
                                        edit,
                                    ],
                                )
                                .mt(0.0)
                                .pin(None, None, Some(0.0), Some(-28.0)),
                            )
                    }
                }
            }
            Block::Agent(text, attachments) => {
                let newest = last_reply == Some(index) && !working;
                let again = newest.then(|| tool_button(p, &icons::RELOAD, "Retry").key("retry").on_press(retry));
                let own = s.data.thread.as_ref().is_none_or(|thread| thread.kind != ThreadKind::Reviewer);
                let branch = tool_button(p, &icons::FORK, "Fork from here").key(format!("fork-{id}")).on_press({
                    let id = id.to_owned();
                    move |s: &mut State| fork(s, Some(id.clone()))
                });
                let writing = live == Some(id);
                let tools = [
                    Some(reactions::button(s, p, id, reactions_of(id))),
                    Some(copy_button(s, p, id, text)),
                    again,
                    own.then_some(branch),
                    Some(turn_time(p, at_of(id))),
                ];
                let tools = turn_tools(newest, tools.into_iter().flatten());
                let tools = if kinds[index] == Turn::Text {
                    elevate(tools.h(32.0).mt(0.0).px(2.0).radius(tokens::RADIUS_CONTROL).fill(p.raised.c()), p.control)
                        .pin(None, Some(-30.0), Some(0.0), None)
                } else {
                    tools.ml(-6.0)
                };
                col()
                    .w_full()
                    .hover_group()
                    .child(if writing { live_prose(text, p) } else { message_prose(s, text, p) })
                    .children(shared_files(s, p, attachments))
                    .children(reactions::chips(s, p, id, reactions_of(id)))
                    .child(tools)
            }
            Block::Steps(calls) => steps::view(s, p, id, &calls, &results),
            Block::Card { card, at, input } => cards::view(s, p, id, &card, at, input),
            Block::Message { incoming, thread_id, title, text } => {
                let meta = sans(tokens::TYPE_META, 18.75, 400.0);
                let routed = el().border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).child(label(
                    title_of(thread_id).unwrap_or(title),
                    sans(tokens::TYPE_META, 18.75, 500.0),
                    p.ink.c(),
                ));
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
                            .gap(6.0)
                            .items_center()
                            .child(icon(
                                if incoming { &icons::BACK_W2 } else { &icons::ARROW_RIGHT_W2 },
                                14.0,
                                p.ink3.c(),
                            ))
                            .child(label(if incoming { "From" } else { "To" }, meta, p.ink3.c()))
                            .child(link(
                                routed,
                                Route::Thread(
                                    s.route.project_id().unwrap_or_default().to_owned(),
                                    thread_id.to_owned(),
                                ),
                            )),
                    )
                    .child(message_prose(s, text, p))
            }
            Block::Tab { artifact_id, change } => super::page::tab_card(s, p, id, artifact_id, change, false),
            Block::Artifact { artifact_id, title, version } => {
                // Only a thread has a place for the page beside its chat.
                let opens = matches!(s.route, Route::Thread(..)) && !s.right && s.beside.is_none();
                let open = artifact_id.to_owned();
                let sub = if version == 1.0 { "Artifact".to_owned() } else { format!("Artifact · version {version}") };
                let card = elevate(
                    row()
                        .w_full()
                        .max_w(460.0)
                        .pt(10.0)
                        .pr(14.0)
                        .pb(10.0)
                        .pl(10.0)
                        .gap(12.0)
                        .items_center()
                        .radius(tokens::RADIUS_CARD)
                        .fill(p.raised.c()),
                    p.group,
                )
                .child(
                    el().size(40.0, 40.0)
                        .center()
                        .radius(tokens::RADIUS_CONTROL)
                        .fill(p.sunken.c())
                        .border(1.0, p.line.c())
                        .child(icon(&icons::ARTIFACT, 18.0, p.ink2.c())),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                        .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())),
                )
                .child(label("Open", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
                if opens {
                    card.key(format!("artifact-{id}"))
                        .on_press(move |s: &mut State| crate::page::show_listed(s, open.clone()))
                } else {
                    card
                }
            }
            Block::Input(request) => mcp_input::view(s, p, request),
            Block::App { app_id, server, tool } => app_card(s, p, app_id, server, tool),
            Block::Notice(notice) => super::notice::view(s, p, id, notice, index + 1 == kinds.len() && at_rest),
            Block::Approval { approval_id, tool, input, reason, done } => {
                let done = done.or_else(|| s.approvals_sent.get(approval_id).copied());
                approval_card(s, p, approval_id, tool, input, reason, done)
            }
            Block::Question { input_id, text, choices, done } => {
                let done = done.or_else(|| s.inputs.get(input_id)?.sent.then_some(EntryMcpInputDoneAction::Accept));
                question_card(s, p, input_id, text, &choices, done)
            }
        };
        (id.to_owned(), view.key(id.to_owned()))
    });

    let activity = working.then(|| activity_line(s, p, activity));
    let banner = waiting_banner(s, p);
    let kinds: Vec<Turn> = banner.iter().map(|_| Turn::Other).chain(kinds.iter().copied()).collect();
    // The gaps of `.transcript`. Here each row has its gap in its own height: the stack glides
    // heights as rows grow, come and go, and a gap would jump.
    let rows = banner
        .map(|banner| ("banner".to_owned(), banner))
        .into_iter()
        .chain(transcript)
        .chain(activity.map(|line| ("activity".to_owned(), line)))
        .chain(waiting_messages(s, p))
        .enumerate()
        .map(|(index, (id, row))| {
            let kind = |index: usize| kinds.get(index).copied().unwrap_or(Turn::Other);
            let above = if index == 0 { 0.0 } else { gap(kind(index - 1), kind(index)) };
            col().key(format!("row-{id}")).w_full().pt(above).child(row)
        });
    let column = col()
        .key(if s.data.entries.is_empty() { "transcript-empty" } else { "transcript" })
        .w_full()
        .max_w(tokens::READING_WIDTH)
        .children(rows);
    // A thread that opens shows its newest text at once; what comes after that glides in.
    let column = if s.opening.is_done() { column.growth(GrowthSpec::default()) } else { column };

    // `.transcript`: at most the reading width, centred in a wide sheet.
    let scroll = col()
        .key(s.at("thread-scroll"))
        .w_full()
        .h_full()
        .items_center()
        .pt(36.0)
        .px(if split { 24.0 } else { 40.0 })
        .pb(if s.data.thread.as_ref().is_some_and(|t| t.pr_url.is_some()) && almost_full(s, p).is_some() {
            220.0
        } else {
            190.0
        })
        .scroll(ScrollSpec { stick_bottom: true })
        .on_far_from_bottom(120.0, move |s: &mut State, far| s.side(right).set_far_up(far))
        .child(column);
    let dock = dock(p, split, over_composer(s, p, false), composer(s, p, placeholder));
    col().grow(1.0).min_w(0.0).h_full().child(scroll).child(dock)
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

/// `.banner`: why the thread waits on you, with Sign in again when a credential expired.
fn waiting_banner(s: &State, p: &Palette) -> Option<El> {
    let thread = s.data.thread.as_ref().filter(|thread| thread.state == ThreadState::WaitingOnYou)?;
    // The error at the end of the chat says it already.
    if super::notice::ends_with_fault(&s.data.entries) {
        return None;
    }
    let reason = thread.waiting_reason.clone()?;
    let mut banner = row()
        .w_full()
        .py(10.0)
        .px(14.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c()))
        .child(label(reason, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0));
    if let Some(url) = thread.reauth_url.clone() {
        banner = banner.child(button(p, "Sign in again", false, 32.0).key("banner-sign-in").on_press(
            move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&url);
            },
        ));
    }
    Some(banner.key("waiting-banner"))
}

/// What a tool call's input shows: a command as is, other JSON pretty, at most 600 characters.
fn input_preview(input: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(input) {
        Ok(serde_json::Value::Object(map)) if map.len() == 1 && map.get("command").is_some_and(|c| c.is_string()) => {
            map["command"].as_str().unwrap_or_default().to_owned()
        }
        Ok(value) => serde_json::to_string_pretty(&value).unwrap_or_default().chars().take(600).collect(),
        Err(_) => input.chars().take(600).collect(),
    }
}

/// The plan of a question from before plan mode was removed.
fn plan_of(input: &str) -> String {
    let plan = serde_json::from_str::<serde_json::Value>(input).ok();
    let text = plan.and_then(|value| value.get("plan")?.as_str().map(str::to_owned));
    text.unwrap_or_else(|| "The plan is in the messages above.".into())
}

/// One answer with the number key that picks it (`choice`).
fn choice(p: &Palette, text: &str, number: &str, primary: bool) -> El {
    let ink = if primary { p.on_ink.c() } else { p.ink3.c() };
    button(p, text, primary, 36.0).gap(8.0).child(label(number, sans(tokens::TYPE_META, 16.0, 400.0), ink).opacity(0.7))
}

/// An answer with no border, for one that should not stand out.
fn quiet_choice(p: &Palette, text: &str, number: &str) -> El {
    row()
        .h(36.0)
        .px(14.0)
        .gap(8.0)
        .center()
        .radius(tokens::RADIUS_BUTTON)
        .hover_fill(p.sunken.c())
        .child(label(text, sans(13.0, 16.0, 500.0), p.ink2.c()))
        .child(label(number, sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c()).opacity(0.7))
}

/// `ApprovalCard`: allow a tool call once, for the chat, or deny it and say what to do instead.
/// A plan shows as text, and its answers start the work or ask for changes.
fn approval_card(
    s: &State,
    p: &Palette,
    approval_id: &str,
    tool: &str,
    input: &str,
    reason: Option<&str>,
    done: Option<EntryApprovalDoneDecision>,
) -> El {
    use EntryApprovalDoneDecision::{Always, Deny, Once};
    let plan = tool == PLAN_KEY;
    let name = TOOL_LABELS.iter().find(|(key, _)| *key == tool).map_or(tool, |(_, text)| text);
    let ink = if done.is_some() { p.ink3.c() } else { p.ink.c() };
    let lock = icon(if plan { &icons::REPORT } else { &icons::LOCK }, 15.0, ink);
    let heading = match (plan, done) {
        (true, None) => "The plan".to_owned(),
        (true, Some(Once)) => "Plan approved".into(),
        (true, Some(Always)) => "Plan approved, edits accepted".into(),
        (true, Some(Deny)) => "Plan: changes asked".into(),
        (false, None) => format!("Allow: {name}?"),
        (false, Some(Once)) => format!("{name}: allowed once"),
        (false, Some(Always)) => format!("{name}: allowed in this chat"),
        (false, Some(Deny)) => format!("{name}: denied"),
    };
    if done.is_some() {
        let head = row().gap(10.0).items_center().child(lock).child(label(heading, sans(14.0, 21.0, 500.0), ink));
        return col()
            .w_full()
            .max_w(640.0)
            .py(10.0)
            .px(14.0)
            .gap(10.0)
            .radius(tokens::RADIUS_CARD)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(head)
            .children(plan.then(|| prose(&plan_of(input), p)));
    }
    let [once, always, deny, hint] = if plan {
        ["Approve", "", "Change the plan", "What to change"]
    } else {
        // A yes to a call that auto mode stopped is for calls like it, not for the whole tool.
        let always = if reason.is_some() { "Allow calls like this" } else { "Allow in this chat" };
        ["Allow once", always, "Deny", "What to do instead (optional)"]
    };
    let asked = if plan {
        col()
            .key(format!("plan-{approval_id}"))
            .w_full()
            .max_h(480.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(prose(&plan_of(input), p))
    } else if let Some(text) = super::merging::grant_asked(tool, input) {
        label(text, sans(14.0, 21.0, 400.0), p.ink.c()).wrap().w_full()
    } else {
        label(input_preview(input), mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c())
            .wrap()
            .selectable(true)
            .w_full()
            .max_h(180.0)
            .py(10.0)
            .px(12.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
    };
    let error = s.approval_error.as_ref().filter(|(id, _)| id == approval_id);
    let right = s.right;
    let mut buttons = row().w_full().pt(4.0).gap(8.0).items_center();
    buttons = buttons.children(error.map(|(_, text)| label(text, sans(13.0, 19.5, 400.0), p.danger.c())));
    buttons = match s.denying.as_ref().filter(|(id, _)| id == approval_id) {
        Some((_, reason)) => buttons
            .child(
                text_input(reason, sans(14.0, 21.0, 400.0))
                    .key(s.at("deny-reason"))
                    .label(hint)
                    .placeholder(hint, p.ink3.c())
                    .color(p.ink.c())
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0)
                    .h(36.0)
                    .py(7.0)
                    .px(12.0)
                    .radius(tokens::RADIUS_BUTTON)
                    .fill(p.sunken.c())
                    .border(1.0, p.line.c())
                    .on_edit(move |s: &mut State| s.side(right).deny_text())
                    .on_submit(move |s: &mut State, _| on_side(s, right, submit_deny)),
            )
            .child(button(p, "Cancel", false, 36.0).key("deny-cancel").on_press(|s: &mut State| s.denying = None))
            .child(button(p, if plan { "Send" } else { "Deny" }, true, 36.0).key("deny-send").on_press(submit_deny)),
        None => {
            let answer = |decision: EntryApprovalDoneDecision| {
                let id = approval_id.to_owned();
                move |s: &mut State| answer_approval(s, &id, decision)
            };
            let id = approval_id.to_owned();
            // Auto mode warns about this call: no button may push the person to a yes.
            let flagged = reason.is_some() && !plan;
            let deny_look = if flagged { choice(p, deny, "3", false) } else { quiet_choice(p, deny, "3") };
            let deny = deny_look
                .key(format!("deny-{approval_id}"))
                .on_press(move |s: &mut State, tx: &mut Tx| start_deny(s, tx, &id));
            let for_chat = has_always(tool).then(|| {
                let look = if flagged { quiet_choice(p, always, "2") } else { choice(p, always, "2", false) };
                look.key(format!("always-{approval_id}")).on_press(answer(Always))
            });
            buttons
                .child(el().grow(1.0))
                .child(deny)
                .children(for_chat)
                .child(choice(p, once, "1", !flagged).key(format!("once-{approval_id}")).on_press(answer(Once)))
        }
    };
    let head = row().gap(10.0).items_center().child(lock).child(label(heading, sans(14.0, 21.0, 600.0), ink));
    elevate(col().w_full().max_w(640.0).padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
        .child(head)
        .children(reason.map(|text| label(text, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap().w_full()))
        .child(asked)
        .child(buttons)
}

/// The agent's question: one press on a choice answers it, and so does a message.
fn question_card(
    s: &State,
    p: &Palette,
    input_id: &str,
    text: &str,
    choices: &[String],
    done: Option<EntryMcpInputDoneAction>,
) -> El {
    let ink = if done.is_some() { p.ink3.c() } else { p.ink.c() };
    let heading = match done {
        None => "A question for you",
        Some(EntryMcpInputDoneAction::Accept) => "You answered the question",
        Some(_) => "Question closed",
    };
    let weight = if done.is_some() { 500.0 } else { 600.0 };
    let head = row().gap(10.0).items_center().child(icon(&icons::CHAT, 15.0, ink)).child(label(
        heading,
        sans(14.0, 21.0, weight),
        ink,
    ));
    let asked = label(text, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap().selectable(true).w_full();
    if done.is_some() {
        return col()
            .w_full()
            .max_w(640.0)
            .py(10.0)
            .px(14.0)
            .gap(10.0)
            .radius(tokens::RADIUS_CARD)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(head)
            .child(asked);
    }
    let buttons = choices.iter().enumerate().map(|(index, choice)| {
        let (id, answer) = (input_id.to_owned(), choice.clone());
        row()
            .w_full()
            .min_h(36.0)
            .py(8.0)
            .px(14.0)
            .items_center()
            .radius(tokens::RADIUS_BUTTON)
            .border(1.0, p.line.c())
            .hover_fill(p.sunken.c())
            .child(label(choice, sans(13.0, 19.5, 500.0), p.ink.c()).wrap().w_full())
            .key(s.at(&format!("question-{input_id}-{index}")))
            .on_press(move |s: &mut State| choose(s, &id, &answer))
    });
    let error = s.inputs.get(input_id).and_then(|answering| answering.error.as_deref());
    let hint = error.unwrap_or(if choices.is_empty() {
        "Write your answer in the message box."
    } else {
        "Or write your answer in the message box."
    });
    elevate(col().w_full().max_w(640.0).padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
        .child(head)
        .child(asked)
        .child(col().w_full().gap(8.0).children(buttons))
        .child(label(hint, sans(13.0, 19.5, 400.0), if error.is_some() { p.danger.c() } else { p.ink3.c() }))
}

/// Asks what to tell the agent before the question is denied.
pub fn start_deny(s: &mut State, tx: &mut Tx, approval_id: &str) {
    s.denying = Some((approval_id.to_owned(), rune::TextEdit::default()));
    tx.focus(s.at("deny-reason"), false);
}

/// Edits the last owner message in its place; false when there is none.
pub fn start_edit(s: &mut State, tx: &mut Tx) -> bool {
    // The project chat has no edit in place.
    if !matches!(s.route, Route::Thread(..)) && crate::app::conversation_on_show(s).is_none() {
        return false;
    }
    let last = s.data.entries.iter().rev().find_map(|entry| match entry {
        Entry::User { id, text, .. } => Some((id.clone(), rune::TextEdit::new(text.clone()))),
        _ => None,
    });
    s.editing = last;
    s.edit_keeps_files = false;
    tx.focus(s.at("turn-edit"), false);
    s.editing.is_some()
}

/// `.msg-forwarded`: under a message that the project chat passed on, with what the chat adds.
fn forwarded_line(p: &Palette, forwarded: &Forwarded) -> El {
    let from = label("Forwarded from project chat", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
    let note = (!forwarded.note.is_empty()).then(|| {
        label(format!("With a note: {}", forwarded.note), sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c())
            .wrap()
            .align(rune::Align::End)
            .shrink()
            .min_w(0.0)
            .selectable(true)
    });
    col()
        .mt(6.0)
        .gap(4.0)
        .items_end()
        .child(from)
        .children(note.map(|note| row().max_w(480.0).justify_end().child(note)))
}

/// The tool name of a plan in chats from before plan mode was removed (`PLAN_KEY`).
const PLAN_KEY: &str = "plan";

/// `ALWAYS_ASKED`: tools the owner is asked about each time.
const ALWAYS_ASKED: [&str; 4] = [
    "mcp__project__workflow_push",
    "mcp__project__change_merge",
    "mcp__project__settings_update",
    "mcp__project__merge_grant",
];

/// Whether a question about `tool` offers "Allow in this chat".
pub fn has_always(tool: &str) -> bool {
    tool != PLAN_KEY && !ALWAYS_ASKED.contains(&tool)
}

/// `TOOL_KEYS`, for the approval card's question.
const TOOL_LABELS: [(&str, &str); 14] = [
    ("mcp__project__workflow_push", "Push a change to GitHub workflow files"),
    ("mcp__project__change_merge", "Merge this change"),
    ("mcp__project__merge_grant", "Merge finished changes without asking"),
    ("mcp__project__settings_update", "Change the project's settings"),
    ("bash", "Run shell commands"),
    ("edit", "Edit and write files"),
    ("read", "Read files"),
    ("web_search", "Search the web"),
    ("web_fetch", "Fetch web pages"),
    ("code_mode", "Run small programs that call the connected tools"),
    ("github", "Read GitHub (issues, pull requests, code)"),
    ("github_write", "Change GitHub (push, pull requests, comments, reviews)"),
    ("linear", "Read Linear (issues, projects, comments)"),
    ("linear_write", "Change Linear (create and update issues, comment)"),
];

fn check_note(check: &PullRequestCheck) -> String {
    match check.state {
        CheckState::Pending => "Running".into(),
        CheckState::Failure => "Failed".into(),
        _ => match check.seconds.map(|n| n.0) {
            None => String::new(),
            Some(seconds) if seconds < 60.0 => format!("{seconds}s"),
            Some(seconds) => format!("{}m", (seconds / 60.0).round()),
        },
    }
}

/// `.switch-knob`'s `0 1px 2px rgb(0 0 0 / 0.2)`.
const KNOB: &[Shadow] =
    &[Shadow { x: 0.0, y: 1.0, blur: 2.0, spread: 0.0, color: Rgba::hex(0x000000, 0.2), inset: false }];

/// `.pr-autofix`: whether the thread fixes failing CI and review comments by itself.
fn auto_fix_row(p: &Palette, on: bool) -> El {
    let knob = elevate(el().size(16.0, 16.0).radius(tokens::RADIUS_PILL).fill(p.sheet.c()), KNOB)
        .absolute(if on { 17.0 } else { 3.0 }, 3.0);
    let track = if on { p.ink.c() } else { p.track.c() };
    let hint = if on { "Fixes CI and review comments" } else { "Off" };
    row()
        .pt(10.0)
        .gap(12.0)
        .items_center()
        .justify_between()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(col().gap(2.0).child(label("Auto-fix", sans(13.0, 19.5, 600.0), p.ink.c())).child(label(
            hint,
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        )))
        .child(el().size(36.0, 22.0).radius(tokens::RADIUS_PILL).fill(track).child(knob))
}

/// `.pr-card`: the pull request, its checks and the two actions.
fn pr_card(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, url: &str) -> El {
    let small = sans(13.0, 19.5, 400.0);
    let number = changes::number(url);
    let status = changes::word(thread, change);
    let base = s
        .data
        .project
        .as_ref()
        .and_then(|project| project.repositories.first())
        .map(|repo| repo.default_branch.clone())
        .unwrap_or_else(|| "main".into());
    let mut card = col()
        .padding(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .child(
            row()
                .gap(8.0)
                .items_center()
                .child(icon(&icons::PULL_REQUEST_W2, 14.0, p.ink3.c()))
                .child(label(format!("Pull request #{number}"), small, p.ink3.c()))
                .child(el().grow(1.0))
                .child(label(status, small, p.ink3.c())),
        )
        .child(label(&thread.title, sans(tokens::TYPE_PROSE, 20.925, 600.0), p.ink.c()))
        .child(
            label(
                format!("{} → {base}", thread.branch.as_deref().unwrap_or("branch")),
                mono(tokens::TYPE_CODE, 16.0, 400.0),
                p.ink3.c(),
            )
            .truncate(),
        );
    if !s.data.checks.is_empty() {
        card = card.child(col().mt(2.0).gap(6.0).children(s.data.checks.iter().map(|check| {
            let (glyph, color) = match check.state {
                CheckState::Success => (&icons::CHECK_W2, p.ink2.c()),
                CheckState::Failure => (&icons::CLOSE_W2, p.danger.c()),
                CheckState::Pending => (&icons::CLOCK_W2, p.ink2.c()),
                _ => (&icons::FORWARD_W2, p.ink2.c()),
            };
            row()
                .gap(8.0)
                .items_center()
                .child(icon(glyph, 13.0, color))
                .child(label(&check.name, small, p.ink.c()).grow(1.0).truncate())
                .child(label(check_note(check), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        })));
    }
    card = card
        .children(changes::has_open(thread).then(|| auto_fix_row(p, thread.auto_fix == Some(true))))
        .children(super::explain::on_card(s, p, thread))
        .children(reviews::findings(s, p, thread));
    let actions = row().w_full().pt(4.0).gap(8.0).flex_wrap().children(super::review::openers(p, thread));
    let host = url.to_owned();
    let view = row().w_full().justify_center().child(
        label("View on GitHub", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).key("pr-link").on_press(
            move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&host);
            },
        ),
    );
    card = card.children(super::merging::when_ready(s, p, thread)).child(actions).child(view);
    elevate(card, p.e1)
}

/// `.rail` for a worker: the pull request, then who started the thread and where it runs.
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
    let model =
        thread.model.as_ref().map(|choice| model_name(&choice.model)).unwrap_or_else(|| "Project default".into());
    let credential = thread
        .model
        .as_ref()
        .and_then(|choice| s.data.credentials.iter().find(|credential| credential.id == choice.credential_id))
        .map(|credential| provider_name(credential.provider).to_owned())
        .unwrap_or_else(|| "Project default".into());
    // A reviewer has no branch of its own and sends no report.
    let own = thread.kind == ThreadKind::Worker;
    let facts = col()
        .child(el().mb(6.0).child(label("Thread", sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c())))
        .child(fact("Started by", project.to_owned()))
        .child(fact("Model", model))
        .child(fact("Credential", credential))
        .children(own.then(|| fact("Branch", thread.branch.clone().unwrap_or_else(|| "Not pushed yet".into()))))
        .child(fact(
            "Container",
            if thread.state == ThreadState::Working { "Running".into() } else { "Asleep, resumes on reply".into() },
        ))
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
    let change = changes::main_of(thread);
    panel = panel.children(match &change {
        Some(change) => Some(match &change.url {
            Some(url) => pr_card(s, p, thread, change, url),
            None => reviews::change_card(s, p, thread, change),
        }),
        // Before there is a pull request, the pushed branch can be reviewed.
        None => super::review::openers(p, thread).pop().map(|open| row().w_full().child(open)),
    });
    // Findings can be longer than the window.
    panel.key("rail").scroll(ScrollSpec { stick_bottom: false }).child(facts)
}
