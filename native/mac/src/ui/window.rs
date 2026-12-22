//! The window of project settings (`SettingsWindow.ts`): a title, the sections at the left, and the
//! section on show.

use rune::{El, Icon, col, el, row};

use super::parts::{elevate, icon, icon_button, label, link};
use super::{controls, environment, general, mcp, memory, reviews, schedules, skills};
use crate::app::{Route, State};
use crate::generated::contract::McpConnectionStatus;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{UI, sans};
use crate::window::close;

/// A section's name, its icon and its route.
type Section = (&'static str, &'static Icon, fn(String) -> Route);

const SECTIONS: [Section; 8] = [
    ("General", &icons::GEAR, Route::ProjectSettings),
    ("Memory", &icons::BOOK, Route::ProjectMemory),
    ("Environment", &icons::CLOUD, Route::Environment),
    ("MCP connections", &icons::LINK, Route::Mcp),
    ("Skills and plugins", &icons::STAR, Route::Skills),
    ("Agent controls", &icons::SLIDERS, Route::ProjectControls),
    ("Review agents", &icons::SEARCH, Route::ReviewAgents),
    ("Scheduled tasks", &icons::CLOCK, Route::Schedules),
];

/// `.ps-tab`.
fn tab(s: &State, p: &Palette, id: &str, (name, glyph, route): Section) -> El {
    let route = route(id.to_owned());
    let on = s.route == route;
    let style = if on { sans(14.0, 21.0, 500.0) } else { UI };
    let base = row().w_full().h(34.0).px(10.0).gap(10.0).items_center().radius(tokens::RADIUS_BUTTON);
    let base = if on { base.fill(p.bubble.c()) } else { base.hover_fill(p.sunken.c()) };
    let expired = matches!(route, Route::Mcp(_))
        && s.data.project.as_ref().is_some_and(|project| {
            project.mcp.iter().any(|connection| connection.status == McpConnectionStatus::Expired)
        });
    let line = base
        .child(icon(glyph, 17.0, p.side_ink2.c()))
        .child(label(name, style, p.ink.c()).grow(1.0))
        .children(expired.then(|| el().size(7.0, 7.0).radius(999.0).fill(p.signal.c())));
    link(line, route).key(format!("settings-{name}"))
}

/// `width` and `height` are the app window's.
pub fn view(s: &State, p: &Palette, width: f32, height: f32) -> Option<El> {
    let id = s.route.project_id().filter(|_| s.route.is_window())?;
    let section = match &s.route {
        Route::ProjectMemory(_) => memory::project_view(s, p),
        Route::Environment(_) => environment::view(s, p),
        Route::Mcp(id) => mcp::view(s, p, id),
        Route::Skills(_) => skills::view(s, p, false),
        Route::ProjectControls(_) => controls::view(s, p),
        Route::ReviewAgents(_) => reviews::view(s, p),
        Route::Schedules(id) => schedules::view(s, p, id),
        _ => general::view(s, p),
    };
    let name = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or_default();
    let head = row()
        .w_full()
        .py(12.0)
        .pl(22.0)
        .pr(12.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(label("Project settings", sans(15.0, 22.5, 600.0), p.ink.c()))
        .child(label(name, sans(14.0, 21.0, 400.0), p.ink3.c()).grow(1.0).shrink().min_w(0.0).truncate())
        .child(icon_button(p, &icons::CLOSE).help("Close").key("settings-close").on_press(close));
    let nav = col()
        .w(220.0)
        .h_full()
        .padding(12.0)
        .gap(1.0)
        .border_sides([0.0, 1.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .children(SECTIONS.map(|section| tab(s, p, id, section)));
    let body = row()
        .w_full()
        .grow(1.0)
        .flex_basis(0.0)
        .min_h(0.0)
        .child(nav)
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).h_full().child(section));
    let sheet = elevate(
        col()
            .w((width - 48.0).min(1040.0))
            .h((height - 48.0).min(760.0))
            .radius(20.0)
            .fill(p.sheet.c())
            .clip_rounded(20.0),
        p.e2,
    )
    .child(head)
    .child(body)
    .key("settings-window")
    .modal(true, close);
    let scrim = col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.scrim.c());
    Some(scrim.center().child(sheet))
}
