//! The notice about tools that still run with no check (`AutoNotice.ts`).

use super::parts::Words as _;
use rune::{El, col, row};

use super::parts::{button, elevate, label, quiet_button};
use crate::app::{Route, State};
use crate::auto_notice;
use crate::generated::contract::AutoNoticeAnswer;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

fn waits(s: &State, element: El, answer: AutoNoticeAnswer) -> El {
    if s.auto_notice.busy {
        element.opacity(0.45)
    } else {
        element.on_press(move |s: &mut State| auto_notice::answer(s, answer))
    }
}

/// `.offer`: over the message box of the project chat, until a person answers.
pub fn card(s: &State, p: &Palette) -> Option<El> {
    let notice = s.data.auto_notice.as_ref().filter(|now| !now.tools.is_empty())?;
    if !matches!(s.route, Route::Project(_)) {
        return None;
    }
    let about = if s.auto_notice.failed {
        "That did not work. Try again.".to_owned()
    } else {
        let everywhere = if notice.everywhere { " Changes all your projects." } else { "" };
        format!(
            "{}. On Allow, nothing checks them. Auto does not ask either, but can stop a harmful call.{everywhere}",
            notice.tools.join(", ")
        )
    };
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label("Let auto mode check these tools?", sans(tokens::TYPE_UI, 21.0, 600.0), p.ink.c()).wraps())
        .child(label(about, sans(13.0, 19.5, 400.0), p.ink2.c()).wraps());
    let buttons = row()
        .gap(6.0)
        .items_center()
        .child(waits(s, quiet_button(p, "Keep Allow").key("auto-notice-keep"), AutoNoticeAnswer::Keep))
        .child(waits(s, button(p, "Use Auto", true, 32.0).key("auto-notice-auto"), AutoNoticeAnswer::Auto));
    let card = row().w_full().mb(8.0).py(12.0).px(14.0).gap(16.0).items_center().radius(tokens::RADIUS_CARD);
    Some(elevate(card.fill(p.raised.c()), p.control).key("auto-notice").child(text).child(buttons))
}
