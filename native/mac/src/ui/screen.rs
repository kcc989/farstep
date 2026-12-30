//! A screen of an extension (`ScreenPanel` in `Screen.ts`): whose it is, and the screen itself.

use rune::{El, col, el};

use super::parts::label;
use crate::generated::contract::ProjectScreen;
use crate::generated::tokens::{self, Palette};
use crate::screen::Frame;
use crate::theme::sans;
use crate::web::one_line;

/// Fills the column that it stands in.
pub fn view(p: &Palette, screen: &ProjectScreen, frame: Option<&Frame>) -> El {
    let line = |text: String, ink: rune::Color| {
        el().w_full()
            .py(10.0)
            .px(20.0)
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .border_layout()
            .child(label(text, sans(tokens::TYPE_META, 18.75, 400.0), ink).truncate())
    };
    let wait = |text: &str| el().w_full().grow(1.0).center().child(label(text, sans(14.0, 21.0, 400.0), p.ink3.c()));
    let body = match frame.map(|frame| (frame, &frame.view)) {
        None | Some((_, None)) => wait("Loading the screen"),
        Some((_, Some(None))) => {
            super::failed::alone(super::failed::part(p, "This screen did not load", crate::screen::try_again))
        }
        Some((frame, Some(Some(_)))) => {
            frame.dark.set(p.canvas == tokens::DARK.canvas);
            el().w_full().grow(1.0).min_h(0.0).native_view(&frame.slot)
        }
    };
    col()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(line(format!("{} · from the extension {}", screen.name, screen.extension), p.ink3.c()))
        .children(frame.and_then(|frame| frame.fault.as_deref()).map(|fault| {
            let text = one_line(fault);
            // WebKit does not tell what is wrong in a page of a sandbox.
            if text.starts_with("Script error") {
                return line("Something on this screen does not work.".into(), p.danger.c());
            }
            line(format!("Something on this screen does not work: {text}"), p.danger.c()).help(text)
        }))
        .child(body)
}
