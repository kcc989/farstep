//! The new chat page (`Pages.ts`, `.new-chat`): a title, the composer, a way to a project.

use rune::{El, col, row};

use super::composer::composer;
use super::parts::{icon, label, link, underlined};
use crate::app::{Route, State};
use crate::generated::icons;
use crate::generated::tokens::Palette;
use crate::theme::sans;

pub fn view(s: &State, p: &Palette) -> El {
    let alt_style = sans(13.0, 19.5, 400.0);
    col()
        .w_full()
        .h_full()
        .items_center()
        // 12vh of the 820px window, plus the page's own top padding.
        .pt(148.0)
        .child(
            col()
                .w(656.0)
                .gap(20.0)
                .child(row().justify_center().child(icon(&icons::MARK, 52.0, p.primary.c())))
                .child(row().justify_center().child(label(
                    "What can I help with?",
                    sans(28.0, 42.0, 600.0).tracking(-0.56),
                    p.ink.c(),
                )))
                .child(composer(s, p, "How can I help you today?"))
                .child(
                    row()
                        .justify_center()
                        .gap(4.0)
                        .child(label("Working on code?", alt_style, p.ink3.c()))
                        .child(link(underlined("Open a project", alt_style, p.ink2.c()), Route::Projects)),
                ),
        )
}
