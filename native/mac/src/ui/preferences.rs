//! Settings > Account > Preferences (`Preferences.ts`): what every agent should know about the
//! owner, and the response style.

use rune::{El, col, row, text_input};

use super::parts::{button, label, page_head, segmented, setting_head, settings_scroll};
use crate::app::{State, save_preferences};
use crate::generated::contract::ResponseStyle;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// `STYLE_LABEL`, in `ResponseStyle.literals` order.
const STYLES: [(ResponseStyle, &str); 5] = [
    (ResponseStyle::Normal, "Normal"),
    (ResponseStyle::Concise, "Concise"),
    (ResponseStyle::Explanatory, "Explanatory"),
    (ResponseStyle::Formal, "Formal"),
    (ResponseStyle::Learning, "Learning"),
];

/// `PREFERENCES_LIMIT`.
const LIMIT: usize = 4000;

/// `STYLE_HINT`.
fn hint(style: ResponseStyle) -> &'static str {
    match style {
        ResponseStyle::Normal => "The default voice.",
        ResponseStyle::Concise => "Shorter answers, fewer words.",
        ResponseStyle::Explanatory => "Explains the why behind choices, with short insights.",
        ResponseStyle::Formal => "Clear, polished and professional.",
        ResponseStyle::Learning => "Teaches as it works and leaves small parts for you to write.",
    }
}

fn pick_style(s: &mut State, style: ResponseStyle) {
    s.pref_style = style;
    s.pref_notice = None;
}

pub fn view(s: &State, p: &Palette) -> El {
    let saved = s.data.preferences.as_ref();
    let dirty = saved.is_some_and(|saved| saved.instructions != s.pref_text.text || saved.style != s.pref_style);

    let about = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "About you",
            "What should agents know about you, and how do you want answers? For example your role, the language \
             to write in, or rules to always follow.",
        ))
        .child(
            row()
                .w_full()
                .h(174.0)
                .py(8.0)
                .px(10.0)
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sheet.c())
                .border(1.0, p.line.c())
                .child(
                    text_input(&s.pref_text, sans(13.0, 19.5, 400.0))
                        .key("preferences-about")
                        .label("About you")
                        .color(p.ink.c())
                        .on_edit(|s: &mut State| {
                            s.pref_notice = None;
                            &mut s.pref_text
                        })
                        .grow(1.0),
                ),
        );
    let style = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Response style", hint(s.pref_style)))
        .child(row().child(segmented(p, &STYLES, s.pref_style, pick_style)));

    let too_long = s.pref_text.text.chars().count() > LIMIT;
    let save = button(p, "Save", true, 36.0).key("preferences-save");
    let save = if dirty && !too_long { save.on_press(save_preferences) } else { save.opacity(0.5) };
    let mut actions = row().w_full().pt(4.0).h(40.0).gap(8.0).items_center().justify_end();
    if too_long {
        actions = actions.child(label(
            format!("Keep it under {LIMIT} characters."),
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.danger.c(),
        ));
    } else if let Some(notice) = &s.pref_notice {
        actions = actions.child(label(notice, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
    }
    let head =
        page_head(p, "Preferences", "Every agent in every project and chat reads these before it answers.", None);
    settings_scroll("preferences-page", [head, about, style, actions.child(save)])
}
