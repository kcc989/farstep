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
mod prose;
mod schedules;
mod settings;
mod share;
pub(crate) mod sidebar;
mod skills;
mod slash;
mod steps;
mod tasks;
pub(crate) mod thread;
mod usage;

use rune::{Cx, El, col, row};

pub use thread::favicon_hosts;

use crate::app::{Route, State};
use crate::theme;

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = match s.appearance {
        crate::app::Appearance::System => cx.system_dark(),
        crate::app::Appearance::Light => false,
        crate::app::Appearance::Dark => true,
    };
    let p = theme::palette(dark);
    let sheet = match &s.route {
        Route::Home => home::view(s, &p),
        Route::Project(_) => chat::view(s, &p, dark),
        Route::Thread(..) => thread::view(s, &p),
        Route::Overview(_) => overview::view(s, &p),
        Route::Context(_) => context::view(s, &p),
        Route::Memory => memory::view(s, &p),
        Route::Device => device::view(s, &p),
        Route::ProjectSettings(_) => general::view(s, &p),
        Route::Environment(_) => environment::view(s, &p),
        Route::Mcp(id) => mcp::view(s, &p, id),
        Route::Skills(_) => skills::view(s, &p, false),
        Route::GeneralSkills => skills::view(s, &p, true),
        Route::Schedules(id) => schedules::view(s, &p, id),
        Route::Notifications(id) => notifications::view(s, &p, id),
        Route::Settings => settings::view(s, &p),
        Route::Controls | Route::ProjectControls(_) => controls::view(s, &p),
        Route::Models => models::view(s, &p),
        Route::Usage => usage::view(s, &p),
        Route::Preferences => preferences::view(s, &p),
        Route::Integrations => integrations::view(s, &p),
    };

    // `.shell`: the sidebar on the canvas, then the sheet flush beside it past a hairline.
    // The Tools pop-over sits at the root, out of the sheet's clip.
    let popover = (s.tools_open && crate::app::thread_on_show(s).is_some()).then(|| controls::tools_popover(s, &p));
    let share = share::sheet(s, &p);
    let usage = composer::usage_panel(s, &p);
    row()
        .w_full()
        .h_full()
        .fill(p.canvas.c())
        .child(sidebar::view(s, &p))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .fill(p.sheet.c())
                .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
                .border_layout()
                .clip_rounded(0.0)
                .child(sheet),
        )
        .children(popover)
        .children(usage)
        .children(share)
        .children(layer::view(s, &p))
}
