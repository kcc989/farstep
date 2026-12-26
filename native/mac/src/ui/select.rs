//! The menu of a select field (`Dropdown.ts`), in the look of the model menu.

use rune::{Align, El, ScrollSpec, Side as Edge, Tx, col, row};

use super::parts::{elevate, icon, label, lets_files_through};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::select::{pick, row_key};
use crate::theme::{self, sans};

const MIN_WIDTH: f32 = 180.0;

const MAX_HEIGHT: f32 = 360.0;

fn item(p: &Palette, at: usize, name: &str, on: bool, lit: bool) -> El {
    let body = row().w_full().min_h(36.0).px(10.0).gap(12.0).items_center().radius(tokens::RADIUS_CONTROL);
    let body = if lit { body.fill(theme::mix(p.ink, p.raised, 0.07)) } else { body };
    body.key(row_key(at))
        .role("option")
        .checked(on)
        .label(name.to_owned())
        .child(label(name, sans(14.0, 18.0, 400.0), p.ink.c()).grow(1.0).truncate())
        // A name keeps its place when its row gets the check.
        .child(row().w(16.0).children(on.then(|| icon(&icons::CHECK_W2, 16.0, p.signal.c()))))
        .on_pointer_move_local(move |s: &mut State, _, _: &mut Tx| {
            if let Some(menu) = &mut s.select {
                menu.mark = Some(at);
            }
        })
        .on_press(move |s: &mut State| pick(s, at))
}

/// The open menu, below its field, which is `field` wide.
pub fn view(s: &State, p: &Palette, field: Option<f32>) -> Option<El> {
    let menu = s.select.as_ref()?;
    let field = field.unwrap_or(MIN_WIDTH);
    let rows = menu
        .options
        .items
        .iter()
        .enumerate()
        .map(|(at, (id, name))| item(p, at, name, *id == menu.options.selected, menu.mark == Some(at)));
    let list = col()
        .key("select-list")
        .w_full()
        .shrink()
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().children(rows));
    // A narrow field stands at the right of its row, so its menu grows to the left.
    let align = if field < MIN_WIDTH { Align::End } else { Align::Start };
    let panel = col()
        .min_w(field.max(MIN_WIDTH))
        .max_w(field.max(420.0))
        .max_h(MAX_HEIGHT)
        .padding(6.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c());
    Some(lets_files_through(
        s,
        elevate(panel, p.group)
            .role("listbox")
            .child(list)
            .anchored_fit(menu.anchor.clone(), Edge::Bottom, align, 6.0)
            .modal(true, |s: &mut State| s.select = None)
            .key("select-menu"),
    ))
}
