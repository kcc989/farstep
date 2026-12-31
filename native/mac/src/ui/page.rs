//! Pages of agents in the side panel (`pageRail` in `ThreadPage.ts`), and their cards in the chat:
//! an agent saved a page (`pageCard`), or a page got a tab or lost it (`tabCard`).

use super::parts::Words as _;
use rune::{El, ScrollSpec, col, el, row};

use super::look::glyph;
use super::parts::{button, elevate, icon, icon_button, label, quiet_button};
use super::prose::words_to_allow;
use crate::app::{Route, State, ago};
use crate::document;
use crate::generated::contract::{ArtifactTabChange, ArtifactTabChangeChange, ArtifactToolGrant, ProjectIcon};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::page::{self, Asked, Call};
use crate::theme::{mono, sans};
use crate::web::one_line;

/// `full`: the page has the place of all chats, and its title starts this far from the left.
pub fn panel(s: &State, p: &Palette, width: f32, artifact_id: &str, full: Option<f32>) -> El {
    let meta = sans(tokens::TYPE_META, 18.75, 400.0);
    let wait = |text: &str| el().w_full().grow(1.0).center().child(label(text, sans(14.0, 21.0, 400.0), p.ink3.c()));
    let frame = s.page.frame.as_ref();
    let view = frame.and_then(|frame| frame.view.as_ref()?.as_ref());
    let (id, gone) = (artifact_id.to_owned(), artifact_id.to_owned());
    let on = page::tab_of(s, artifact_id).is_some();
    // A chat with no project has no side panel, so also no tabs.
    let in_chat = crate::app::conversation_on_show(s).is_some();
    let in_thread = matches!(s.route, Route::Thread(..));
    // A page from the list, or beside a thread, has no tab that says its name.
    let named = !on || in_thread;
    // Beside a chat it closes, as the diff and the browser do. The one way back is in the bar over it.
    let closes = in_thread || in_chat;
    let back = (named && !closes).then(|| {
        icon_button(p, &icons::BACK)
            .help(if s.context.open { "All artifacts" } else { "Back" })
            .key("page-back")
            .on_press(page::close)
    });
    let close = (closes && full.is_none())
        .then(|| icon_button(p, &icons::CLOSE).help("Close").key("page-close").on_press(page::close));
    // The bar of the project's side panel has this button for all its tabs.
    let fill = closes.then(|| {
        let (glyph, hint) =
            if full.is_some() { (&icons::SHRINK, "Show the chat again") } else { (&icons::EXPAND, "Full screen") };
        icon_button(p, glyph).help(hint).key("page-full").on_press(page::toggle_full)
    });
    let title = view
        .filter(|_| named)
        .map(|view| label(&view.summary.title, sans(14.0, 21.0, 500.0), p.ink.c()).shrink().min_w(0.0).truncate());
    let name = view.map(|view| page::tab_name(&view.summary.title)).unwrap_or_default();
    let head = row()
        .w_full()
        .h(if full.is_some() { tokens::BAR_HEIGHT } else { 40.0 })
        .pl(full.unwrap_or(if back.is_some() {
            4.0
        } else if closes {
            16.0
        } else {
            12.0
        }))
        .pr(10.0)
        .gap(8.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .children(back)
        .children(title)
        .children(view.map(|view| label(format!("Updated {}", when(view.current.at.0, s.now)), meta, p.ink3.c())))
        .child(el().grow(1.0))
        .children((!in_chat).then(|| {
            let button = if on {
                quiet_button(p, "Remove tab").key("page-unpin")
            } else {
                icon_button(p, &icons::PIN).help("Show as a tab").key("page-pin")
            };
            button.on_press(move |s: &mut State| {
                page::set_tab(s, id.clone(), (!on).then(|| (name.clone(), ProjectIcon::Chart)));
            })
        }))
        .children(view.map(|_| {
            super::context::delete_look(p, s.page.confirm.as_deref() == Some(artifact_id), 32.0)
                .key("page-delete")
                .on_press(move |s: &mut State| page::delete(s, gone.clone()))
        }))
        .children(fill)
        .children(close);
    let body = match frame.map(|frame| (frame, &frame.view)) {
        None | Some((_, None)) => wait("Loading the artifact"),
        Some((_, Some(None))) => {
            super::failed::alone(match (frame.is_some_and(|frame| frame.gone), s.route.project_id()) {
                (true, Some(project)) => super::failed::gone(
                    p,
                    "This artifact is gone",
                    "Open the project",
                    Route::Project(project.to_owned()),
                ),
                _ => super::failed::part(p, "This artifact did not load", page::try_again),
            })
        }
        Some((frame, Some(Some(view)))) if document::text_of(view).is_some() => {
            super::document::body(s, p, &frame.document, view)
        }
        Some((frame, Some(Some(_)))) => {
            frame.dark.set(p.canvas == tokens::DARK.canvas);
            el().w_full().grow(1.0).min_h(0.0).native_view(&frame.slot)
        }
    };
    let panel = col()
        .w(width)
        .h_full()
        .border_sides([0.0, 0.0, 0.0, if full.is_some() { 0.0 } else { 1.0 }], p.line.c())
        .border_layout()
        .child(head)
        .children(frame.and_then(|frame| Some(fault_bar(p, frame.fault.as_deref()?, frame.asked))))
        .child(body)
        .children(frame.and_then(|frame| frame.question()).map(|call| question(p, call)));
    crate::find::mark(s, p, "artifact", panel)
}

/// The page's code failed: the thread that made it can correct it (`faultBar`).
fn fault_bar(p: &Palette, fault: &str, asked: Asked) -> El {
    let says = match asked {
        Asked::No => "Something on this artifact does not work.",
        Asked::Sent => "The agent corrects this artifact.",
        Asked::Failed => "The message could not be sent. Try again.",
    };
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(says, sans(14.0, 21.0, 400.0), p.ink.c()).truncate())
        .child(label(one_line(fault), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate());
    row()
        .key("page-fault")
        .w_full()
        .py(10.0)
        .pl(16.0)
        .pr(10.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(words)
        .children(
            (asked != Asked::Sent)
                .then(|| button(p, "Ask for a fix", false, 32.0).key("page-fix").on_press(page::ask_for_fix)),
        )
        .child(icon_button(p, &icons::CLOSE).help("Close").key("page-fault-close").on_press(page::ignore_fault))
}

fn when(at: f64, now: f64) -> String {
    match ago(at, now).as_str() {
        "now" => "now".into(),
        time => format!("{time} ago"),
    }
}

/// The page wants to call a tool (`questionCard`). It takes no focus and no keys: the page picks
/// the moment, and the person may be typing in it.
fn question(p: &Palette, call: &Call) -> El {
    let sends = call.message.is_some();
    let args = serde_json::from_str::<serde_json::Value>(&call.args_json)
        .and_then(|args| serde_json::to_string_pretty(&args))
        .unwrap_or_else(|_| call.args_json.clone());
    let args = call.message.clone().unwrap_or(args);
    let says = if sends {
        "This artifact wants to send a message to the project chat, as you".to_owned()
    } else {
        format!("This artifact wants to call {} on {}", call.tool, call.server)
    };
    let asked = if sends {
        words_to_allow(&args, p, sans(14.0, 21.0, 400.0), p.ink)
    } else {
        label(args, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()).wraps().selectable(true).w_full()
    };
    let press = |button: El, grant: ArtifactToolGrant| button.on_press(move |s: &mut State| page::answer(s, grant));
    col()
        .w_full()
        .py(14.0)
        .px(14.0)
        .gap(10.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .child(
            row()
                .w_full()
                .gap(10.0)
                .items_center()
                .child(icon(if sends { &icons::CHAT } else { &icons::LOCK }, 15.0, p.ink.c()))
                .child(label(says, sans(14.0, 21.0, 500.0), p.ink.c()).wraps().min_w(0.0)),
        )
        .child(asked_text(p, asked).key("page-question-args"))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(el().grow(1.0))
                .child(
                    press(quiet_button(p, if sends { "Cancel" } else { "Deny" }), ArtifactToolGrant::None)
                        .key("page-deny"),
                )
                .children((!sends).then(|| {
                    press(button(p, "Always for this artifact", false, 32.0), ArtifactToolGrant::Always)
                        .key("page-always")
                }))
                .child(
                    press(button(p, if sends { "Send" } else { "Allow once" }, true, 32.0), ArtifactToolGrant::Once)
                        .key("page-once"),
                ),
        )
}

/// The text that a question is about. A long one scrolls.
pub fn asked_text(p: &Palette, text: El) -> El {
    col()
        .w_full()
        .max_h(180.0)
        .py(10.0)
        .px(12.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .scroll(ScrollSpec { stick_bottom: false })
        .child(text)
}

/// An agent saved a page or a document. The chat says what a press does. `id` is the entry's.
pub fn saved_card(p: &Palette, id: &str, title: &str, version: f64, is_document: bool) -> El {
    let (kind, glyph) = if is_document { ("Document", &icons::FILE) } else { ("Artifact", &icons::ARTIFACT) };
    let sub = if version == 1.0 { kind.to_owned() } else { format!("{kind} · version {version}") };
    let card = row()
        .w_full()
        .max_w(460.0)
        .pt(10.0)
        .pr(14.0)
        .pb(10.0)
        .pl(10.0)
        .gap(12.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c());
    elevate(card, p.group)
        .child(
            el().size(40.0, 40.0)
                .center()
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(icon(glyph, 18.0, p.ink2.c())),
        )
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(1.0)
                .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate()),
        )
        .child(label("Open", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .key(format!("artifact-{id}"))
}

/// A thread put a page in the side panel, or took it out. The button turns that around, whoever
/// changed the tab since: it goes by the tabs the project has now. `id` is
/// the entry's. `panel`: the card is in the project's own chat, beside the tabs.
pub fn tab_card(s: &State, p: &Palette, id: &str, artifact_id: &str, change: &ArtifactTabChange, panel: bool) -> El {
    let on = page::tab_of(s, artifact_id).is_some();
    let added = change.change == ArtifactTabChangeChange::Added;
    let sub = if on { "Tab in the side panel" } else { "Tab removed from the side panel" };
    let turn = match (on, added) {
        (true, true) | (false, false) => "Undo",
        (false, true) => "Put back",
        (true, false) => "Remove",
    };
    let main = row()
        .grow(1.0)
        .min_w(0.0)
        .py(10.0)
        .pl(10.0)
        .gap(12.0)
        .items_center()
        .child(
            el().size(40.0, 40.0)
                .center()
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(icon(glyph(change.icon), 18.0, p.ink2.c())),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(1.0)
                .child(label(&change.name, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate()),
        )
        .key(format!("page-open-{id}"));
    let (open, artifact) = (artifact_id.to_owned(), artifact_id.to_owned());
    let main = main.on_press(move |s: &mut State| {
        if on && panel {
            crate::beside::close(s);
            page::show(s, open.clone());
        } else {
            page::show_listed(s, open.clone());
        }
    });
    let back = (!on).then(|| (change.name.clone(), change.icon));
    let card = row().w_full().max_w(460.0).pr(10.0).items_center().radius(tokens::RADIUS_CARD).fill(p.raised.c());
    elevate(card, p.group).child(main).child(
        quiet_button(p, turn)
            .key(format!("page-undo-{id}"))
            .on_press(move |s: &mut State| page::set_tab(s, artifact.clone(), back.clone())),
    )
}
