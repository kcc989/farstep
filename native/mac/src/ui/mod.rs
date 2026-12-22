//! The screens. Each one mirrors a component of the web app (packages/web/src/components)
//! and its rules in packages/web/src/styles.css; sizes in comments are CSS pixels.

mod chat;
mod composer;
mod context;
pub(crate) mod controls;
mod device;
mod environment;
mod general;
mod home;
mod integrations;
mod layer;
mod mcp;
mod memory;
mod models;
mod notifications;
mod overview;
pub mod parts;
mod preferences;
mod projects;
mod prose;
mod repos;
mod schedules;
mod settings;
mod share;
pub(crate) mod sidebar;
mod skills;
mod slash;
mod steps;
mod tasks;
pub(crate) mod thread;
mod update;
mod usage;

use rune::{Cx, El, col, row};

pub use thread::favicon_hosts;

use self::parts::icon_button;
use crate::app::{Route, State};
use crate::beside::point;
use crate::generated::icons;
use crate::generated::tokens::Palette;
use crate::theme;

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = match s.appearance {
        crate::app::Appearance::System => cx.system_dark(),
        crate::app::Appearance::Light => false,
        crate::app::Appearance::Dark => true,
    };
    let p = theme::palette(dark);
    // The page is the left side, whichever side is in use.
    let other = s.beside.as_deref();
    let (page, second) = if s.right { (other.unwrap_or(s), Some(s)) } else { (s, other) };
    let room = cx.window_width() >= crate::beside::ROOM;
    let second = second.filter(|_| room);
    let split = second.is_some();

    // `.shell`: the sidebar on the canvas, then the sheet flush beside it past a hairline.
    // The Tools pop-over sits at the root, out of the sheet's clip.
    let popover = (s.tools_open && crate::app::thread_on_show(s).is_some()).then(|| controls::tools_popover(s, &p));
    let share = share::sheet(s, &p);
    let usage = composer::usage_panel(s, &p);
    row()
        .w_full()
        .h_full()
        .fill(p.canvas.c())
        .child(sidebar::view(s, page, &p, room).on_hover_change(|s: &mut State, inside, _| {
            if inside {
                point(s, false);
            }
        }))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .fill(p.sheet.c())
                .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
                .border_layout()
                .clip_rounded(0.0)
                .child(
                    row()
                        .w_full()
                        .h_full()
                        .child(side(page, &p, split))
                        .children(second.map(|second| beside(second, &p))),
                ),
        )
        .children(popover)
        .children(usage)
        .children(share)
        .children(update::prompt(s, &p))
        .children(layer::view(s, &p, cx.window_height()))
}

/// One side: its screen, and the pointer over it puts it in use.
fn side(s: &State, p: &Palette, split: bool) -> El {
    let right = s.right;
    let sheet = match &s.route {
        Route::Home => home::view(s, p),
        Route::Projects => projects::list(s, p),
        Route::Project(_) => chat::view(s, p, split),
        Route::Thread(..) => thread::view(s, p, split),
        Route::Overview(_) => overview::view(s, p),
        Route::Context(_) => context::view(s, p),
        Route::Memory => memory::view(s, p),
        Route::Device => device::view(s, p),
        Route::ProjectSettings(_) => general::view(s, p),
        Route::Environment(_) => environment::view(s, p),
        Route::Mcp(id) => mcp::view(s, p, id),
        Route::Skills(_) => skills::view(s, p, false),
        Route::GeneralSkills => skills::view(s, p, true),
        Route::Schedules(id) => schedules::view(s, p, id),
        Route::Notifications(id) => notifications::view(s, p, id),
        Route::Settings => settings::view(s, p),
        Route::Controls | Route::ProjectControls(_) => controls::view(s, p),
        Route::Models => models::view(s, p),
        Route::Usage => usage::view(s, p),
        Route::Preferences => preferences::view(s, p),
        Route::Integrations => integrations::view(s, p),
    };

    col()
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
}

/// `.beside`: the second thread, with a button to close it.
fn beside(s: &State, p: &Palette) -> El {
    let close = icon_button(p, &icons::CLOSE).help("Close").key("beside-close").on_press(crate::beside::close).pin(
        Some(14.0),
        Some(10.0),
        None,
        None,
    );
    side(s, p, true).border_sides([0.0, 0.0, 0.0, 1.0], p.line.c()).border_layout().child(close)
}
