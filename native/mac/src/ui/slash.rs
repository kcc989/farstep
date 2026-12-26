//! The `/` and `@` lists over the text of the message box, and the form of an MCP prompt
//! (`slashMenu` and `promptForm` in `ThreadPage.ts`).

use rune::{El, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{button, elevate, icon, label};
use crate::app::State;
use crate::beside::on_side;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::slash::{Prompt, Row, marked, pick, prompt_command, rows, submit};
use crate::theme::sans;
use crate::web::one_line;

/// The most values of a server that show under a field.
const VALUES_SHOWN: usize = 8;

fn item(s: &State, p: &Palette, row_: Row, at: usize, on: bool) -> El {
    let line = row().w_full().min_h(34.0).px(10.0).gap(12.0).items_center().radius(tokens::RADIUS_BUTTON);
    let line = if on { line.fill(p.sunken.c()) } else { line.hover_fill(p.sunken.c()) };
    let Row { label: name, detail, pick: picked, .. } = row_;
    line.child(label(name, sans(14.0, 18.2, 550.0), p.ink.c()).max_w(420.0).truncate())
        .child(
            label(one_line(&detail), sans(13.0, 16.9, 400.0), p.ink3.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        )
        .key(s.at(&format!("slash-{at}")))
        .on_press(move |s: &mut State, tx: &mut Tx| pick(s, tx, picked.clone()))
}

/// `.slash-menu`: the rows under the names of their groups.
fn menu(s: &State, p: &Palette) -> Option<El> {
    let rows = rows(s);
    if rows.is_empty() {
        return None;
    }
    let on = marked(s, rows.len());
    let mut list = col().w_full().padding(4.0).gap(1.0).key("slash-menu").max_h(280.0);
    let mut group = String::new();
    for (at, row) in rows.into_iter().enumerate() {
        if row.group != group {
            group.clone_from(&row.group);
            let name = label(group.to_uppercase(), sans(tokens::TYPE_MICRO, 16.5, 600.0).tracking(0.44), p.ink3.c());
            list = list.child(name.pt(8.0).pb(4.0).px(10.0));
        }
        list = list.child(item(s, p, row, at, at == on));
    }
    Some(
        col()
            .w_full()
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .child(list.scroll(ScrollSpec { stick_bottom: false })),
    )
}

fn argument(s: &State, p: &Palette, form: &Prompt, at: usize) -> El {
    let (argument, field) = (&form.arguments[at], &form.fields[at]);
    let name = format!("{}{}", argument.name, if argument.required { "" } else { " (optional)" });
    let right = s.right;
    let input = text_input(field, sans(14.0, 21.0, 400.0))
        .key(s.at(&format!("prompt-{at}")))
        .label(name.as_str())
        .placeholder(argument.description.as_deref().unwrap_or_default(), p.ink3.c())
        .color(p.ink.c())
        .w_full()
        .py(8.0)
        .px(12.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .on_edit(move |s: &mut State| s.side(right).prompt_text(at))
        .on_submit(move |s: &mut State, _| on_side(s, right, submit));
    let values = form.values.iter().filter(|(field, _)| *field == at).flat_map(|(_, values)| values);
    let chips: Vec<El> = values
        .take(VALUES_SHOWN)
        .map(|value| {
            let chip = row().h(30.0).px(10.0).items_center().radius(tokens::RADIUS_PILL).fill(p.raised.c());
            let value = value.clone();
            elevate(chip, p.control)
                .child(label(value.as_str(), sans(tokens::TYPE_CODE, 18.0, 400.0), p.ink.c()))
                .key(format!("prompt-{at}-{value}"))
                .on_press(move |s: &mut State| {
                    if let Some(field) = s.slash.prompt.as_mut().and_then(|form| form.fields.get_mut(at)) {
                        *field = rune::TextEdit::new(value.clone());
                    }
                })
        })
        .collect();
    let chips = (!chips.is_empty()).then(|| row().w_full().flex_wrap().gap(6.0).children(chips));
    col().w_full().gap(4.0).child(label(name, sans(14.0, 21.0, 600.0), p.ink.c())).child(input).children(chips)
}

/// `.prompt-form`: a field for each argument of the prompt.
fn prompt(s: &State, p: &Palette, form: &Prompt) -> El {
    let cancel = el()
        .size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::CLOSE, 14.0, p.ink2.c()))
        .key("prompt-cancel")
        .on_press(|s: &mut State| s.slash.prompt = None);
    let name = label(format!("/{}", prompt_command(&form.server, &form.name)), sans(14.0, 18.2, 550.0), p.ink.c());
    let mut act = button(p, if form.busy { "Getting prompt" } else { "Put in composer" }, true, 36.0).key("prompt-put");
    act = if form.busy { act.opacity(0.5) } else { act.on_press(submit) };
    col()
        .w_full()
        .pb(10.0)
        .gap(10.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(row().w_full().items_center().justify_between().child(name).child(cancel))
        .children((0..form.arguments.len()).map(|at| argument(s, p, form, at)))
        .child(row().w_full().justify_end().child(act))
}

pub fn view(s: &State, p: &Palette) -> Option<El> {
    match &s.slash.prompt {
        Some(form) => Some(prompt(s, p, form)),
        None => menu(s, p),
    }
}
