//! The screens. Each one mirrors a component of the web app (packages/web/src/components)
//! and its rules in packages/web/src/styles.css; sizes in comments are CSS pixels.

mod account;
mod accounts;
mod app_general;
pub mod ask;
mod attempts;
mod auto_notice;
mod backups;
mod cards;
mod chat;
pub(crate) mod composer;
mod context;
pub(crate) mod controls;
mod cost;
mod document;
mod edits;
mod environment;
mod explain;
mod failed;
mod find;
mod flat;
mod folders;
mod general;
mod home;
mod in_force;
mod inbox;
mod inspector;
mod integrations;
mod issues;
mod kept;
mod layer;
mod look;
mod mcp;
mod mcp_input;
mod memory;
mod menu;
mod merging;
mod model_menu;
mod models;
pub mod notice;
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
mod screen;
mod secrets;
mod select;
mod share;
pub use share::{Format as ExportFormat, save_export};
pub use thread::row_ids;
mod shortcuts;
mod side_chat;
pub(crate) mod sidebar;
mod skills;
mod slash;
mod steps;
mod tasks;
mod team;
pub(crate) mod thread;
mod thread_menu;
pub mod threads;
mod tools;
mod usage;
mod user_menu;
mod version;
mod window;
mod workflows;
mod workspace_browser;

use rune::{Cursor, Cx, El, Tx, col, el, row};

pub use thread::{cards_on_show, facts_of, favicon_hosts, show_attempts};

use self::parts::{icon, icon_button, label};
use crate::app::{Route, State, stage_files};
use crate::beside::{on_side, point};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::sizes::{self, Part};
use crate::theme;

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    crate::ages::watch(s, || window_view(s, cx))
}

fn window_view(s: &State, cx: &mut Cx<State>) -> El {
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
    let split = second.is_some();
    // The thread has the place of the chat too.
    let whole = split && (page.panel_full || !room);
    page.whole.set(whole);

    [Some(s), Some(page), second].into_iter().flatten().for_each(crate::find::begin);

    // `.shell`: the sidebar on the canvas, then the sheet flush beside it past a hairline.
    // The Tools pop-over sits at the root, out of the sheet's clip.
    let popover = (s.tools_open && crate::app::thread_on_show(s).is_some())
        .then(|| parts::lets_files_through(s, controls::tools_popover(s, &p)));
    let share = share::sheet(s, &p);
    let usage = composer::usage_panel(s, &p).map(|usage| parts::lets_files_through(s, usage));
    // The sidebar's button and the arrows stand past the window's own buttons, and with the sidebar
    // hidden a chat's title past them all. In full screen the window has no buttons.
    let lead = cx.titlebar_inset() + 10.0;
    let hidden = s.sidebar_hidden;
    // What the page and a thread beside it have together.
    let space = window - sizes::sidebar(s);
    let beside_width = if whole { space } else { sizes::panel(page, space) };
    let page_room = if split { space - beside_width } else { space };
    // A thread in a window of its own has no sidebar to show.
    let alone = s.alone.is_some();
    let show = (hidden && !alone)
        .then(|| sidebar::controls(s, &p).pin(Some(lead), Some((sidebar::TOP_ROW - 36.0) / 2.0), None, None));
    let title_at = match (hidden, alone) {
        (_, true) => lead + 14.0,
        (true, _) => lead + sidebar::CONTROLS + 10.0,
        _ => 24.0,
    };
    let next = split.then(|| match second.map(|second| &second.route) {
        Some(Route::Thread(_, thread_id)) => thread_id.as_str(),
        _ => "",
    });
    // A page in full screen has the place of both sides.
    let full = [Some(page), second].into_iter().flatten().find_map(|s| Some((s, crate::page::in_full(s)?)));
    let sheet = if let Some((s, id)) = full {
        let right = s.right;
        el().key(s.at("full"))
            .w_full()
            .h_full()
            .child(page::panel(s, &p, space, id, Some(title_at)))
            .children(find::bar(s, &p, tokens::BAR_HEIGHT + 8.0))
            .on_hover_change(move |s: &mut State, inside, _| {
                if inside {
                    point(s, right);
                }
            })
    } else {
        row()
            .w_full()
            .h_full()
            .children((!whole).then(|| side(page, &p, next, window, page_room, title_at, tokens::BAR_HEIGHT)))
            .children(second.map(|second| {
                // The bar over the thread stands past the buttons that stay when the sidebar hides.
                let lead = if whole && hidden { title_at } else { 12.0 };
                beside(page, second, &p, beside_width, lead, room)
            }))
            .children((split && !whole).then(|| {
                let at = Some(beside_width - 4.0);
                sizes::handle(&p, Part::Panel, beside_width, space).pin(None, Some(0.0), at, Some(0.0))
            }))
    };
    row()
        .w_full()
        .h_full()
        .fill(p.canvas.c())
        .children((!hidden).then(|| {
            sidebar::view(s, page, &p, lead).on_hover_change(|s: &mut State, inside, _| {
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
                .child(sheet),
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
        // Last, because a right click opens it over all the others.
        .children(menu::view(s, &p))
}

/// One side, `room` wide: its screen, with a chat's title `title_at` from the left, and the pointer
/// over it puts it in use. `bar`: the height of a thread's bar. `next`: the thread beside it.
fn side(s: &State, p: &Palette, next: Option<&str>, window: f32, room: f32, title_at: f32, bar: f32) -> El {
    let (right, split) = (s.right, next.is_some());
    let failed = if s.data.denied { None } else { failed::screen(s, p) };
    // There is no message box to put a file in.
    let nothing = failed.is_some();
    let sheet = match &s.route {
        _ if s.data.denied => account::gate(s, p),
        _ if nothing => failed.unwrap_or_else(col),
        Route::Home => home::view(s, p),
        Route::Projects => projects::list(s, p),
        Route::Inbox => inbox::view(s, p, room),
        Route::Project(_) => chat::view(s, p, next, window, title_at),
        Route::Thread(..) => thread::view(s, p, split, room, title_at, bar),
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
        | Route::Plugins(Some(_), _) => col(),
    };

    // A chat marks its rows and has the bar itself.
    let (sheet, top) = match &s.route {
        Route::Project(_) | Route::Thread(..) => (sheet, bar + 8.0),
        _ => (crate::find::mark(s, p, "page", sheet), 12.0),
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
        .child(sheet)
        .children(find::bar(s, p, top));
    // Files dropped anywhere on a chat go to its message box, and the chat says so (`drop_hint`).
    let takes = !s.data.denied && !nothing && !crate::reviews::read_only(s);
    if !takes || !matches!(s.route, Route::Home | Route::Project(_) | Route::Thread(..)) {
        return side;
    }
    side.on_drop_files(move |s: &mut State, paths: &[std::path::PathBuf], _: &mut Tx| {
        on_side(s, right, |s| {
            // The files show in the message box, which the tabs in place of the chat do not have.
            s.pulls = false;
            s.attempts.on = false;
            s.inspector.open = false;
            stage_files(s, paths);
        });
    })
    .on_drop_hover(move |s: &mut State, over, _| s.side(right).files_over = over)
    // An open menu keeps the pointer to itself, but not the files (`lets_files_through`).
    .modal_exempt(s.files_near)
    .children(drop_hint(s, p, chat::context_width(s, split, window)))
}

/// `.drop-hint`: while files are dragged over the window, a line around each chat that takes them.
/// It ends beside the Context panel, `context` wide, which has its own.
fn drop_hint(s: &State, p: &Palette, context: Option<f32>) -> Option<El> {
    if (!s.files_over && !s.files_near) || (context.is_some() && s.panel_full) {
        return None;
    }
    let right = 6.0 + context.unwrap_or_default();
    let hint =
        row().pin(Some(6.0), Some(6.0), Some(right), Some(6.0)).center().gap(8.0).radius(tokens::RADIUS_CARD).inert();
    Some(if s.files_over {
        hint.fill(p.sheet.c().alpha(0.85))
            .border(2.0, p.ink.c())
            .child(icon(&icons::PLUS_W2, 16.0, p.ink.c()))
            .child(label("Drop to add to your message", theme::sans(14.0, 16.0, 500.0), p.ink.c()))
    } else {
        hint.border(2.0, p.ink3.c()).border_dash(6.0, 5.0)
    })
}

/// `.beside`: the second thread, with a button back to the list of threads in the thread's own bar.
/// The bar of the side panel stays over it, level with the chat's bar, and starts `lead` from the left.
/// `room`: the window has room for the chat too.
fn beside(page: &State, s: &State, p: &Palette, width: f32, lead: f32, room: bool) -> El {
    let panel = chat::has_panel(page)
        .then(|| chat::panel_head(page, p, width - 1.0, lead, Some(room), &threads::Listed::of(page)));
    let bar = if panel.is_some() { THREAD_BAR } else { tokens::BAR_HEIGHT };
    let close = icon_button(p, &icons::BACK)
        .size(30.0, 30.0)
        .help("All threads")
        .key("beside-close")
        .on_press(crate::beside::close)
        .pin(Some(8.0), Some(((bar - 1.0 - 30.0) / 2.0).round()), None, None);
    let thread = side(s, p, Some(""), crate::beside::ROOM, width - 1.0, 44.0, bar);
    col()
        .w(width)
        .h_full()
        .border_sides([0.0, 0.0, 0.0, 1.0], p.bar_line.c())
        .border_layout()
        .children(panel)
        .child(row().w_full().grow(1.0).min_h(0.0).child(thread.child(close)))
}

/// The bar of a thread under the bar of the side panel: slimmer than that one.
const THREAD_BAR: f32 = 38.0;
