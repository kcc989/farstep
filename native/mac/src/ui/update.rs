//! The prompt that a new build is ready: a card over the page, at the top right. It takes no keys,
//! so it never gets in the way of what the person types.

use rune::{El, col, row};

use super::parts::{button, elevate, label, quiet_button};
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

use crate::app::State;
use crate::update::{BUILD, put_off, restart_now};

pub fn prompt(s: &State, p: &Palette) -> Option<El> {
    let build = crate::update::prompt(s)?;
    let have = BUILD.map(|build| format!(" You have build {build}.")).unwrap_or_default();
    let card = col()
        .key("update-prompt")
        .w(360.0)
        .px(16.0)
        .py(16.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .hit()
        .child(label("A new version of Farstep is ready", sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(
            label(
                format!("Build {build} is downloaded.{have} The restart takes a few seconds and keeps your drafts."),
                sans(tokens::TYPE_META, 18.75, 400.0),
                p.ink2.c(),
            )
            .wrap()
            .mt(4.0),
        )
        .child(
            row()
                .w_full()
                .mt(14.0)
                .gap(8.0)
                .justify_end()
                .items_center()
                .child(quiet_button(p, "Later").key("update-later").on_press(put_off))
                .child(button(p, "Restart to update", true, 32.0).key("update-now").on_press(restart_now)),
        );
    Some(elevate(card, p.e2).pin(None, Some(16.0), Some(16.0), None))
}
