//! The bar of Find (`src/find.rs`), over the top right corner of what it looks in.

use rune::{El, Key, KeyEvent, Tx, row, text_input};

use super::parts::{elevate, label, tool_button};
use crate::app::State;
use crate::find;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// `top`: how far below the top of its place it stands.
pub fn bar(s: &State, p: &Palette, top: f32) -> Option<El> {
    if !find::takes_bar(s) {
        return None;
    }
    let right = s.right;
    let field = text_input(&s.find.as_ref()?.field, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key(s.at("find"))
        .label("Find")
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .placeholder("Find", p.ink3.c())
        .color(p.ink.c())
        .on_edit_opt(move |s: &mut State| s.side(right).find.as_mut().map(|find| &mut find.field))
        .on_input_key(|s: &mut State, ev: &KeyEvent, tx: &mut Tx| {
            let enter = ev.key == Key::Enter;
            if enter {
                find::step(s, tx, ev.mods.shift);
            }
            enter
        });
    let status = find::status(s).map(|text| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).pr(4.0));
    let bar = row()
        .w(320.0)
        .h(40.0)
        .pl(12.0)
        .pr(6.0)
        .gap(2.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .child(field)
        .children(status)
        .child(
            tool_button(p, &icons::CHEVRON_UP, "Previous match")
                .key(s.at("find-previous"))
                .on_press(|s: &mut State, tx: &mut Tx| find::step(s, tx, true)),
        )
        .child(
            tool_button(p, &icons::CHEVRON_DOWN, "Next match")
                .key(s.at("find-next"))
                .on_press(|s: &mut State, tx: &mut Tx| find::step(s, tx, false)),
        )
        .child(tool_button(p, &icons::CLOSE, "Close").key(s.at("find-close")).on_press(
            |s: &mut State, tx: &mut Tx| {
                find::close(s, tx);
            },
        ));
    Some(elevate(bar, p.e2).key(s.at("find-bar")).pin(None, Some(top), Some(16.0), None))
}
