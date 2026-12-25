//! The offer to draft PRODUCT.md, DESIGN.md and SECURITY.md (`Principles.ts`).

use rune::{El, col, row};

use super::parts::{button, elevate, label, quiet_button};
use crate::app::{Route, State};
use crate::generated::contract::PrinciplesAnswer;
use crate::generated::tokens::{self, Palette};
use crate::principles;
use crate::theme::sans;

const FAILED: &str = "That did not work. Try again.";

fn waits(s: &State, element: El, answer: PrinciplesAnswer, room: bool) -> El {
    if s.principles.busy {
        element.opacity(0.45)
    } else {
        element.on_press(move |s: &mut State| principles::answer(s, answer, room))
    }
}

/// `.offer`: over the message box of the project chat, while Farstep offers the draft.
pub fn offer(s: &State, p: &Palette, room: bool) -> Option<El> {
    if !matches!(s.route, Route::Project(_)) || !s.data.principles.as_ref()?.offer {
        return None;
    }
    let about = if s.principles.failed {
        FAILED
    } else {
        "An agent drafts PRODUCT.md, DESIGN.md and SECURITY.md from your code, and asks you what it cannot know. After \
         you merge them, agents and reviewers follow them."
    };
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label("Write down how to build this project?", sans(tokens::TYPE_UI, 21.0, 600.0), p.ink.c()).wrap())
        .child(label(about, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap());
    let buttons = row()
        .gap(6.0)
        .items_center()
        .child(waits(s, quiet_button(p, "No thanks").key("principles-no"), PrinciplesAnswer::No, room))
        .child(waits(s, button(p, "Draft them", true, 32.0).key("principles-draft"), PrinciplesAnswer::Draft, room));
    let card = row().w_full().mb(8.0).py(12.0).px(14.0).gap(16.0).items_center().radius(tokens::RADIUS_CARD);
    Some(elevate(card.fill(p.raised.c()), p.control).key("principles-offer").child(text).child(buttons))
}
