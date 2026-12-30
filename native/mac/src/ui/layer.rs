//! Search, the side question and the question before a delete, over the app (`Search.ts`,
//! `asideSheet`).

use super::parts::Words as _;
use rune::{El, Key, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{TEXT_BOX, button, elevate, icon, label, lets_files_through, state_glyph};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{Found, Layer, Mark, delete_chat, marked, open_found, pick, results, searching, step};
use crate::theme::{mono, sans};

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
        Mark::Pen => icon(&icons::PEN, 16.0, p.ink3.c()),
        Mark::Key => icon(&icons::KEY, 16.0, p.ink3.c()),
    };
    let mut line = row().w_full().h(40.0).px(10.0).gap(10.0).items_center().radius(tokens::RADIUS_BUTTON);
    line = if selected { line.fill(p.sunken.c()) } else { line.hover_fill(p.sunken.c()) };
    let to = found.to;
    line.child(el().w(18.0).center().child(glyph))
        .child(label(found.label, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(found.meta, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .key(format!("found-{index}"))
        .on_press(move |s: &mut State, tx: &mut Tx| open_found(s, tx, to.clone()))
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
        .role(TEXT_BOX)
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
    let rows = found.into_iter().enumerate();
    let (asks, named): (Vec<_>, Vec<_>) = rows.partition(|(_, found)| found.asks());
    let drawn = |rows: Vec<(usize, Found)>| rows.into_iter().map(|(at, found)| found_row(p, found, at, at == index));
    let list = if named.is_empty() {
        row().w_full().padding(20.0).justify_center().child(label(
            if searching(s) { "Searching" } else { "Nothing matches." },
            sans(14.0, 21.0, 400.0),
            p.ink3.c(),
        ))
    } else {
        col()
            .key("search-results")
            .w_full()
            .max_h(500.0)
            .padding(6.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .children(drawn(named))
    };
    // Under the results, and in view also when they scroll.
    let asks = (!asks.is_empty())
        .then(|| col().w_full().padding(6.0).border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).children(drawn(asks)));
    elevate(col().w(600.0).radius(tokens::RADIUS_COMPOSER).fill(p.sheet.c()), p.e2)
        .child(field)
        .child(list)
        .children(asks)
}

fn delete(p: &Palette, name: &str) -> El {
    let text = "Delete this chat and its files? This cannot be undone.";
    sheet(p, 420.0, "Delete chat")
        .child(label(name, sans(14.0, 21.0, 500.0), p.ink.c()).wraps())
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink2.c()).wraps())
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
        let menu = super::user_menu::view(s, p, leaving.as_ref()).key("layer").modal(true, close);
        return Some(lets_files_through(s, menu));
    }
    let panel = match layer {
        Layer::Search { query, marked: mark } => search(s, p, query, marked(query, mark)),
        Layer::NewProject(form) => super::projects::dialog(s, p, form, height),
        Layer::Delete(_, name) => delete(p, name),
        Layer::Folder(chosen) => super::folders::ask(s, p, chosen),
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
