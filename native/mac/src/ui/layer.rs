//! Search, the side question, the list of keys and the question before a delete, over the app
//! (`Search.ts`, `asideSheet`, `Keys.ts`).

use rune::{El, Key, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{button, elevate, icon, label, spinner, state_glyph};
use super::prose::prose;
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{Answer, Found, Layer, Mark, ask_aside, delete_chat, marked, open_found, pick, results, step};
use crate::theme::{mono, sans};

/// What the keys do, as `KEY_GROUPS` lists them.
const KEY_GROUPS: [(&str, &[(&str, &str)]); 2] = [
    (
        "Anywhere",
        &[
            ("⌘K", "Search"),
            ("⌘N", "New chat"),
            ("⌥↑  ⌥↓", "Previous or next chat or project"),
            ("⌘,", "Settings"),
            ("⌘/", "This list"),
            ("Esc", "Close what is on top, or stop the agent"),
        ],
    ),
    (
        "Chat",
        &[
            ("Return", "Send. An agent at work reads it after its current step"),
            ("⇧Return", "New line"),
            ("↑", "Edit the last message, in an empty box"),
            ("/", "Skills and commands"),
            ("!", "Run a command in the thread's workspace"),
            ("@", "Files, threads and connections"),
            ("⌘.", "Model"),
            ("⌘\\", "Review changes"),
            ("⌘;", "Side question, which adds nothing to the chat"),
            ("⌘'", "More or less detail of the agent's work"),
            ("Tab", "Use the suggested message, in an empty box"),
            ("1  2  3", "Pick an answer on a card that asks you"),
        ],
    ),
];

pub fn close(s: &mut State) {
    s.layer = None;
}

/// `.auth-sheet`: a card in the middle, with a title.
pub fn sheet(p: &Palette, width: f32, title: &str) -> El {
    elevate(col().w(width).max_h(640.0).padding(24.0).gap(12.0).radius(tokens::RADIUS_WINDOW).fill(p.sheet.c()), p.e2)
        .child(label(title, sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0).tracking(-0.42), p.ink.c()).mt(4.0))
}

fn found_row(p: &Palette, found: Found, index: usize, selected: bool) -> El {
    let glyph = match found.mark {
        Mark::Thread(state, sign_in) => state_glyph(state, sign_in, p, p.ink3.c()),
        Mark::Chat => icon(&icons::CHAT, 16.0, p.ink3.c()),
        Mark::Gear => icon(&icons::GEAR, 16.0, p.ink3.c()),
        Mark::Plus => icon(&icons::PLUS, 16.0, p.ink3.c()),
        Mark::Key => icon(&icons::KEY, 16.0, p.ink3.c()),
    };
    let mut line = row().w_full().h(40.0).px(10.0).gap(10.0).items_center().radius(tokens::RADIUS_BUTTON);
    line = if selected { line.fill(p.sunken.c()) } else { line.hover_fill(p.sunken.c()) };
    let route = found.route;
    line.child(el().w(18.0).center().child(glyph))
        .child(label(found.label, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(found.meta, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .key(format!("found-{index}"))
        .on_press(move |s: &mut State, tx: &mut Tx| open_found(s, tx, route.clone()))
}

fn search(s: &State, p: &Palette, query: &rune::TextEdit, index: usize) -> El {
    let hint = "Search threads, pages and projects";
    let input = text_input(query, sans(tokens::TYPE_PROSE, 23.25, 400.0))
        .key("search")
        .label("Search")
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .on_edit(|s: &mut State| match &mut s.layer {
            Some(Layer::Search { query, .. }) => query,
            _ => &mut s.unused_edit,
        })
        .on_key_preview(|s: &mut State, ev, _| {
            let moves = matches!(ev.key, Key::Up | Key::Down);
            if moves {
                step(s, ev.key == Key::Down);
            }
            moves
        })
        .on_submit(pick);
    let esc =
        el().py(2.0).px(6.0).radius(tokens::RADIUS_SMALL).fill(p.sunken.c()).border(1.0, p.line.c()).child(label(
            "esc",
            mono(tokens::TYPE_MICRO, 14.0, 400.0),
            p.ink3.c(),
        ));
    let field = row()
        .w_full()
        .h(54.0)
        .px(16.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(icon(&icons::SEARCH, 17.0, p.ink3.c()))
        .child(input)
        .child(esc);
    let found = results(s, &query.text);
    let list = if found.is_empty() {
        row().w_full().padding(20.0).justify_center().child(label(
            "Nothing matches.",
            sans(14.0, 21.0, 400.0),
            p.ink3.c(),
        ))
    } else {
        let rows = found.into_iter().enumerate().map(|(at, found)| found_row(p, found, at, at == index));
        col()
            .key("search-results")
            .w_full()
            .max_h(500.0)
            .padding(6.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .children(rows)
    };
    elevate(col().w(600.0).radius(tokens::RADIUS_COMPOSER).fill(p.sheet.c()), p.e2).child(field).child(list)
}

fn aside(p: &Palette, question: &rune::TextEdit, answer: &Answer) -> El {
    let input = text_input(question, sans(14.0, 21.0, 400.0))
        .key("aside")
        .label("Side question")
        .placeholder("Why did it change that file?", p.ink3.c())
        .color(p.ink.c())
        .w_full()
        .py(8.0)
        .px(12.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .on_edit(|s: &mut State| match &mut s.layer {
            Some(Layer::Aside { question, .. }) => question,
            _ => &mut s.unused_edit,
        })
        .on_submit(|s: &mut State, _| ask_aside(s));
    let about = "The answer comes from this chat. Nothing is added to it.";
    let below = match answer {
        Answer::None => None,
        Answer::Reading => Some(row().gap(8.0).items_center().child(spinner(13.0, p, p.ink.c())).child(label(
            "Reading",
            sans(14.0, 21.0, 400.0),
            p.ink3.c(),
        ))),
        Answer::Failed => Some(label("No answer came. Try again.", sans(13.0, 19.5, 400.0), p.danger.c()).wrap()),
        Answer::Said(text) => Some(
            col()
                .key("aside-answer")
                .w_full()
                .max_h(420.0)
                .pt(12.0)
                .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
                .scroll(ScrollSpec { stick_bottom: false })
                .child(prose(text, p)),
        ),
    };
    sheet(p, 560.0, "Side question")
        .child(label(about, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap())
        .child(input)
        .children(below)
}

fn keys(p: &Palette) -> El {
    let groups = KEY_GROUPS.iter().map(|(title, keys)| {
        let rows = keys.iter().map(|(key, does)| {
            row()
                .w_full()
                .min_h(32.0)
                .gap(16.0)
                .items_center()
                .child(label(*does, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0))
                .child(label(*key, sans(13.0, 19.5, 500.0), p.ink3.c()))
        });
        let title = label(*title, sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c()).mt(8.0).mb(4.0);
        col().w_full().child(title).children(rows)
    });
    let list = col().key("keys-list").w_full().max_h(540.0).scroll(ScrollSpec { stick_bottom: false }).children(groups);
    sheet(p, 460.0, "Keyboard shortcuts").child(list)
}

fn delete(p: &Palette, name: &str) -> El {
    let text = "Delete this chat and its files? This cannot be undone.";
    sheet(p, 420.0, "Delete chat")
        .child(label(name, sans(14.0, 21.0, 500.0), p.ink.c()).wrap())
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap())
        .child(
            row()
                .w_full()
                .gap(8.0)
                .justify_end()
                .child(button(p, "Cancel", false, 36.0).key("delete-cancel").on_press(close))
                .child(button(p, "Delete chat", true, 36.0).key("delete-chat").on_press(delete_chat)),
        )
}

/// `width` and `height` are the window's.
pub fn view(s: &State, p: &Palette, width: f32, height: f32) -> Option<El> {
    let layer = s.layer.as_ref()?;
    if let Layer::User { leaving } = layer {
        return Some(super::user_menu::view(s, p, leaving.as_ref()).key("layer").modal(true, close));
    }
    let panel = match layer {
        Layer::Search { query, marked: mark } => search(s, p, query, marked(query, mark)),
        Layer::Aside { question, answer } => aside(p, question, answer),
        Layer::Keys => keys(p),
        Layer::NewProject(form) => super::projects::dialog(s, p, form, height),
        Layer::Delete(_, name) => delete(p, name),
        Layer::User { .. } => return None,
        Layer::File(file) => super::preview::view(s, p, file, width, height),
        Layer::Look(id) => super::look::picker(p, s.data.projects.iter().find(|project| project.id == *id)?),
    };
    let panel = panel.key("layer").modal(true, close);
    let scrim = col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.scrim.c());
    Some(match layer {
        // Search stands near the top, so that its results grow down.
        Layer::Search { .. } => scrim.items_center().pt(98.0).child(panel),
        _ => scrim.center().child(panel),
    })
}
