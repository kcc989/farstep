//! What stands in place of something that did not load, or that is gone: what happened, and a way on
//! (`LoadFailed.ts`, "Errors and empty states" in `DESIGN.md`).

use rune::{El, IntoPressHandler, col, row};

use super::parts::{Words as _, button, icon, label, link};
use crate::app::{Link, Route, State, load_again};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

pub const CHECK_CONNECTION: &str = "Check your connection, then try again.";
const WHY_GONE: &str = "Someone deleted it, or you have no access to it.";

/// The sunken box with the small red icon, which the error of a turn has too (`notice.rs`).
pub fn frame(p: &Palette, body: El, beside: Option<El>) -> El {
    row()
        .w_full()
        .py(12.0)
        .px(14.0)
        .gap(10.0)
        .items_start()
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(col().pt(2.5).child(icon(&icons::INFO_W2, 16.0, p.danger.c())))
        .child(body.grow(1.0).flex_basis(0.0).min_w(0.0))
        .children(beside)
}

fn said(p: &Palette, title: &str, hint: &str, action: El) -> El {
    let body = col()
        .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()).wraps().w_full())
        .child(label(hint, sans(14.0, 21.0, 400.0), p.ink2.c()).wraps().w_full());
    frame(p, body, Some(action))
}

/// The button alone, for a row that says itself what failed.
pub fn again_button<M>(p: &Palette, key: impl Into<String>, press: impl IntoPressHandler<M>) -> El {
    button(p, "Try again", false, 32.0).key(key.into()).on_press(press)
}

/// Something that the load of the screen reads. `title` has no full stop: "The inbox did not load".
pub fn load(p: &Palette, title: &str) -> El {
    part(p, title, load_again)
}

/// Something with a load of its own, which `press` starts again.
pub fn part<M>(p: &Palette, title: &str, press: impl IntoPressHandler<M>) -> El {
    said(p, title, CHECK_CONNECTION, again_button(p, format!("again-{title}"), press))
}

/// It is deleted, so there is another place to go to.
pub fn gone(p: &Palette, title: &str, way: &str, to: Route) -> El {
    said(p, title, WHY_GONE, link(button(p, way, false, 32.0).key("gone-way"), to))
}

/// The box in place of a whole screen or panel.
pub fn alone(failed: El) -> El {
    col()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .pt(48.0)
        .px(20.0)
        .items_center()
        .child(col().w_full().max_w(560.0).child(failed))
}

/// In place of the project, chat or thread on show, when there is none to show.
pub fn screen(s: &State, p: &Palette) -> Option<El> {
    if crate::first::waits(s) {
        return None;
    }
    let failed = match &s.route {
        Route::Thread(project, _) if s.link == Link::Gone => {
            gone(p, "This thread is gone", "Open the project", Route::Project(project.clone()))
        }
        Route::Thread(..) if s.link == Link::Refused && s.data.entries.is_empty() => {
            load(p, "This thread did not load")
        }
        // A deleted project and a deleted chat have ids of one form, so the words name both.
        Route::Project(_) if s.data.project_gone => {
            gone(p, "This project or chat is gone", "All projects", Route::Projects)
        }
        Route::Project(_) if s.data.loaded && s.data.project.is_none() => load(p, "This project did not load"),
        _ => return None,
    };
    Some(alone(failed))
}
