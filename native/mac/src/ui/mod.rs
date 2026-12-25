//! The screens. Each one mirrors a component of the web app (packages/web/src/components)
//! and its rules in packages/web/src/styles.css; sizes in comments are CSS pixels.

mod account;
mod accounts;
mod app_general;
pub mod ask;
mod auto_notice;
mod automations;
mod cards;
mod chat;
mod composer;
mod context;
pub(crate) mod controls;
mod cost;
mod deploys;
mod document;
mod edits;
mod environment;
mod explain;
mod fast;
mod flat;
mod general;
mod goals;
mod home;
mod inbox;
mod integrations;
mod issues;
mod layer;
mod look;
mod mcp;
mod mcp_input;
mod memory;
mod merging;
mod model_menu;
mod models;
mod notice;
mod page;
pub mod parts;
mod plugins;
mod preferences;
mod preview;
mod principles;
mod projects;
pub mod prose;
mod pulls;
mod reactions;
mod repos;
mod review;
mod reviews;
mod select;
mod share;
mod shortcuts;
pub(crate) mod sidebar;
mod skills;
mod slash;
mod steps;
mod tasks;
mod team;
pub(crate) mod thread;
mod thread_menu;
mod threads;
mod tools;
mod usage;
mod user_menu;
mod version;
mod window;

use rune::{Cursor, Cx, El, Tx, col, row};

pub use thread::{apps_on_show, cards_on_show, favicon_hosts};

use self::parts::icon_button;
use crate::app::{Route, State, stage_files};
use crate::beside::{on_side, point};
use crate::generated::icons;
use crate::generated::tokens::Palette;
use crate::sizes::{self, Part};
use crate::theme;

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    // As on the web, where links and buttons show the pointing hand: every element with a
    // press, such as a thread row in the chat, shows it unless it sets its own cursor.
    cx.press_cursor(Cursor::Pointer);
    let dark = match s.appearance {
        crate::app::Appearance::System => cx.system_dark(),
        crate::app::Appearance::Light => false,
        crate::app::Appearance::Dark => true,
    };
    let p = theme::palette(dark);
    // The page is the left side, whichever side is in use.
    let shown = s.under.as_deref().unwrap_or(s);
    let other = shown.beside.as_deref();
    let (page, second) = if shown.right { (other.unwrap_or(shown), Some(shown)) } else { (shown, other) };
    let window = cx.window_width();
    let field = s.select.as_ref().and_then(|menu| cx.layout_size(&menu.anchor)).map(|[width, _]| width);
    let room = window >= crate::beside::ROOM;
    let second = second.filter(|_| room);
    let split = second.is_some();
    // The inbox marks the item whose thread stands beside it.
    let open =
        second.and_then(|second| if let Route::Thread(_, id) = &second.route { Some(id.as_str()) } else { None });

    // `.shell`: the sidebar on the canvas, then the sheet flush beside it past a hairline.
    // The Tools pop-over sits at the root, out of the sheet's clip.
    let popover = (s.tools_open && crate::app::thread_on_show(s).is_some()).then(|| controls::tools_popover(s, &p));
    let share = share::sheet(s, &p);
    let usage = composer::usage_panel(s, &p);
    // With the sidebar hidden, its button stands past the window's own buttons, and a chat's
    // title past both. In full screen the window has no buttons.
    let lead = cx.titlebar_inset() + 10.0;
    let hidden = s.sidebar_hidden;
    // What the page and a thread beside it have together.
    let space = window - sizes::sidebar(s);
    let page_room = if split { space - sizes::beside(s, space) } else { space };
    // A thread in a window of its own has no sidebar to show.
    let alone = s.alone.is_some();
    let show = (hidden && !alone).then(|| {
        sidebar::toggle(&p, "Show sidebar").pin(Some(lead), Some((sidebar::TOP_ROW - 36.0) / 2.0), None, None)
    });
    let title_at = match (hidden, alone) {
        (_, true) => lead + 14.0,
        (true, _) => lead + 46.0,
        _ => 24.0,
    };
    row()
        .w_full()
        .h_full()
        .fill(p.canvas.c())
        .children((!hidden).then(|| {
            sidebar::view(s, page, &p).on_hover_change(|s: &mut State, inside, _| {
                if inside {
                    point(s, false);
                }
            })
        }))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .fill(p.sheet.c())
                .border_sides([0.0, 0.0, 0.0, if hidden { 0.0 } else { 1.0 }], p.line.c())
                .border_layout()
                .clip_rounded(0.0)
                .child(
                    row()
                        .w_full()
                        .h_full()
                        .child(side(page, &p, split, window, page_room, title_at, open))
                        .children(second.map(|second| beside(second, &p, sizes::beside(s, space))))
                        .children(second.map(|_| {
                            let width = sizes::beside(s, space);
                            sizes::handle(&p, Part::Beside, width, space).pin(
                                None,
                                Some(0.0),
                                Some(width - 4.0),
                                Some(0.0),
                            )
                        })),
                ),
        )
        .children((!hidden).then(|| {
            let width = sizes::sidebar(s);
            sizes::handle(&p, Part::Sidebar, width, 0.0).pin(Some(width - 4.0), Some(0.0), None, Some(0.0))
        }))
        .children(show)
        .children(popover)
        .children(usage)
        .children(share)
        .children(window::view(s, &p, cx.window_width(), cx.window_height()))
        .children(layer::view(s, &p, window, cx.window_height()))
        .children(model_menu::view(s, &p))
        .children(select::view(s, &p, field))
        .children(thread_menu::view(s, &p))
        .children(document::bubble(shown, &p, cx))
}

/// One side, `room` wide: its screen, with a chat's title `title_at` from the left, and the pointer
/// over it puts it in use. `open` is the thread beside it.
fn side(s: &State, p: &Palette, split: bool, window: f32, room: f32, title_at: f32, open: Option<&str>) -> El {
    let right = s.right;
    let sheet = match &s.route {
        _ if s.data.denied => account::gate(s, p),
        Route::Home => home::view(s, p),
        Route::Projects => projects::list(s, p),
        Route::Inbox => inbox::view(s, p, window >= crate::beside::ROOM, room, open),
        Route::Project(_) => chat::view(s, p, split, window, title_at),
        Route::Thread(..) => thread::view(s, p, split, room, title_at),
        Route::Plugins(None, part) => plugins::view(s, p, None, *part),
        // These stand over the page (`window.rs`).
        Route::General
        | Route::Preferences
        | Route::Memory
        | Route::Models
        | Route::Tools
        | Route::Shortcuts
        | Route::Account
        | Route::Usage
        | Route::Team
        | Route::ProjectSettings(_)
        | Route::ProjectMemory(_)
        | Route::Environment(_)
        | Route::ProjectControls(_)
        | Route::ProjectAdvanced(_)
        | Route::ReviewAgents(_)
        | Route::Deploys(_)
        | Route::Plugins(Some(_), _)
        | Route::Automations(_) => col(),
    };

    let side = col()
        .key(s.at("side"))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h_full()
        .on_hover_change(move |s: &mut State, inside, _| {
            if inside {
                point(s, right);
            }
        })
        .child(sheet);
    // Files dropped anywhere on a chat go to its message box, which says so (`drop_hint`).
    let takes = !s.data.denied && !crate::reviews::read_only(s);
    if !takes || !matches!(s.route, Route::Home | Route::Project(_) | Route::Thread(..)) {
        return side;
    }
    side.on_drop_files(move |s: &mut State, paths: &[std::path::PathBuf], _: &mut Tx| {
        on_side(s, right, |s| stage_files(s, paths));
    })
    .on_drop_hover(move |s: &mut State, over, _| s.side(right).files_over = over)
}

/// `.beside`: the second thread, with a button back to the list of threads.
fn beside(s: &State, p: &Palette, width: f32) -> El {
    let close = icon_button(p, &icons::BACK)
        .help("Back to the list")
        .key("beside-close")
        .on_press(crate::beside::close)
        .pin(Some(14.0), Some(10.0), None, None);
    side(s, p, true, crate::beside::ROOM, width, 54.0, None)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .grow(0.0)
        .flex_basis(width)
        .w(width)
        .child(close)
}
