//! The model menu (`ModelMenu.ts`): names only, a check on the current one, number keys, and
//! Effort and More models as lists beside it.

use super::parts::Words as _;
use rune::{Align, El, ScrollSpec, Side as Edge, Tx, col, el, row};

use super::parts::{elevate, icon, label, lets_files_through};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::model_menu::{Act, Mark, Menu, Place, Row, Side, act, anchor, left, over, row_key, rows};
use crate::theme::{self, sans};

/// `.model-menu-panel` and `.model-submenu`.
const WIDTH: f32 = 264.0;

/// `.effort-submenu`.
const EFFORT_WIDTH: f32 = 180.0;

const MAX_HEIGHT: f32 = 560.0;

fn item(p: &Palette, menu: &Menu, mark: Mark, line: Row) -> El {
    let Row { act: does, name, sub, on } = line;
    let gray = |text: String| label(text, sans(13.0, 16.0, 400.0), p.ink3.c());
    let opens = matches!(&does, Act::Open(side) if menu.side == Some(*side));
    // One light, for the pointer and the keys; a row stays lit while its list is open.
    let lit = opens || menu.mark == Some(mark);
    let (name_sub, end) = match &does {
        Act::Open(_) => {
            let chevron = icon(&icons::CHEVRON_RIGHT_W2, 14.0, p.ink3.c());
            let value = (!sub.is_empty()).then(|| gray(sub));
            (None, Some(row().gap(6.0).items_center().children(value).child(chevron)))
        }
        _ if on => (Some(sub), Some(icon(&icons::CHECK_W2, 16.0, p.signal.c()))),
        Act::Model(_) if !mark.beside && mark.at < 9 => (Some(sub), Some(gray((mark.at + 1).to_string()))),
        _ => (Some(sub), None),
    };
    let account = name_sub.filter(|sub| !sub.is_empty());
    let words = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(6.0)
        .child(label(name.as_str(), sans(14.0, 18.0, 400.0), p.ink.c()).shrink().truncate())
        .children(account.map(|sub| label(sub, sans(14.0, 18.0, 400.0), p.ink3.c()).shrink().truncate()));
    let body = row().w_full().h(36.0).px(10.0).gap(12.0).items_center().radius(tokens::RADIUS_CONTROL);
    let body = if lit { body.fill(theme::mix(p.ink, p.raised, 0.07)) } else { body };
    let body = match &does {
        Act::Open(_) => body.role("menuitem").expanded(opens),
        _ => body.role("menuitemradio").checked(on),
    };
    let moved = does.clone();
    body.key(row_key(mark))
        .label(name)
        .child(words)
        .children(end)
        .on_pointer_move_local(move |s: &mut State, at, _: &mut Tx| {
            over(s, mark, &moved, (at.window_x, at.window_y));
        })
        .on_press(move |s: &mut State| act(s, &does))
}

fn divider(p: &Palette) -> El {
    el().w_full().px(10.0).py(6.0).child(el().grow(1.0).h(1.0).fill(p.line.c()))
}

fn panel(p: &Palette, width: f32) -> El {
    let panel = col().w(width).max_h(MAX_HEIGHT).padding(6.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    elevate(panel, p.group).role("menu")
}

/// Rows that scroll when the window is too low for them.
fn list(key: &str, rows: impl IntoIterator<Item = El>) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .shrink()
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().children(rows))
}

/// The menu, and the list that is open beside it.
pub fn view(s: &State, p: &Palette) -> Vec<El> {
    let Some((menu, rows)) = s.model_menu.as_ref().and_then(|menu| Some((menu, rows(s, menu)?))) else {
        return Vec::new();
    };
    let items = |rows: Vec<Row>, beside| {
        rows.into_iter().enumerate().map(move |(at, line)| item(p, menu, Mark { beside, at }, line))
    };
    let models = rows.main.iter().take_while(|row| matches!(row.act, Act::Model(_))).count();
    let mut main: Vec<El> = items(rows.main, false).collect();
    let openers = main.split_off(models);
    let note = label(rows.note, sans(13.0, 18.85, 400.0), p.ink3.c()).wraps().pt(4.0).px(10.0).pb(6.0);
    let under = (!openers.is_empty()).then(|| divider(p));
    // The dialog and the card of an error have their button at the left, the message boxes at the right.
    let align = if matches!(menu.place, Place::NewProject | Place::Fault) { Align::Start } else { Align::End };
    let menu_panel = panel(p, WIDTH)
        .child(list("model-menu-list", main))
        .children(under)
        .children(openers)
        .child(divider(p))
        .child(note)
        .on_hover_change(|s: &mut State, inside, _| {
            if !inside {
                left(s);
            }
        })
        .anchored_fit(anchor(menu), Edge::Top, align, 8.0)
        .modal(true, |s: &mut State| s.model_menu = None)
        .key("model-menu");
    let beside = menu.side.map(|side| {
        panel(p, if side == Side::Effort { EFFORT_WIDTH } else { WIDTH })
            .child(list("model-menu-side-list", items(rows.beside, true)))
            .anchored_fit("model-menu", Edge::Left, Align::End, 6.0)
            .key("model-menu-side")
    });
    std::iter::once(menu_panel).chain(beside).map(|menu| lets_files_through(s, menu)).collect()
}
