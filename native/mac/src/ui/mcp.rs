//! The person's MCP connections (`Mcp.ts`) on the Plugins page: every sign-in and token is here
//! once, for all projects. And the events of a server that start threads (`McpEvents.ts`).

use rune::{El, Tx, col, row};

use super::flat::{field, input, share};
use super::general::select_box;
use super::parts::{button, elevate, icon, label, list_box, quiet_button};
use super::plugins::{connection_line, failure, part_head};
use crate::app::{State, ago};
use crate::generated::contract::{
    McpConnection, McpConnectionAuth, McpConnectionStatus, McpEventSubscription, McpEventSubscriptionDelivery,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::plugins::{ACCESS, Access, Form, check, close_form, open_form, remove, replace, save_form, start_sign_in};
use crate::select::Options;
use crate::theme::{mono, sans};

/// "LI" for linear (`monogram`).
pub fn monogram(name: &str) -> String {
    let letters: String = name.chars().filter(char::is_ascii_alphanumeric).take(2).collect();
    if letters.is_empty() { "MC".into() } else { letters.to_uppercase() }
}

pub fn short_url(url: &str) -> &str {
    url.trim_start_matches("https://").trim_start_matches("http://")
}

pub fn status_text(connection: &McpConnection) -> String {
    match connection.status {
        McpConnectionStatus::Pending => "Needs sign-in".into(),
        McpConnectionStatus::Expired => "Paused".into(),
        McpConnectionStatus::Active => match connection.tools.as_ref().and_then(Option::as_ref).map_or(0, Vec::len) {
            0 => "Connected".into(),
            1 => "1 tool".into(),
            n => format!("{n} tools"),
        },
    }
}

/// `.empty`: what a connection is, before there is one.
fn empty(p: &Palette) -> El {
    let what = "Add an MCP server, such as Sentry or Notion, and agents can use its tools. If it needs a sign-in, \
                you do it once, here.";
    col()
        .w_full()
        .py(48.0)
        .gap(6.0)
        .items_center()
        .child(label("No connections yet", sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()))
        .child(label(what, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wrap().max_w(520.0))
}

fn lock_note(p: &Palette) -> El {
    let text =
        "Tokens stay outside the workspace. Threads reach each server through a gateway address with no token in it.";
    row()
        .w_full()
        .py(12.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(icon(&icons::LOCK, 15.0, p.ink3.c()).mt(1.0))
        .child(label(text, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap().grow(1.0).flex_basis(0.0).min_w(0.0))
}

pub fn view(s: &State, p: &Palette) -> Vec<El> {
    let page = &s.plugins;
    let add = page.form.is_none().then(|| button(p, "Add connection", true, 36.0).key("mcp-add").on_press(open_form));
    let sub = "Yours, with your sign-ins. Each project uses all of them, or only what you choose for it.";
    let mut parts = part_head(p, "MCP connections", sub, add).to_vec();
    match &page.form {
        Some(draft) => parts.push(form(s, p, draft)),
        None => parts.extend(failure(p, page.notice.as_ref())),
    }
    match &s.data.connections {
        Some(connections) if !connections.is_empty() => {
            parts.push(list_box(p, connections.iter().map(|connection| connection_row(s, p, connection))));
        }
        Some(_) if page.form.is_some() => {}
        Some(_) => parts.push(empty(p)),
        None => {
            let text = if s.data.loaded { "The connections could not be loaded." } else { "Loading" };
            parts.push(label(text, sans(14.0, 21.0, 400.0), p.ink3.c()));
        }
    }
    parts.push(lock_note(p));
    parts
}

/// The form that is open. Its fields are on screen only while it is.
fn edit(s: &mut State) -> &mut Form {
    s.plugins.form.get_or_insert_default()
}

fn pick_access(s: &mut State, tx: &mut Tx, now: Access) {
    let items: Vec<(String, String)> =
        ACCESS.iter().map(|(_, name, _)| ((*name).to_owned(), (*name).to_owned())).collect();
    let chosen = ACCESS.iter().find(|(access, ..)| *access == now).map_or("", |(_, name, _)| *name);
    crate::select::open(s, tx, "mcp-access", Options::new(items, chosen), |s: &mut State, picked| {
        if let Some((access, ..)) = ACCESS.iter().find(|(_, name, _)| *name == picked) {
            edit(s).access = *access;
        }
    });
}

/// `.mcp-form`.
fn form(s: &State, p: &Palette, draft: &Form) -> El {
    let hint = |text: &str| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap();
    let pair = |left: El, right: El| row().w_full().gap(16.0).child(share(left)).child(share(right));
    let name = if draft.replacing {
        // The name says which connection gets the new secret.
        label(&draft.name.text, mono(13.0, 38.0, 400.0), p.ink.c())
    } else {
        input(p, "mcp-name", "Name", &draft.name, true, "linear")
            .on_edit(|s: &mut State| &mut edit(s).name)
            .on_submit(|s: &mut State, _| save_form(s))
    };
    let url = input(p, "mcp-url", "Server URL", &draft.url, true, "https://mcp.example.com/mcp")
        .on_edit(|s: &mut State| &mut edit(s).url)
        .on_submit(|s: &mut State, _| save_form(s));
    let (now, title, about) = ACCESS[ACCESS.iter().position(|(access, ..)| *access == draft.access).unwrap_or(0)];
    let access = col()
        .w_full()
        .gap(6.0)
        .child(field(
            p,
            "Access",
            select_box(p, title).key("mcp-access").on_press(move |s: &mut State, tx: &mut Tx| pick_access(s, tx, now)),
        ))
        .child(hint(about))
        .children((now == Access::Client).then(|| {
            let address = format!("{}/mcp/callback", crate::config::api_url().trim_end_matches('/'));
            label(address, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink2.c()).selectable(true).wrap_anywhere()
        }));
    let secret = match now {
        Access::Auto => None,
        Access::Token => Some(field(
            p,
            "Token",
            input(p, "mcp-token", "Token", &draft.token, true, "")
                .secure()
                .on_edit(|s: &mut State| &mut edit(s).token)
                .on_submit(|s: &mut State, _| save_form(s)),
        )),
        Access::Client | Access::App => {
            let id = input(p, "mcp-client-id", "Client ID", &draft.client_id, true, "")
                .on_edit(|s: &mut State| &mut edit(s).client_id)
                .on_submit(|s: &mut State, _| save_form(s));
            let none = if now == Access::Client { "Empty if the app has none" } else { "" };
            let secret = input(p, "mcp-client-secret", "Client secret", &draft.client_secret, true, none)
                .secure()
                .on_edit(|s: &mut State| &mut edit(s).client_secret)
                .on_submit(|s: &mut State, _| save_form(s));
            Some(pair(field(p, "Client ID", id), field(p, "Client secret", secret)))
        }
    };
    let save = match (s.plugins.busy, draft.replacing) {
        (true, _) => "Saving",
        (false, true) => "Save",
        (false, false) => "Add connection",
    };
    let foot = row()
        .w_full()
        .gap(8.0)
        .justify_end()
        .items_center()
        .children(
            failure(p, s.plugins.notice.as_ref()).map(|why| row().grow(1.0).flex_basis(0.0).min_w(0.0).child(why)),
        )
        .child(quiet_button(p, "Cancel").key("mcp-cancel").on_press(close_form))
        .child(button(p, save, true, 36.0).key("mcp-save").on_press(save_form));
    elevate(col().w_full().py(18.0).px(20.0).gap(14.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .child(pair(field(p, "Name", name), field(p, "Server URL", url)))
        .child(access)
        .children(secret)
        .child(foot)
}

/// The buttons of a connection: what it needs first, then Check, the other way in, and Remove.
fn actions(p: &Palette, connection: &McpConnection) -> El {
    let needs_you = connection.status != McpConnectionStatus::Active;
    let app = connection.app == Some(Some(true));
    let oauth = connection.auth == Some(Some(McpConnectionAuth::Oauth)) && !app;
    let id = || connection.id.clone();
    let way_in = if oauth {
        let id = id();
        let text = if connection.status == McpConnectionStatus::Pending { "Sign in" } else { "Sign in again" };
        button(p, text, needs_you, 36.0).on_press(move |s: &mut State| start_sign_in(s, id.clone()))
    } else {
        let text = match (needs_you, app) {
            (true, true) => "Replace credentials",
            (true, false) => "Replace token",
            (false, true) => "Change credentials",
            (false, false) => "Change token",
        };
        let connection = connection.clone();
        button(p, text, needs_you, 36.0).on_press(move |s: &mut State| replace(s, &connection))
    }
    .key(format!("mcp-in-{}", connection.name));
    let (checked, gone) = (id(), id());
    let check = button(p, "Check", false, 36.0)
        .key(format!("mcp-check-{}", connection.name))
        .on_press(move |s: &mut State| check(s, checked.clone()));
    let remove = quiet_button(p, "Remove")
        .key(format!("mcp-remove-{}", connection.name))
        .on_press(move |s: &mut State| remove(s, gone.clone()));
    let first = if needs_you { [way_in, check] } else { [check, way_in] };
    row().gap(8.0).items_center().children(first).child(remove)
}

/// `.mcp-signin`: the page that signs in opens in the browser; then the connection is checked.
fn sign_in(p: &Palette, connection_id: &str, url: &str) -> El {
    let (id, url) = (connection_id.to_owned(), url.to_owned());
    let text = "Finish the sign-in in the browser, then check the connection.";
    let open = button(p, "Open sign-in page", true, 36.0).key("mcp-sign-in-open").on_press(
        move |_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&url);
        },
    );
    let done = button(p, "I signed in", false, 36.0)
        .key("mcp-sign-in-done")
        .on_press(move |s: &mut State| check(s, id.clone()));
    let cancel = quiet_button(p, "Cancel").on_press(|s: &mut State| s.plugins.sign_in = None);
    col()
        .w_full()
        .gap(10.0)
        .child(label(text, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap())
        .child(row().gap(8.0).items_center().children([open, done, cancel]))
}

fn connection_row(s: &State, p: &Palette, connection: &McpConnection) -> El {
    let needs_you = connection.status != McpConnectionStatus::Active;
    let main = connection_line(p, connection, status_text(connection), needs_you).child(actions(p, connection));

    // The detail lines sit under the name, past the tile (`grid-column: 2 / -1`).
    let error = connection.error.as_ref().and_then(Option::as_ref);
    let error = error.map(|error| label(error, sans(13.0, 19.5, 400.0), p.danger.c()).wrap());
    let signing = s.plugins.sign_in.as_ref().filter(|(id, _)| *id == connection.id);
    let signing = signing.map(|(id, url)| sign_in(p, id, url));
    let tools = connection.tools.as_ref().and_then(Option::as_deref).unwrap_or_default();
    let tools = (!tools.is_empty() && !needs_you).then(|| {
        let shown = tools.iter().take(8).map(|tool| {
            row().h(24.0).px(8.0).items_center().radius(tokens::RADIUS_SMALL).fill(p.sunken.c()).child(label(
                tool,
                mono(tokens::TYPE_CODE, 16.0, 400.0),
                p.ink2.c(),
            ))
        });
        let more = (tools.len() > 8)
            .then(|| label(format!("+{}", tools.len() - 8), sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c()));
        row().w_full().gap(6.0).items_center().flex_wrap().children(shown).children(more)
    });
    let details = [error, signing, tools].into_iter().flatten().map(|part| col().w_full().pl(48.0).child(part));
    let body = col().key(connection.id.clone()).w_full().py(14.0).px(16.0).gap(14.0);
    let body = if needs_you { body.fill(p.sunken.c()) } else { body };
    body.child(main).children(details)
}

/// `.mcp-events`: what the server reports that starts a thread in this project.
pub fn events(s: &State, p: &Palette, connection_id: &str) -> Option<El> {
    let subscriptions: Vec<&McpEventSubscription> =
        s.data.mcp_subscriptions.iter().filter(|item| item.connection_id == connection_id).collect();
    if subscriptions.is_empty() {
        return None;
    }
    let hint = sans(tokens::TYPE_META, 18.75, 400.0);
    let rows = subscriptions.into_iter().map(|subscription| {
        let delivery = match subscription.delivery {
            McpEventSubscriptionDelivery::Webhook => "Pushed by the server",
            McpEventSubscriptionDelivery::Poll => "Checked every few minutes",
        };
        let last = match &subscription.last_event_at {
            None => "no events yet".to_owned(),
            Some(at) => format!("last event {}", ago(at.0, s.now)),
        };
        let main = col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .gap(2.0)
            .child(label(&subscription.event, mono(13.0, 19.5, 400.0), p.ink.c()))
            .child(label(&subscription.instructions, hint, p.ink3.c()).wrap())
            .child(label(format!("{delivery} · {last}"), hint, p.ink3.c()))
            .children(subscription.error.as_ref().map(|error| label(error, hint, p.danger.c()).wrap()));
        let id = subscription.id.clone();
        let stop = quiet_button(p, "Stop")
            .key(format!("event-stop-{id}"))
            .on_press(move |s: &mut State| crate::plugins::stop_event(s, id.clone()));
        row().key(subscription.id.clone()).w_full().gap(12.0).items_center().child(main).child(stop)
    });
    Some(
        col()
            .w_full()
            .pt(10.0)
            .gap(8.0)
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .border_layout()
            .child(label("Events", sans(tokens::TYPE_META, 18.75, 500.0), p.ink2.c()))
            .children(rows),
    )
}
