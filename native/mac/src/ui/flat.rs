//! The parts of the settings window (`ui/Settings.ts` in the web app): flat rows with a line between
//! them, one control at the right, and no cards.

use super::parts::Words as _;
use rune::{El, Icon, TextEdit, col, el, row, text_input};

use super::parts::{elevate, icon, icon_button, label, underlined};
use crate::app::State;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

pub const SUB: rune::tok::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);

/// `.st-body`: one page of the window, which scrolls.
pub fn page(key: &'static str, sections: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().pt(24.0).px(28.0).pb(44.0).gap(34.0).children(sections);
    col().key(key).w_full().h_full().scroll(rune::ScrollSpec { stick_bottom: false }).child(page)
}

/// `.st-section`: a heading, with an optional control at its right, then what it holds.
pub fn section(p: &Palette, title: &str, side: Option<El>, children: impl IntoIterator<Item = El>) -> El {
    let head = row()
        .w_full()
        .min_h(if side.is_some() { 32.0 } else { 0.0 })
        .mb(6.0)
        .items_center()
        .child(label(title, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()).grow(1.0))
        .children(side);
    col().w_full().child(head).children(children)
}

/// Rows with a line between them.
pub fn rows(p: &Palette, rows: impl IntoIterator<Item = El>) -> El {
    col().w_full().children(rows.into_iter().enumerate().map(|(index, line)| {
        if index == 0 { line } else { line.border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout() }
    }))
}

/// `.st-row`: what goes before it, its name and a sub line, and its controls.
pub fn line(p: &Palette, lead: Option<El>, title: &str, sub: &str, side: impl IntoIterator<Item = El>) -> El {
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()).wraps())
        .children((!sub.is_empty()).then(|| label(sub, SUB, p.ink3.c()).wraps()));
    row()
        .w_full()
        .min_h(52.0)
        .py(9.0)
        .gap(14.0)
        .items_center()
        .children(lead)
        .child(text)
        .child(row().gap(8.0).items_center().children(side))
}

/// `.st-item`: a row, and what opens under it, in line with its name.
pub fn item(line: El, under: Option<El>) -> El {
    col().w_full().child(line).children(under.map(|under| col().w_full().pl(54.0).pb(16.0).child(under)))
}

/// `.st-note`: a quiet line of text.
pub fn note(p: &Palette, text: impl Into<String>) -> El {
    label(text, SUB, p.ink3.c()).wraps()
}

/// `.st-note.bad`: why something did not work.
pub fn bad(p: &Palette, text: impl Into<String>) -> El {
    label(text, SUB, p.danger.c()).wraps()
}

/// `.button` in the window: filled, not raised.
pub fn soft_button(p: &Palette, text: &str) -> El {
    row()
        .h(32.0)
        .px(14.0)
        .center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.bubble.c())
        .hover_fill(p.side_selected.c())
        .child(label(text, sans(13.0, 16.0, 500.0), p.ink.c()))
}

/// `.button-primary` at the height of the others.
pub fn primary(p: &Palette, text: &str) -> El {
    super::parts::button(p, text, true, 32.0)
}

/// `.button-danger`.
pub fn danger(p: &Palette, text: &str) -> El {
    row().h(32.0).px(14.0).center().radius(tokens::RADIUS_BUTTON).fill(p.bubble.c()).child(label(
        text,
        sans(13.0, 16.0, 500.0),
        p.danger.c(),
    ))
}

/// Presses `act`, or shows the button faded while it must not be pressed.
pub fn press_if(ready: bool, button: El, act: impl Fn(&mut State) + 'static) -> El {
    if ready { button.on_press(act) } else { button.opacity(0.45) }
}

/// `.segmented` in the window: one of a few; none when several values differ.
pub fn segments<T: Copy + PartialEq + 'static>(
    p: &Palette,
    choices: &[(T, &str)],
    selected: Option<T>,
    pick: impl Fn(&mut State, T) + Clone + 'static,
) -> El {
    let segments = choices.iter().map(|&(choice, text)| {
        let on = Some(choice) == selected;
        let base = row().h(28.0).px(12.0).center().radius(tokens::RADIUS_CONTROL);
        let base = if on { base.fill(p.side_selected.c()) } else { base };
        let pick = pick.clone();
        base.child(label(text, sans(13.0, 16.0, 500.0), if on { p.ink.c() } else { p.ink3.c() }))
            .key(format!("segment-{text}"))
            .on_press(move |s: &mut State| pick(s, choice))
    });
    row().padding(2.0).gap(2.0).radius(tokens::RADIUS_BUTTON).fill(p.bubble.c()).children(segments)
}

/// `.st-more`: a quiet line that opens what almost nobody needs.
pub fn more(p: &Palette, text: &str, open: bool) -> El {
    let glyph = if open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
    row().py(8.0).gap(8.0).items_center().child(icon(glyph, 14.0, p.ink3.c())).child(label(
        text,
        sans(13.0, 19.5, 400.0),
        p.ink3.c(),
    ))
}

/// A quiet text that can be pressed.
pub fn text_link(p: &Palette, text: &str) -> El {
    underlined(text, SUB, p.ink3.c())
}

/// `.logo-tile`: a logo on a white tile, the same in light and dark.
pub fn tile(logo: &'static Icon, size: f32) -> El {
    el().size(size, size)
        .center()
        .radius(size / 4.0)
        .fill(rune::Color::srgb(0xffffff))
        .border(1.0, rune::Color::srgb(0x000000).alpha(0.08))
        .child(rune::icon(logo, size * 0.56))
}

/// `.avatar`: the first letter of a name.
pub fn avatar(p: &Palette, name: &str, size: f32) -> El {
    let first: String = name.trim().chars().take(1).flat_map(char::to_uppercase).collect();
    el().size(size, size).radius(tokens::RADIUS_PILL).fill(p.avatar.c()).center().child(label(
        if first.is_empty() { "·".to_owned() } else { first },
        sans(size * 0.4, size * 0.6, 600.0),
        p.ink.c(),
    ))
}

/// An `input`. The caller adds `on_edit` and `on_submit`.
pub fn input(p: &Palette, key: &'static str, title: &str, edit: &TextEdit, code: bool, placeholder: &str) -> El {
    // Rune scrolls the text with the caret only in single-line mode.
    textarea(p, key, title, edit, code, placeholder).single_line()
}

pub fn textarea(p: &Palette, key: &'static str, title: &str, edit: &TextEdit, code: bool, placeholder: &str) -> El {
    let style = if code { mono(13.0, 20.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    text_input(edit, style)
        .key(key)
        .label(title)
        .w_full()
        .min_h(38.0)
        .py(8.0)
        .px(12.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
}

/// An `input` that shares its line with others.
pub fn share(input: El) -> El {
    row().grow(1.0).flex_basis(0.0).min_w(0.0).child(input)
}

/// `.field`: a small label over an input.
pub fn field(p: &Palette, title: &str, input: El) -> El {
    col().w_full().gap(6.0).child(label(title, sans(tokens::TYPE_META, 18.75, 500.0), p.ink2.c())).child(input)
}

/// `.button-row`.
pub fn buttons(children: impl IntoIterator<Item = El>) -> El {
    row().w_full().pt(10.0).gap(8.0).items_center().flex_wrap().children(children)
}

/// A value to paste somewhere else: it can be selected, and Copy puts it on the clipboard.
pub fn copy_row(s: &State, p: &Palette, id: &'static str, value: &str) -> El {
    let shown = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(36.0)
        .px(12.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(
            label(value, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c())
                .selectable(true)
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        );
    let copied = value.to_owned();
    let copy = soft_button(p, if s.copied_id() == Some(id) { "Copied" } else { "Copy" })
        .key(format!("copy-{id}"))
        .on_press(move |s: &mut State, tx: &mut rune::Tx| crate::app::copy(s, tx, id.to_owned(), copied.clone()));
    row().w_full().gap(8.0).items_center().child(shown).child(copy)
}

/// `.st-steps`: how far a setup is.
pub fn steps(p: &Palette, at: usize, of: usize) -> El {
    row().w_full().gap(6.0).children((1..=of).map(|step| {
        el().h(3.0).grow(1.0).flex_basis(0.0).radius(3.0).fill(if step <= at { p.ink.c() } else { p.track.c() })
    }))
}

/// `.st-dialog`: one service's setup or details, over the window.
pub fn dialog(
    p: &Palette,
    logo: &'static Icon,
    title: &str,
    room: f32,
    close: fn(&mut State),
    body: impl IntoIterator<Item = El>,
) -> El {
    let head = row()
        .w_full()
        .gap(12.0)
        .items_center()
        .child(tile(logo, 40.0))
        .child(label(title, sans(tokens::TYPE_HEADING, 27.0, 600.0), p.ink.c()).grow(1.0))
        .child(icon_button(p, &icons::CLOSE).help("Close").key("service-close").on_press(close));
    let inner = col().w_full().padding(24.0).gap(16.0).child(head).children(body);
    let sheet = elevate(
        col().w(520.0).max_h(room - 48.0).radius(tokens::RADIUS_COMPOSER).fill(p.sheet.c()).clip_rounded(18.0),
        p.e2,
    )
    .child(
        col()
            .key("service-scroll")
            .w_full()
            .shrink()
            .min_h(0.0)
            .scroll(rune::ScrollSpec { stick_bottom: false })
            .child(inner),
    )
    .key("service-dialog")
    .modal(true, close);
    col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.scrim.c()).center().child(sheet)
}
