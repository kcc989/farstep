//! The menu of a thread in the Threads panel (`ThreadMenu.ts`), with Share and the reminder as
//! lists beside it.

use super::parts::Words as _;
use rune::{Align, El, Side as Edge, Tx, col, el, row};

use super::parts::{elevate, icon, label, lets_files_through};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::model_menu::Mark;
use crate::theme::{self, sans};
use crate::thread_menu::{Act, Menu, Row, act, left, over, row_key, rows};

/// `.thread-context-menu`
const WIDTH: f32 = 216.0;

fn item(p: &Palette, menu: &Menu, mark: Mark, line: Row) -> El {
    let Row { act: does, name, key, note, .. } = line;
    let opens = matches!(&does, Act::Open(side) if menu.side == Some(*side));
    // One light, for the pointer and the keys; a row stays lit while its list is open.
    let lit = opens || menu.mark == Some(mark);
    let end = match (&does, key) {
        (Act::Open(_), _) => Some(icon(&icons::CHEVRON_RIGHT_W2, 14.0, p.ink3.c())),
        (_, Some(key)) => Some(label(key, sans(13.0, 16.0, 400.0), p.ink3.c())),
        _ if !note.is_empty() => Some(label(note, sans(13.0, 16.0, 400.0), p.ink3.c())),
        _ => None,
    };
    let ink = if matches!(does, Act::Delete | Act::DeleteNow) { p.danger.c() } else { p.ink.c() };
    let body = row().w_full().h(36.0).px(10.0).gap(12.0).items_center().radius(tokens::RADIUS_CONTROL);
    let body = if lit { body.fill(theme::mix(p.ink, p.raised, 0.07)) } else { body };
    let body = if matches!(does, Act::Open(_)) { body.expanded(opens) } else { body };
    let moved = does.clone();
    body.key(row_key(mark))
        .role("menuitem")
        .label(name)
        .child(label(name, sans(14.0, 18.0, 400.0), ink).grow(1.0))
        .children(end)
        .on_pointer_move_local(move |s: &mut State, at, _: &mut Tx| {
            over(s, mark, &moved, (at.window_x, at.window_y));
        })
        .on_press(move |s: &mut State, tx: &mut Tx| act(s, &does, tx))
}

fn panel(p: &Palette, width: f32) -> El {
    let panel = col().w(width).padding(6.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    elevate(panel, p.group).role("menu")
}

/// The menu, and the list that is open beside it.
pub fn view(s: &State, p: &Palette) -> Vec<El> {
    let Some((menu, rows)) = s.thread_menu.as_ref().and_then(|menu| Some((menu, rows(s, menu)?))) else {
        return Vec::new();
    };
    let opener = rows.main.iter().position(|row| matches!(row.act, Act::Open(side) if menu.side == Some(side)));
    let items = |rows: Vec<Row>, beside| {
        rows.into_iter().enumerate().flat_map(move |(at, line)| {
            let over = line.first.then(|| el().w_full().px(10.0).py(6.0).child(el().grow(1.0).h(1.0).fill(p.line.c())));
            over.into_iter().chain([item(p, menu, Mark { beside, at }, line)])
        })
    };
    let warn = menu.confirm.then(|| {
        let text = "Delete this thread and its transcript? This cannot be undone.";
        label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wraps().pt(4.0).px(10.0).pb(6.0)
    });
    let main = panel(p, WIDTH)
        .children(warn)
        .children(items(rows.main, false))
        .on_hover_change(|s: &mut State, inside, _| {
            if !inside {
                left(s);
            }
        })
        .anchored_rect_fit([menu.at.0, menu.at.1, 0.0, 0.0], Edge::Bottom, Align::Start, 2.0)
        .modal(true, |s: &mut State| s.thread_menu = None)
        // A right click on another thread opens the menu of that one.
        .modal_secondary_repost(true)
        .key("thread-menu-panel");
    let beside = opener.map(|at| {
        panel(p, WIDTH)
            .children(items(rows.beside, true))
            .anchored_fit(row_key(Mark { beside: false, at }), Edge::Right, Align::Start, 10.0)
            .key("thread-menu-side")
    });
    std::iter::once(main).chain(beside).map(|menu| lets_files_through(s, menu)).collect()
}
