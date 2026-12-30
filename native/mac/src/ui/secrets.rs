//! The fields of a network secret (`SecretForm.ts`), and the prompt for a key in a chat
//! (`SecretPrompt.ts`).

use super::parts::Words as _;
use std::rc::Rc;

use rune::{El, TextEdit, Tx, col, row};

use super::flat::{self, field, input, share};
use super::general::select_box;
use super::parts::{button, elevate, icon, icon_button, label, quiet_button};
use crate::app::State;
use crate::beside::on_side;
use crate::generated::contract::NetworkSecret;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::secrets::{self, Header, KINDS, Kind, Prompt, SecretForm, hosts_of};
use crate::select::Options;
use crate::theme::{mono, sans};

const WITHOUT: &str = "Go on without it";
const STORED: &str = "••••••••";

/// Where a form is kept, and what Return does in it.
#[derive(Clone)]
pub struct Place {
    /// What the keys of its fields start with.
    pub key: String,
    pub form: Rc<dyn Fn(&mut State) -> &mut SecretForm>,
    pub submit: Rc<dyn Fn(&mut State)>,
}

type Part = fn(&mut SecretForm) -> &mut TextEdit;

fn text(p: &Palette, at: &Place, name: &str, title: &str, now: &TextEdit, hint: &str, part: Part) -> El {
    let (form, submit) = (at.form.clone(), at.submit.clone());
    let input = input(p, "", title, now, true, hint)
        .key(format!("{}-{name}", at.key))
        .on_edit(move |s: &mut State| part(form(s)))
        .on_submit(move |s: &mut State, _| submit(s));
    field(p, title, input)
}

fn id_of(row: &Header) -> &str {
    if row.id.is_empty() { "first" } else { &row.id }
}

type Cell = fn(&mut Header) -> &mut TextEdit;

fn cell(
    p: &Palette,
    at: &Place,
    (index, id): (usize, &str),
    title: &str,
    now: &TextEdit,
    hint: &str,
    part: Cell,
) -> El {
    let (form, submit) = (at.form.clone(), at.submit.clone());
    let name = title.split(' ').next().unwrap_or_default().to_lowercase();
    input(p, "", title, now, true, hint)
        .key(format!("{}-{name}-{id}", at.key))
        .on_edit(move |s: &mut State| {
            let headers = &mut form(s).headers;
            let last = headers.len() - 1;
            part(&mut headers[index.min(last)])
        })
        .on_submit(move |s: &mut State, _| submit(s))
}

/// The field for the value of a header, whose text shows as dots.
pub fn value(p: &Palette, at: &Place, index: usize, one: &Header, title: &str, stored: bool) -> El {
    let hint = if stored { STORED } else { "Paste the key" };
    let (form, submit) = (at.form.clone(), at.submit.clone());
    let field = input(p, "", title, &one.value, true, hint)
        .secure()
        .key(format!("{}-value-{}", at.key, id_of(one)))
        .on_edit(move |s: &mut State| {
            let form = form(s);
            form.problem = None;
            let last = form.headers.len() - 1;
            &mut form.headers[index.min(last)].value
        })
        .on_submit(move |s: &mut State, _| submit(s));
    super::flat::field(p, title, field)
}

fn noted(p: &Palette, field: El, note: &str) -> El {
    col().w_full().gap(6.0).child(field).child(small(p, note))
}

fn small(p: &Palette, note: &str) -> El {
    label(note, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps().w_full()
}

fn header_rows(p: &Palette, at: &Place, now: &SecretForm) -> El {
    let stored = now.editing.is_some();
    let rows = now.headers.iter().enumerate().map(|(index, one)| {
        let id = id_of(one);
        let form = at.form.clone();
        let name = cell(p, at, (index, id), "Header name", &one.header, "X-API-Key", |row| &mut row.header);
        let prefix = cell(p, at, (index, id), "Prefix", &one.prefix, "", |row| &mut row.prefix);
        let remove = (now.headers.len() > 1).then(|| {
            icon_button(p, &icons::CLOSE)
                .key(format!("{}-remove-{id}", at.key))
                .label(format!("Remove the header {}", one.header.text))
                .help("Remove this header")
                .on_press(move |s: &mut State| form(s).remove_header(index))
        });
        row()
            .w_full()
            .gap(10.0)
            .items_end()
            .child(share(field(p, "Header name", name)))
            .child(share(field(p, "Prefix", prefix)))
            .child(share(value(p, at, index, one, "Value", stored && one.stored)))
            .children(remove)
    });
    let form = at.form.clone();
    let add = row()
        .key(format!("{}-add", at.key))
        .self_start()
        .gap(6.0)
        .items_center()
        .child(icon(&icons::PLUS_W2, 14.0, p.ink2.c()))
        .child(label("Add header", sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink2.c()))
        .on_press(move |s: &mut State| form(s).add_header());
    let about = "Farstep adds them to each request to these websites. Use the header name from the API's docs, such as \
                 Authorization or X-API-Key. Leave Prefix empty if the API takes the key alone.";
    col().w_full().gap(8.0).child(field(p, "Custom headers", small(p, about))).children(rows).child(add)
}

/// `secretFields`. A secret that is there keeps its name: agents and checks know it by that.
pub fn fields(p: &Palette, at: &Place, now: &SecretForm, named: bool) -> El {
    let name = named.then(|| {
        let field = text(p, at, "name", "Name", &now.name, "STRIPE_API_KEY", |form| &mut form.name);
        noted(p, field, "Agents see the name and the websites, never the value.")
    });
    let kind = KINDS.iter().find(|(kind, _)| *kind == now.kind).map_or("", |(_, name)| name);
    let anchor = format!("{}-kind", at.key);
    let (form, chosen) = (at.form.clone(), kind.to_owned());
    let kinds =
        select_box(p, kind).key(anchor.clone()).label("Secret type").on_press(move |s: &mut State, tx: &mut Tx| {
            let form = form.clone();
            let items = KINDS.map(|(_, name)| (name, name));
            crate::select::open(s, tx, anchor.as_str(), Options::new(items, chosen.as_str()), move |s, picked| {
                if let Some((kind, _)) = KINDS.iter().find(|(_, name)| *name == picked) {
                    form(s).set_kind(*kind);
                }
            });
        });
    let websites = text(p, at, "host", "Allowed websites", &now.websites, "api.example.com", |form| &mut form.websites);
    let paths = text(p, at, "paths", "Path prefixes (optional)", &now.paths, "/api/v1/", |form| &mut form.paths);
    let values = match now.headers.first() {
        Some(first) if now.kind == Kind::Basic => {
            let user = text(p, at, "user", "User name", &now.user, "", |form| &mut form.user);
            let password = value(p, at, 0, first, "Password", now.editing.is_some());
            row().w_full().gap(12.0).child(share(user)).child(share(password))
        }
        _ => header_rows(p, at, now),
    };
    let form = at.form.clone();
    let glyph = if now.example { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
    let toggle = row()
        .key(format!("{}-example", at.key))
        .self_start()
        .gap(6.0)
        .items_center()
        .child(icon(glyph, 13.0, p.ink3.c()))
        .child(label("See what a request looks like", sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            tx.instant();
            let form = form(s);
            form.example = !form.example;
        });
    let example = now.example.then(|| {
        row()
            .w_full()
            .py(12.0)
            .px(14.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.raised.c())
            .border(1.0, p.line.c())
            .child(label(now.curl(), mono(tokens::TYPE_CODE, 20.0, 400.0), p.ink2.c()).wraps().selectable(true))
    });
    col()
        .w_full()
        .gap(16.0)
        .children(name)
        .child(field(p, "Secret type", kinds))
        .child(noted(
            p,
            websites,
            "Farstep sends the key only to these websites. For all subdomains, use * at the start (*.example.com).",
        ))
        .child(noted(p, paths, "Only requests under these paths get the key. Leave it empty for the whole website."))
        .child(values)
        .child(col().w_full().gap(8.0).child(toggle).children(example))
}

/// The prompt for a key, open or closed. `saved`: how it was closed.
pub fn prompt(s: &State, p: &Palette, id: &str, message: &str, secret: &NetworkSecret, saved: Option<bool>) -> El {
    let (question, reason) = message.split_once("\n\n").unwrap_or((message, ""));
    let small = sans(tokens::TYPE_CONTROL, 19.5, 400.0);
    let none = Prompt::of(secret);
    let now = s.prompts.get(id).unwrap_or(&none);
    if let Some(saved) = saved.or(now.given.then_some(true)) {
        let ended = if saved { "The key is saved. The agent does not see it." } else { "No key was added here." };
        return col()
            .w_full()
            .py(10.0)
            .px(14.0)
            .gap(2.0)
            .radius(tokens::RADIUS_CARD)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(label(question, sans(tokens::TYPE_UI, 21.0, 500.0), p.ink3.c()).wraps().w_full())
            .child(
                row()
                    .gap(6.0)
                    .items_center()
                    .children(saved.then(|| icon(&icons::CHECK_W2, 14.0, p.ink3.c())))
                    .child(label(ended, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())),
            );
    }
    let right = s.right;
    let (input, start) = (id.to_owned(), secret.clone());
    let sent = id.to_owned();
    let place = Place {
        key: s.at(&format!("key-{id}")),
        form: Rc::new(move |s| {
            &mut s.side(right).prompts.entry(input.clone()).or_insert_with(|| Prompt::of(&start)).form
        }),
        submit: Rc::new(move |s| on_side(s, right, |s| secrets::give(s, &sent))),
    };
    let body = if now.place {
        fields(p, &place, &now.form, false)
    } else {
        let alone = now.form.headers.len() == 1;
        col().w_full().gap(12.0).children(now.form.headers.iter().enumerate().map(|(index, one)| {
            let title = match now.form.kind {
                Kind::Basic => format!("Password of {}", now.form.user.text),
                _ if alone => "Key".to_owned(),
                _ => one.header.text.to_string(),
            };
            value(p, &place, index, one, &title, false)
        }))
    };
    let to = if now.place { "these websites".to_owned() } else { hosts_of(secret).join(" and ") };
    let safe = row().w_full().gap(8.0).items_start().child(icon(&icons::LOCK, 14.0, p.ink3.c()).mt(2.0)).child(
        label(
            format!("Farstep stores the key encrypted and adds it to requests to {to} only. The agent never sees it."),
            small,
            p.ink3.c(),
        )
        .wraps()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0),
    );
    let key = |name: &str| s.at(&format!("key-{id}-{name}"));
    let (flip, first) = (id.to_owned(), secret.clone());
    let change = quiet_button(p, if now.place { "Show only the key" } else { "Change where it goes" })
        .key(key("place"))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            tx.instant();
            let prompt = s.prompts.entry(flip.clone()).or_insert_with(|| Prompt::of(&first));
            prompt.place = !prompt.place;
        });
    let other = id.to_owned();
    let without = quiet_button(p, WITHOUT).key(key("without")).on_press(move |s: &mut State| {
        s.prompts.remove(&other);
        s.answers_sent.insert(other.clone(), WITHOUT.to_owned());
        crate::mcp_input::choose(s, &other, WITHOUT);
    });
    let of = id.to_owned();
    let save = button(p, if now.saving { "Saving" } else { "Save key" }, true, 32.0)
        .key(key("save"))
        .on_press(move |s: &mut State| secrets::give(s, &of));
    let failed = s.inputs.get(id).and_then(|answering| answering.error.as_deref()).map(str::to_owned);
    let card = col().w_full().padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    elevate(card, p.card)
        .child(label(question, sans(tokens::TYPE_PROSE, 21.7, 600.0), p.ink.c()).wraps().selectable(true).w_full())
        .children(
            (!reason.is_empty()).then(|| {
                label(reason, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink2.c()).wraps().selectable(true).w_full()
            }),
        )
        .child(body)
        .child(safe)
        .children(now.form.problem.clone().or(failed).map(|why| flat::bad(p, why)))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .flex_wrap()
                .items_center()
                .child(change)
                .child(row().grow(1.0))
                .child(without)
                .child(save),
        )
}
