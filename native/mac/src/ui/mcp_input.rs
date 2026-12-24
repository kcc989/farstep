//! The card where the person answers an MCP server (`McpInputCard`): a form, a page to open, or
//! a model request to approve.

use rune::{El, PopupMenu, TextEdit, Tx, col, el, row, text_input};

use super::general::{field_box, select_box};
use super::parts::{button, elevate, icon, label, quiet_button};
use crate::app::State;
use crate::generated::contract::{EntryMcpInputDoneAction, McpInputRequest, McpInputRequestMode};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::mcp_input::{Answering, Field, Kind, decline, fields_of, site_of, submit};
use crate::theme::{mono, sans};

/// One request on show.
pub struct Request<'a> {
    pub input_id: &'a str,
    pub server: &'a str,
    pub tool: &'a str,
    pub requests: &'a [McpInputRequest],
    pub done: Option<EntryMcpInputDoneAction>,
}

fn hint(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_META, tokens::TYPE_META * tokens::TYPE_UI_LEADING, 400.0), p.ink3.c())
        .wrap_anywhere()
        .shrink()
}

/// The changes to one request, made when the person first touches it.
fn change<'a>(s: &'a mut State, input_id: &str) -> &'a mut Answering {
    s.inputs.entry(input_id.to_owned()).or_default()
}

/// `.check-row`: a checkbox and its name.
pub fn check(p: &Palette, name: &str, on: bool) -> El {
    let mark = el().size(16.0, 16.0).center().radius(4.0);
    let mark = if on {
        mark.fill(p.primary.c()).child(icon(&icons::CHECK_W24, 12.0, p.on_primary.c()))
    } else {
        mark.fill(p.raised.c()).border(1.0, p.ink3.c())
    };
    row().gap(8.0).items_center().child(mark).child(label(name, sans(14.0, 21.0, 400.0), p.ink.c()))
}

fn field(s: &State, p: &Palette, input_id: &str, key: &str, field: &Field, value: &TextEdit, closed: bool) -> El {
    let title = |text: String| label(text, sans(14.0, 21.0, 600.0), p.ink.c());
    let id = s.at(&format!("input-{input_id}-{key}-{}", field.name));
    let note = field.hint.as_deref().map(|text| hint(p, text));
    let (input, request, own) = (input_id.to_owned(), key.to_owned(), field.clone());
    let named = if field.required { format!("{} *", field.title) } else { field.title.clone() };
    let control = match field.kind {
        Kind::Boolean => {
            let on = value.text == "true";
            let row = check(p, &field.title, on);
            let row = if closed {
                row
            } else {
                row.key(id).on_press(move |s: &mut State| change(s, &input).set(&request, &own, (!on).to_string()))
            };
            return col().w_full().gap(6.0).child(row.self_start()).children(note);
        }
        Kind::Multi => {
            let chosen: Vec<&str> = value.text.lines().collect();
            let rows = field.options.iter().map(|(option, name)| {
                let row = check(p, name, chosen.contains(&option.as_str())).self_start();
                if closed {
                    return row;
                }
                let (input, request, own, option) = (input.clone(), request.clone(), own.clone(), option.clone());
                row.key(format!("{id}-{option}"))
                    .on_press(move |s: &mut State| change(s, &input).flip(&request, &own, &option))
            });
            col().w_full().gap(6.0).children(rows)
        }
        Kind::Select => {
            let shown = field.options.iter().find(|(option, _)| value.text == *option);
            let boxed = select_box(p, shown.map_or("Choose", |(_, name)| name));
            if closed {
                boxed
            } else {
                let selected = value.text.to_string();
                boxed.key(id.clone()).on_press(move |_: &mut State, tx: &mut Tx| {
                    // The person can take a choice back, as on the web.
                    let items = std::iter::once((String::new(), "Choose".to_owned())).chain(own.options.clone());
                    let (input, request, own) = (input.clone(), request.clone(), own.clone());
                    tx.popup_menu(
                        PopupMenu::picker(items, selected.as_str()),
                        id.as_str(),
                        move |s: &mut State, picked, _| {
                            if let Some(picked) = picked {
                                change(s, &input).set(&request, &own, picked.to_owned());
                            }
                        },
                    );
                })
            }
        }
        Kind::Text | Kind::Number | Kind::Integer => {
            let boxed = field_box(p, 38.0).items_center();
            if closed {
                boxed.child(label(value.text.to_string(), sans(14.0, 21.0, 400.0), p.ink3.c()).truncate())
            } else {
                let right = s.right;
                boxed.child(
                    text_input(value, sans(14.0, 21.0, 400.0))
                        .key(id)
                        .label(field.title.clone())
                        .color(p.ink.c())
                        .on_edit(move |s: &mut State| change(s.side(right), &input).edit(&request, &own))
                        .grow(1.0),
                )
            }
        }
    };
    col().w_full().gap(6.0).child(title(named)).child(control).children(note)
}

fn part(s: &State, p: &Palette, input_id: &str, request: &McpInputRequest, closed: bool) -> El {
    let none = Answering::default();
    let answering = s.inputs.get(input_id).unwrap_or(&none);
    let message =
        label(request.message.clone(), sans(14.0, 21.0, 400.0), p.ink2.c()).wrap_anywhere().selectable(true).w_full();
    let sampling = (request.mode == McpInputRequestMode::Sampling)
        .then(|| hint(p, "It runs on this thread's credential and model. The answer goes back to the server only."));
    let page = (request.mode == McpInputRequestMode::Url).then_some(request.url.as_deref()).flatten().map(|url| {
        let Some(site) = site_of(url) else { return hint(p, "This link can't be opened.") };
        let open = button(p, &format!("Open {site}"), false, 36.0);
        let (input, key, url) = (input_id.to_owned(), request.key.clone(), url.to_owned());
        let open = if closed {
            open
        } else {
            open.key(s.at(&format!("input-{input_id}-{}-open", request.key))).on_press(
                move |s: &mut State, tx: &mut Tx| {
                    let answering = change(s, &input);
                    match tx.open_url_redacted(&url) {
                        Ok(()) => drop(answering.opened.insert(key.clone())),
                        Err(_) => answering.error = Some("The page did not open.".into()),
                    }
                },
            )
        };
        let opened = answering.opened.contains(&request.key);
        let opened = opened.then(|| hint(p, "Opened. Send when you are done there."));
        row().w_full().gap(8.0).items_center().child(open).children(opened)
    });
    let fields = fields_of(request.schema.as_deref());
    let fields =
        fields.iter().map(|own| field(s, p, input_id, &request.key, own, &answering.value(&request.key, own), closed));
    col().w_full().gap(12.0).child(message).children(sampling).children(page).children(fields)
}

pub fn view(s: &State, p: &Palette, Request { input_id, server, tool, requests, done }: Request<'_>) -> El {
    let sent = s.inputs.get(input_id).is_some_and(|answering| answering.sent);
    let closed = done.is_some() || sent;
    let headline = match done {
        None => format!("{server} needs your input to finish {tool}"),
        Some(EntryMcpInputDoneAction::Accept) => format!("You answered {server}"),
        Some(_) => format!("You declined {server}'s request"),
    };
    let (size, corner) = if closed { (28.0, tokens::RADIUS_CONTROL) } else { (40.0, tokens::RADIUS_BUTTON) };
    let letters: String = server.chars().take(2).collect::<String>().to_uppercase();
    let tile = el().size(size, size).center().radius(corner).fill(p.sunken.c()).border(1.0, p.line.c()).child(label(
        letters,
        mono(tokens::TYPE_CODE, 18.75, 600.0),
        p.ink.c(),
    ));
    let ink = if closed { p.ink3 } else { p.ink };
    let headline =
        label(headline, sans(14.0, 21.0, if closed { 500.0 } else { 600.0 }), ink.c()).wrap_anywhere().shrink();
    let head = row().w_full().gap(10.0).items_center().child(tile).child(headline);
    let card = col().w_full().max_w(640.0).gap(12.0).radius(tokens::RADIUS_CARD);
    let card = if closed {
        card.py(10.0).px(14.0).fill(p.sunken.c()).border(1.0, p.line.c())
    } else {
        elevate(card.padding(16.0).fill(p.raised.c()), p.card)
    };
    let card = card.child(head);
    if done.is_some() {
        return card;
    }
    let sampling = requests.iter().any(|request| request.mode == McpInputRequestMode::Sampling);
    let no = quiet_button(p, "Decline").h(36.0).px(14.0);
    let yes = button(
        p,
        if sent {
            "Sending"
        } else if sampling {
            "Approve"
        } else {
            "Send"
        },
        true,
        36.0,
    );
    let (no, yes) = if closed {
        (no.opacity(0.5), yes.opacity(0.5))
    } else {
        let (all, same) = (requests.to_vec(), requests.to_vec());
        let (id, also) = (input_id.to_owned(), input_id.to_owned());
        (
            no.key(s.at(&format!("input-{input_id}-no"))).on_press(move |s: &mut State| decline(s, &id, &all)),
            yes.key(s.at(&format!("input-{input_id}-yes"))).on_press(move |s: &mut State| submit(s, &also, &same)),
        )
    };
    let error = s.inputs.get(input_id).and_then(|answering| answering.error.as_ref());
    let error = error.map(|text| label(text, sans(13.0, 19.5, 400.0), p.danger.c()));
    card.children(requests.iter().map(|request| part(s, p, input_id, request, closed)))
        .child(row().w_full().gap(8.0).items_center().child(el().grow(1.0)).children(error).child(no).child(yes))
}
