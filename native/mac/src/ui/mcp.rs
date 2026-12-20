//! Settings, Project, MCP connections (`Mcp.ts`, `McpEvents.ts`): the servers whose tools
//! every thread of the project can call, and the events that start threads.

use rune::{El, col, el, row};

use super::parts::{button, icon, label, list_box, page_head, quiet_button, settings_page};
use crate::app::{State, ago, run_then_reload};
use crate::generated::contract::{
    CheckMcpConnection, McpConnection, McpConnectionAuth, McpConnectionStatus, McpEventSubscription,
    McpEventSubscriptionDelivery, RemoveMcpConnection, RemoveMcpConnectionPayload,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// "LI" for linear (`monogram`).
fn monogram(name: &str) -> String {
    let letters: String = name.chars().filter(char::is_ascii_alphanumeric).take(2).collect();
    if letters.is_empty() { "MC".into() } else { letters.to_uppercase() }
}

fn status_text(connection: &McpConnection) -> String {
    match connection.status {
        McpConnectionStatus::Pending => "Needs sign-in".into(),
        McpConnectionStatus::Expired => "Paused".into(),
        McpConnectionStatus::Active => match connection.tools.clone().flatten().map_or(0, |tools| tools.len()) {
            0 => "Connected".into(),
            1 => "1 tool".into(),
            n => format!("{n} tools"),
        },
    }
}

pub fn view(s: &State, p: &Palette, project_id: &str) -> El {
    let head = page_head(
        p,
        "MCP connections",
        "Tools every thread in this project can use.",
        Some(button(p, "Add connection", true, 36.0)),
    );
    let connections = s.data.project.as_ref().map(|project| project.mcp.as_slice()).unwrap_or(&[]);
    let body = if connections.is_empty() {
        col()
            .w_full()
            .py(48.0)
            .gap(6.0)
            .items_center()
            .child(label("No connections yet", sans(15.0, 22.5, 600.0), p.ink.c()))
            .child(
                label(
                    "Add an MCP server, such as Linear or Sentry, and every thread in this project can call its tools. \
                     Servers with OAuth sign in from here.",
                    sans(13.5, 20.25, 400.0),
                    p.ink3.c(),
                )
                .wrap()
                .max_w(520.0),
            )
    } else {
        list_box(p, connections.iter().map(|connection| connection_row(s, p, project_id, connection)))
    };
    let note = row()
        .w_full()
        .py(12.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(icon(&icons::LOCK, 15.0, p.ink3.c()).mt(1.0))
        .child(
            label(
                "Tokens stay outside the workspace. Threads reach each server through a gateway address with no token in it.",
                sans(13.0, 19.5, 400.0),
                p.ink2.c(),
            )
            .wrap()
            .grow(1.0),
        );
    let mut items = vec![head, body, note];
    let expired: Vec<&McpConnection> =
        connections.iter().filter(|connection| connection.status == McpConnectionStatus::Expired).collect();
    if !expired.is_empty() {
        let title = match expired.as_slice() {
            [one] => format!("{} is paused", one.name),
            many => format!("{} connections are paused", many.len()),
        };
        items.push(col().w_full().gap(3.0).child(label(title, sans(14.0, 21.0, 600.0), p.ink.c())).child(label(
            "Threads skip these tools until you sign in or replace the token. They keep working without them.",
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        )));
    }
    settings_page(items)
}

fn connection_row(s: &State, p: &Palette, project_id: &str, connection: &McpConnection) -> El {
    let needs_you = connection.status != McpConnectionStatus::Active;
    let oauth = connection.auth == Some(Some(McpConnectionAuth::Oauth));
    let tint = if needs_you { p.signal.c() } else { p.ink2.c() };
    let key = RemoveMcpConnectionPayload { project_id: project_id.to_owned(), connection_id: connection.id.clone() };

    let mut actions = row().gap(8.0).items_center();
    if needs_you {
        let text = match (oauth, connection.status) {
            (true, McpConnectionStatus::Pending) => "Sign in",
            (true, _) => "Sign in again",
            (false, _) => "Replace token",
        };
        actions = actions.child(button(p, text, true, 36.0));
    }
    let check = key.clone();
    actions = actions.child(button(p, "Check", false, 36.0).on_press(move |s: &mut State| {
        let check = check.clone();
        run_then_reload(s, move |client| client.call::<CheckMcpConnection>(&check).is_ok());
    }));
    if !oauth && !needs_you {
        actions = actions.child(button(p, "Change token", false, 36.0));
    }
    let remove = key;
    actions = actions.child(quiet_button(p, "Remove").on_press(move |s: &mut State| {
        let remove = remove.clone();
        run_then_reload(s, move |client| client.call::<RemoveMcpConnection>(&remove).is_ok());
    }));

    let tile = row()
        .size(34.0, 34.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label(monogram(&connection.name), mono(11.0, 14.0, 600.0).tracking(0.44), p.ink.c()));
    let main = row()
        .w_full()
        .gap(14.0)
        .items_center()
        .child(tile)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label(&connection.name, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                .child(
                    label(
                        connection.url.trim_start_matches("https://").trim_start_matches("http://"),
                        mono(12.0, 18.0, 400.0),
                        p.ink3.c(),
                    )
                    .truncate(),
                ),
        )
        .child(row().w(140.0).gap(8.0).items_center().child(el().size(6.0, 6.0).radius(999.0).fill(tint)).child(label(
            status_text(connection),
            sans(13.0, 19.5, 400.0),
            tint,
        )))
        .child(actions);

    // The detail lines sit under the name, past the tile (`grid-column: 2 / -1`).
    let mut details = col().w_full().pl(48.0).gap(14.0);
    if let Some(Some(error)) = &connection.error {
        details = details.child(label(error, sans(13.0, 19.5, 400.0), p.danger.c()).wrap());
    }
    let tools = connection.tools.as_ref().and_then(Option::as_deref).unwrap_or(&[]);
    if !tools.is_empty() && !needs_you {
        let shown = tools.iter().take(8).map(|tool| {
            row().h(24.0).px(8.0).items_center().radius(6.0).fill(p.sunken.c()).child(label(
                tool,
                mono(12.0, 16.0, 400.0),
                p.ink2.c(),
            ))
        });
        let mut line = row().w_full().gap(6.0).wrap().children(shown);
        if tools.len() > 8 {
            line = line.child(label(format!("+{}", tools.len() - 8), sans(12.0, 16.0, 400.0), p.ink3.c()));
        }
        details = details.child(line);
    }
    if !needs_you {
        let has_events = s.data.mcp_event_types.iter().any(|(id, count)| *id == connection.id && *count > 0);
        let subscriptions: Vec<&McpEventSubscription> =
            s.data.mcp_subscriptions.iter().filter(|item| item.connection_id == connection.id).collect();
        if has_events || !subscriptions.is_empty() {
            details = details.child(events(p, has_events, &subscriptions, s.now));
        }
    }
    let mut body = col().key(connection.id.clone()).w_full().py(14.0).px(16.0).gap(14.0).child(main);
    if needs_you {
        body = body.fill(p.sunken.c());
    }
    body.child(details)
}

/// `.mcp-events`: the event subscriptions, and the button that adds one.
fn events(p: &Palette, can_add: bool, subscriptions: &[&McpEventSubscription], now: f64) -> El {
    let hint = sans(tokens::TYPE_META, 18.75, 400.0);
    let mut head =
        row().w_full().justify_between().gap(12.0).child(label("Events", sans(12.5, 18.75, 500.0), p.ink2.c()));
    if can_add {
        head = head.child(button(p, "Start a thread on an event", false, 36.0));
    }
    let rows = subscriptions.iter().map(|subscription| {
        let delivery = match subscription.delivery {
            McpEventSubscriptionDelivery::Webhook => "Pushed by the server",
            McpEventSubscriptionDelivery::Poll => "Checked every few minutes",
        };
        let last = match &subscription.last_event_at {
            None => "no events yet".to_owned(),
            Some(at) => format!("last event {}", ago(at.0, now)),
        };
        let mut main = col()
            .grow(1.0)
            .min_w(0.0)
            .gap(2.0)
            .child(label(&subscription.event, mono(13.0, 19.5, 400.0), p.ink.c()))
            .child(label(&subscription.instructions, hint, p.ink3.c()).wrap())
            .child(label(format!("{delivery} · {last}"), hint, p.ink3.c()));
        if let Some(error) = &subscription.error {
            main = main.child(label(error, hint, p.danger.c()));
        }
        row().key(subscription.id.clone()).w_full().gap(12.0).child(main).child(quiet_button(p, "Stop"))
    });
    col()
        .w_full()
        .pt(10.0)
        .mt(4.0)
        .gap(8.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(head)
        .children(rows)
}
