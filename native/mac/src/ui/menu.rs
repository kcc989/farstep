//! Every pop-up menu of the app (`.msg-menu`), in the look of the model menu.

use super::parts::Words as _;
use rune::{Align, El, PopupAnchor, PopupItem, ScrollSpec, Side as Edge, Tx, col, el, row};

use super::parts::{elevate, icon, label};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::menu::{WARN, is_strip, on_show, row_key, rows};
use crate::theme::{self, sans};

const MIN_WIDTH: f32 = 180.0;

const MAX_WIDTH: f32 = 280.0;

/// "⌘C" for `super+c`.
fn keys_of(item: &PopupItem) -> Option<String> {
    let shortcut = item.key_equivalent_shortcut()?.to_string();
    let sign = |part: &str| match part {
        "ctrl" => "⌃".to_owned(),
        "alt" => "⌥".to_owned(),
        "shift" => "⇧".to_owned(),
        "super" => "⌘".to_owned(),
        key => key.to_uppercase(),
    };
    Some(shortcut.split('+').map(sign).collect())
}

/// The light on a row, and what the pointer does there. A row that is off takes no press.
fn live(p: &Palette, item: &PopupItem, body: El, lit: bool) -> El {
    let body = if lit { body.fill(theme::mix(p.ink, p.raised, 0.07)) } else { body };
    let body = body
        .key(row_key(item.id()))
        .role(if item.is_checked() { "menuitemcheckbox" } else { "menuitem" })
        .label(item.title().to_owned());
    if !item.is_enabled() {
        return body;
    }
    let (over, picked) = (item.id().to_owned(), item.id().to_owned());
    body.on_pointer_move_local(move |s: &mut State, _, _: &mut Tx| {
        if let Some(menu) = &mut s.menu {
            menu.mark = Some(over.clone());
        }
    })
    .on_press(move |_: &mut State, tx: &mut Tx| tx.resolve_popup_menu(Some(&picked)))
}

fn line(p: &Palette, item: &PopupItem, lit: bool) -> El {
    if item.id() == WARN {
        let text = label(item.title(), sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c());
        return text.wraps().pt(4.0).px(10.0).pb(6.0);
    }
    let ink = match (item.is_enabled(), item.is_destructive()) {
        (false, _) => p.ink3.c(),
        (_, true) => p.danger.c(),
        _ => p.ink.c(),
    };
    let note = item.badge_text().map(str::to_owned).or_else(|| keys_of(item));
    let body = row()
        .w_full()
        .h(36.0)
        .px(10.0)
        .gap(12.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .child(label(item.title(), sans(14.0, 18.0, 400.0), ink).grow(1.0).truncate())
        .children(note.map(|note| label(note, sans(13.0, 16.0, 400.0), p.ink3.c())))
        .children(item.is_checked().then(|| icon(&icons::CHECK_W2, 16.0, p.signal.c())));
    live(p, item, body, lit)
}

/// `.msg-reaction-pick`: one's own has a fill.
fn sign(p: &Palette, item: &PopupItem, lit: bool) -> El {
    let body = el().size(32.0, 32.0).center().radius(tokens::RADIUS_CONTROL).child(label(
        item.title(),
        sans(18.0, 24.0, 400.0),
        p.ink.c(),
    ));
    let body = if item.is_checked() { body.fill(p.sunken.c()).border(1.0, p.line.c()) } else { body };
    live(p, item, body, lit)
}

/// The open menu, below its button or where the person pressed.
pub fn view(s: &State, p: &Palette) -> Option<El> {
    let menu = on_show(s)?;
    let rows = rows(menu.request.menu());
    let lit = |item: &PopupItem| menu.mark.as_deref() == Some(item.id());
    let panel = if is_strip(&rows) {
        row().padding(4.0).gap(2.0).children(rows.iter().map(|row| sign(p, row.item, lit(row.item))))
    } else {
        let lines = rows.iter().flat_map(|row| {
            let over = row.first.then(|| el().w_full().px(10.0).py(6.0).child(el().grow(1.0).h(1.0).fill(p.line.c())));
            over.into_iter().chain([line(p, row.item, lit(row.item))])
        });
        let list = col()
            .key("menu-list")
            .w_full()
            .shrink()
            .min_h(0.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().w_full().children(lines));
        col().min_w(MIN_WIDTH).max_w(MAX_WIDTH).padding(6.0).child(list)
    };
    let panel = elevate(panel.radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group).role("menu");
    let panel = match menu.request.anchor() {
        PopupAnchor::Key(key) => panel.anchored_fit(key.clone(), Edge::Bottom, Align::Start, 6.0),
        PopupAnchor::Point(x, y) => panel.anchored_rect_fit([*x, *y, 0.0, 0.0], Edge::Bottom, Align::Start, 2.0),
    };
    Some(panel.modal_tx(true, |_: &mut State, tx: &mut Tx| tx.resolve_popup_menu(None)).key("menu-panel"))
}
