//! Settings > Account (`Account.ts`): who the person is, where they are signed in, their passkeys,
//! and how this app connects.

use rune::{El, col, row};

use super::flat::{
    avatar, bad, buttons, copy_row, danger, field, input, line, more, note, page, press_if, primary, rows, section,
    share, soft_button,
};
use super::parts::{icon, label, quiet_button};
use crate::account::{Form, make_token, no_email, remove_passkey, revoke_device, save_profile, toggle};
use crate::app::{State, ago, save_access, save_server, save_token, sign_in_with_browser, sign_out};
use crate::config;
use crate::generated::contract::{Device, Passkey, Role};
use crate::generated::icons;
use crate::generated::tokens::Palette;
use crate::theme::sans;

/// "Used 3h ago", or "just now".
fn when(word: &str, at: f64, now: f64) -> String {
    match ago(at, now).as_str() {
        "now" => format!("{word} just now"),
        text => format!("{word} {text} ago"),
    }
}

/// A Unix time in seconds as a day, like "Jan 19".
fn day_of(secs: i64) -> String {
    jiff::Timestamp::from_second(secs)
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%b %-d").to_string())
        .unwrap_or_default()
}

/// Not signed in, or a server that did not answer: the way in, and nothing else to read first.
fn signed_out(s: &State, p: &Palette) -> El {
    let title = if config::token().is_some() { "Farstep did not answer" } else { "Sign in" };
    let sub = if config::token().is_some() {
        "Check the server under Connection details, or sign in again."
    } else {
        "Your browser signs you in and sends you back here."
    };
    section(p, title, None, [note(p, sub).mb(10.0), browser_form(s, p)])
}

fn browser_form(s: &State, p: &Palette) -> El {
    let address = input(p, "web-address", "Web app address", &s.web_address, true, "https://")
        .on_edit(|s: &mut State| &mut s.web_address)
        .on_submit(|s: &mut State, _| sign_in_with_browser(s));
    let button =
        if s.browser_sign_in.is_some() { soft_button(p, "Cancel") } else { primary(p, "Sign in with browser") };
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(share(address))
        .child(button.key("browser-sign-in").on_press(sign_in_with_browser))
}

fn profile(s: &State, p: &Palette) -> El {
    let Some(me) = &s.data.me else {
        return if s.data.loaded { signed_out(s, p) } else { note(p, "Loading") };
    };
    let editing = s.account.form == Some(Form::Profile);
    let email = if no_email(&me.email) { "No email yet" } else { &me.email };
    let role = if me.role == Role::Admin { "Admin" } else { "Member" };
    let edit = (!editing)
        .then(|| soft_button(p, "Edit").key("profile-edit").on_press(|s: &mut State| toggle(s, Form::Profile)));
    let head = row()
        .w_full()
        .gap(16.0)
        .items_center()
        .child(avatar(p, &me.name, 56.0))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label(&me.name, sans(17.0, 25.5, 600.0), p.ink.c()).truncate())
                .child(note(p, format!("{email} · {role}"))),
        )
        .children(edit);
    let form = editing.then(|| {
        let name = input(p, "profile-name", "Name", &s.account.name, false, "")
            .on_edit(|s: &mut State| &mut s.account.name)
            .on_submit(|s: &mut State, _| save_profile(s));
        let email = input(p, "profile-email", "Email", &s.account.email, false, "you@example.com")
            .on_edit(|s: &mut State| &mut s.account.email)
            .on_submit(|s: &mut State, _| save_profile(s));
        let ready = !s.account.busy && !s.account.name.text.trim().is_empty();
        col()
            .w_full()
            .pt(14.0)
            .child(row().w_full().gap(16.0).child(share(field(p, "Name", name))).child(share(field(p, "Email", email))))
            .child(buttons([
                press_if(ready, primary(p, "Save").key("profile-save"), save_profile),
                quiet_button(p, "Cancel").key("profile-cancel").on_press(|s: &mut State| toggle(s, Form::Profile)),
            ]))
    });
    col().w_full().child(head).children(form)
}

fn device_row(s: &State, p: &Palette, device: &Device) -> El {
    let glyph =
        if device.name.contains("Mac") && !device.name.contains(" on ") { &icons::LAPTOP } else { &icons::GLOBE };
    let sub = if device.current { "This device".to_owned() } else { when("Used", device.last_used_at.0, s.now) };
    let id = device.id.clone();
    let button = quiet_button(p, "Sign out").key(format!("device-{id}"));
    let button = if device.current {
        button.on_press(sign_out)
    } else {
        button.on_press(move |s: &mut State| revoke_device(s, id.clone()))
    };
    line(p, Some(icon(glyph, 18.0, p.ink2.c())), &device.name, &sub, [button])
}

fn devices(s: &State, p: &Palette) -> El {
    let adding = s.account.form == Some(Form::Token);
    let open = if adding { quiet_button(p, "Cancel") } else { soft_button(p, "Make a token") };
    let add = line(
        p,
        None,
        "Add another device",
        "Open Farstep there and sign in. The CLI needs a token.",
        [open.key("new-token").on_press(|s: &mut State| toggle(s, Form::Token))],
    );
    let form = adding.then(|| {
        let name = input(
            p,
            "token-name",
            "What the token is for",
            &s.account.text,
            false,
            "What it is for, such as Work laptop CLI",
        )
        .on_edit(|s: &mut State| &mut s.account.text)
        .on_submit(|s: &mut State, _| make_token(s));
        row().w_full().gap(8.0).items_center().child(share(name)).child(press_if(
            !s.account.busy,
            primary(p, "Make it").key("token-make"),
            make_token,
        ))
    });
    let made = s.account.token.as_ref().map(|token| {
        col()
            .w_full()
            .gap(6.0)
            .child(copy_row(s, p, "device-token", token))
            .child(note(p, "Shown once. Paste it where the app or CLI asks for a token."))
    });
    let list = rows(p, s.data.devices.iter().map(|device| device_row(s, p, device)).chain([add]));
    section(p, "Signed in on", None, [Some(list), form, made].into_iter().flatten())
}

fn passkey_row(s: &State, p: &Palette, passkey: &Passkey) -> El {
    let id = passkey.id.clone();
    let side = if s.account.confirm.as_ref() == Some(&passkey.id) {
        vec![
            danger(p, "Remove").key("passkey-yes").on_press(move |s: &mut State| remove_passkey(s, id.clone())),
            quiet_button(p, "Keep").key("passkey-no").on_press(|s: &mut State| s.account.confirm = None),
        ]
    } else {
        vec![
            quiet_button(p, "Remove")
                .key(format!("passkey-{id}"))
                .on_press(move |s: &mut State| s.account.confirm = Some(id.clone())),
        ]
    };
    let added = when("Added", passkey.created_at.0, s.now);
    line(p, Some(icon(&icons::KEY, 18.0, p.ink2.c())), &passkey.name, &added, side)
}

/// A passkey belongs to the web app's address, so only a browser can make one.
fn passkeys(s: &State, p: &Palette) -> El {
    let add = match config::web_url() {
        Some(web) => soft_button(p, "Add a passkey in your browser").key("passkey-add").on_press(
            move |_: &mut State, tx: &mut rune::Tx| {
                let _ = tx.open_url_redacted(&format!("{}/settings/account", web.trim_end_matches('/')));
            },
        ),
        None => note(p, "Add a passkey on the web, in Settings > Account."),
    };
    let list = rows(p, s.data.passkeys.iter().map(|passkey| passkey_row(s, p, passkey)));
    section(p, "Passkeys", None, [list, buttons([add])])
}

fn part(p: &Palette, title: &str, sub: &str, children: impl IntoIterator<Item = El>) -> El {
    col()
        .w_full()
        .gap(8.0)
        .child(col().w_full().child(label(title, sans(14.0, 21.0, 500.0), p.ink.c())).child(note(p, sub)))
        .child(row().w_full().gap(8.0).items_center().children(children))
}

/// `ConnectionDetails`: what almost nobody needs, folded away.
fn details(s: &State, p: &Palette) -> El {
    let fold = more(p, "Connection details", s.account.details)
        .key("connection-details")
        .on_press(|s: &mut State| s.account.details = !s.account.details);
    if !s.account.details {
        return row().w_full().child(fold);
    }
    let server = input(p, "server", "Server", &s.server, true, "https://")
        .on_edit(|s: &mut State| &mut s.server)
        .on_submit(|s: &mut State, _| save_server(s));
    let server = part(
        p,
        "Server",
        "The address of your Farstep's API.",
        [share(server), soft_button(p, "Save").key("server-save").on_press(save_server)],
    );
    // The token is a secret: it shows only on request, and can be typed over then.
    let show =
        soft_button(p, if s.show_token { "Hide" } else { "Show" }).key("token-show").on_press(|s: &mut State| {
            s.show_token = !s.show_token;
            s.token_edit = rune::TextEdit::new(config::token().unwrap_or_default());
        });
    let hidden = if config::token().is_some() { "Saved. Press Show to see or change it." } else { "Not signed in." };
    let token = if s.show_token {
        let token = input(p, "token", "Token", &s.token_edit, true, "Paste a token")
            .on_edit(|s: &mut State| &mut s.token_edit)
            .on_submit(|s: &mut State, _| save_token(s));
        vec![share(token), show, soft_button(p, "Save").key("token-save").on_press(save_token)]
    } else {
        vec![share(note(p, hidden)), show]
    };
    let token = part(p, "Token", "What this Mac signs in with. Keep it private.", token);
    let access = match config::access_signed_in() {
        Some((true, exp)) => format!("Signed in with Cloudflare Access until {}.", day_of(exp)),
        Some((false, _)) => "Your Cloudflare Access sign-in ran out. Sign in again.".into(),
        None => "Sets the server and the token, and signs in to Cloudflare Access if you use it.".into(),
    };
    let browser = col()
        .w_full()
        .gap(8.0)
        .child(col().child(label("Sign in with browser", sans(14.0, 21.0, 500.0), p.ink.c())).child(note(p, access)))
        .child(browser_form(s, p));
    let id = input(p, "access-id", "Access client ID", &s.access_id, true, "Client ID")
        .on_edit(|s: &mut State| &mut s.access_id)
        .on_submit(|s: &mut State, _| save_access(s));
    let saved = config::read().access_client_secret.is_some();
    let secret = input(
        p,
        "access-secret",
        "Access client secret",
        &s.access_secret,
        true,
        if saved { "Secret saved" } else { "Client secret" },
    )
    .secure()
    .on_edit(|s: &mut State| &mut s.access_secret)
    .on_submit(|s: &mut State, _| save_access(s));
    let service = part(
        p,
        "Cloudflare Access service token",
        "For when a browser cannot sign in. Leave the ID empty to clear it.",
        [share(id), share(secret), soft_button(p, "Save").key("access-save").on_press(save_access)],
    );
    col().w_full().gap(20.0).child(row().w_full().child(fold)).children([browser, server, token, service])
}

pub fn view(s: &State, p: &Palette) -> El {
    let known = s.data.me.is_some();
    let quiet = |notice: &Option<String>| notice.as_ref().map(|notice| note(p, notice));
    let failed = s.account.notice.as_ref().map(|notice| bad(p, notice));
    let lists = known.then(|| [devices(s, p), passkeys(s, p)]).into_iter().flatten();
    page(
        "account-page",
        [profile(s, p)].into_iter().chain(failed).chain(quiet(&s.device_notice)).chain(lists).chain([details(s, p)]),
    )
}
