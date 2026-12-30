//! The new chat page (`Pages.ts`, `.new-chat`): a title, the composer, a way to a project.

use super::parts::Words as _;
use jiff::civil::Weekday;
use jiff::{Timestamp, tz::TimeZone};
use rune::{Align, El, col, row};

use super::composer::composer;
use super::parts::{label, link, mark, underlined};
use crate::app::{Route, State};
use crate::generated::tokens::Palette;
use crate::theme::sans;

/// What to call a person in a greeting. `None`: they gave no name, and the server says "Owner".
pub fn first_name(name: &str) -> Option<&str> {
    if name.trim() == "Owner" { None } else { name.split_whitespace().next() }
}

/// The title of Home, by this Mac's clock. The web app says the same (`Greeting.ts`).
fn greeting(at: f64, name: Option<&str>) -> String {
    let time = Timestamp::from_millisecond(at as i64).unwrap_or_default().to_zoned_datetime(TimeZone::system());
    let words = match (time.hour(), time.weekday()) {
        (..5 | 23.., _) => "Up late",
        (18.., _) => "Good evening",
        (_, Weekday::Saturday) => "Happy Saturday",
        (_, Weekday::Sunday) => "Happy Sunday",
        (..12, _) => "Good morning",
        _ => "Good afternoon",
    };
    let first = name.and_then(first_name).map(|first| format!(", {first}")).unwrap_or_default();
    format!("{words}{first}{}", if words == "Up late" { "?" } else { "" })
}

pub fn view(s: &State, p: &Palette) -> El {
    let alt_style = sans(13.0, 19.5, 400.0);
    // An empty line of the same height until the name is known, so the name never pops in.
    let person = s.data.person.as_deref();
    let known = person.is_some() || s.data.loaded;
    let title = if known { greeting(s.opened_at, person) } else { "\u{a0}".into() };
    col()
        .w_full()
        .h_full()
        .items_center()
        // 12vh of the 820px window, plus the page's own top padding.
        .pt(148.0)
        .px(20.0)
        .child(
            col()
                .w_full()
                .max_w(656.0)
                .gap(20.0)
                .child(row().justify_center().child(mark(p, 52.0)))
                .child(
                    label(title, sans(28.0, 42.0, 600.0).tracking(-0.56), p.ink.c())
                        .w_full()
                        .align(Align::Center)
                        .wraps(),
                )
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
