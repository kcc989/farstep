//! Plugins (`Plugins.ts`): everything that adds to what agents can do, of the person or as one
//! project uses it. A normal page, not a section of Settings.

use rune::{El, Tx, col, el, row};

use super::controls::switch;
use super::general::select_box;
use super::mcp::{events, monogram, short_url, status_text};
use super::parts::{icon, label, list_box, page_head, quiet_button, segmented, settings_scroll};
use super::{edits, mcp, skills};
use crate::app::{Route, State};
use crate::beside::go;
use crate::generated::contract::{McpConnection, McpConnectionStatus, McpGatewayServer, Project, ProjectKind};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::plugins::{self, Part};
use crate::select::Options;
use crate::theme::{mono, sans};

/// The scope picker's row for the person's own page.
const ALL: &str = "all";

fn pick_part(s: &mut State, part: Part) {
    if let Route::Plugins(scope, _) = &s.route {
        go(s, Route::Plugins(scope.clone(), part));
    }
}

/// `.plug-scope`: all projects, or one.
fn scope(s: &State, p: &Palette, project_id: Option<&str>, part: Part) -> El {
    let found = |id: &str| s.data.projects.iter().find(|project| project.id == id);
    let name = project_id.map_or("All projects", |id| found(id).map_or("Project", |project| project.name.as_str()));
    let chosen = project_id.unwrap_or(ALL).to_owned();
    row().w(220.0).child(select_box(p, name).key("plugins-scope").on_press(move |s: &mut State, tx: &mut Tx| {
        let shown = |project: &&Project| project.kind != Some(Some(ProjectKind::Conversation)) || project.id == chosen;
        let mut items = vec![(ALL.to_owned(), "All projects".to_owned())];
        items.extend(s.data.projects.iter().filter(shown).map(|project| (project.id.clone(), project.name.clone())));
        crate::select::open(
            s,
            tx,
            "plugins-scope",
            Options::new(items, chosen.as_str()),
            move |s: &mut State, picked| {
                go(s, Route::Plugins((picked != ALL).then(|| picked.to_owned()), part));
            },
        );
    }))
}

pub fn view(s: &State, p: &Palette, project_id: Option<&str>, part: Part) -> El {
    let head =
        page_head(p, "Plugins", "What agents can use besides their own tools.", Some(scope(s, p, project_id, part)));
    let parts = [
        (Part::Connections, "Connections"),
        (Part::Skills, "Skills"),
        (Part::Plugins, "Plugins and hooks"),
        (Part::Changes, "Changes by agents"),
    ];
    let tabs = row().w_full().child(segmented(p, &parts, part, pick_part));
    let body = match (part, project_id) {
        (Part::Connections, None) => mcp::view(s, p),
        (Part::Connections, Some(_)) => project_connections(s, p),
        (Part::Changes, _) => edits::view(s, p, project_id),
        (Part::Skills | Part::Plugins, _) => skills::view(s, p, project_id.is_none(), part),
    };
    settings_scroll("plugins-page", [head, tabs, col().w_full().gap(16.0).children(body)])
}

/// A part's title with a control at its right, and what it is.
pub fn part_head(p: &Palette, title: &str, sub: &str, side: Option<El>) -> [El; 2] {
    let head = row()
        .w_full()
        .min_h(36.0)
        .gap(12.0)
        .items_center()
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()).grow(1.0))
        .children(side);
    [head, label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap()]
}

/// Why the last press did not work.
pub fn failure(p: &Palette, reason: Option<&String>) -> Option<El> {
    reason.map(|reason| label(reason, sans(13.0, 19.5, 400.0), p.danger.c()).wrap())
}

/* ---------- what one project uses of the person's connections ---------- */

fn tool_count(connection: &McpConnection, entry: Option<&McpGatewayServer>) -> String {
    if connection.status != McpConnectionStatus::Active {
        return status_text(connection);
    }
    let all = connection.tools.as_ref().and_then(Option::as_ref).map_or(0, Vec::len);
    match entry.map(|entry| &entry.tools) {
        None => "Off".into(),
        Some(None) if all == 0 => "On".into(),
        Some(None) => format!("All {all} tools"),
        Some(Some(tools)) => format!("{} of {all} tools", tools.len()),
    }
}

/// `.mcp-row`: the tile, the name over the address, and how the connection is.
pub fn connection_line(p: &Palette, connection: &McpConnection, status: String, signal: bool) -> El {
    let tile = row()
        .size(34.0, 34.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label(monogram(&connection.name), mono(tokens::TYPE_MICRO, 14.0, 600.0).tracking(0.44), p.ink.c()));
    let name = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(&connection.name, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
        .child(label(short_url(&connection.url), mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).truncate());
    let tint = if signal { p.signal.c() } else { p.ink2.c() };
    row()
        .w_full()
        .gap(14.0)
        .items_center()
        .child(tile)
        .child(name)
        .child(label(status, sans(13.0, 19.5, 400.0), tint).w(110.0))
}

/// `.plug-tool`: a box to tick, and the tool's name.
fn tool_box(p: &Palette, connection_id: &str, tool: &str, on: bool) -> El {
    let mark = el().size(16.0, 16.0).center().radius(4.0);
    let mark = if on {
        mark.fill(p.ink.c()).child(icon(&icons::CHECK_W24, 11.0, p.on_ink.c()))
    } else {
        mark.fill(p.raised.c()).border(1.0, p.track.c())
    };
    let (id, name) = (connection_id.to_owned(), tool.to_owned());
    row()
        .h(26.0)
        .gap(8.0)
        .items_center()
        .child(mark)
        .child(label(tool, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()))
        .key(format!("tool-{tool}"))
        .on_press(move |s: &mut State| plugins::use_tool(s, &id, &name, !on))
}

fn tools(p: &Palette, connection: &McpConnection, entry: &McpGatewayServer) -> El {
    let names = connection.tools.as_ref().and_then(Option::as_deref).unwrap_or_default();
    let boxes = names
        .iter()
        .map(|tool| tool_box(p, &connection.id, tool, entry.tools.as_ref().is_none_or(|tools| tools.contains(tool))));
    let foot = if entry.tools.is_none() {
        label("Tools that the server adds later are on too.", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
    } else {
        let id = connection.id.clone();
        row().child(
            quiet_button(p, "Allow all, also new ones")
                .key("tools-all")
                .on_press(move |s: &mut State| plugins::use_all_tools(s, &id)),
        )
    };
    let boxes = row().w_full().gap(20.0).flex_wrap().children(boxes);
    col().w_full().gap(8.0).child(boxes).child(foot)
}

fn uses_row(s: &State, p: &Palette, connection: &McpConnection, chosen: bool, entry: Option<&McpGatewayServer>) -> El {
    let on = !chosen || entry.is_some();
    let active = connection.status == McpConnectionStatus::Active;
    let status = if chosen { tool_count(connection, entry) } else { status_text(connection) };
    let mut line = connection_line(p, connection, status, on && !active);
    let has_tools = connection.tools.as_ref().and_then(Option::as_ref).is_some_and(|tools| !tools.is_empty());
    let open = chosen && s.plugins.open.as_deref() == Some(connection.id.as_str());
    if chosen {
        let id = connection.id.clone();
        let choose = (entry.is_some() && has_tools).then(|| {
            let id = id.clone();
            quiet_button(p, if open { "Hide tools" } else { "Choose tools" })
                .key(format!("tools-{}", connection.name))
                .on_press(move |s: &mut State| s.plugins.open = (!open).then(|| id.clone()))
        });
        let flip = switch(p, on)
            .key(format!("use-{}", connection.name))
            .on_press(move |s: &mut State| plugins::use_server(s, &id, !on));
        line = line.child(row().min_w(160.0).gap(8.0).justify_end().items_center().children(choose).child(flip));
    }
    let picked = entry.filter(|_| open).map(|entry| tools(p, connection, entry));
    let listed = (on && active).then(|| events(s, p, &connection.id)).flatten();
    let under = [picked, listed].into_iter().flatten().map(|part| col().w_full().pl(48.0).child(part));
    col().key(connection.id.clone()).w_full().py(14.0).px(16.0).gap(14.0).child(line).children(under)
}

fn project_connections(s: &State, p: &Palette) -> Vec<El> {
    let muted = |text: &str| label(text, sans(14.0, 21.0, 400.0), p.ink3.c());
    let (Some(project), Some(connections)) = (&s.data.project, &s.data.connections) else {
        return vec![muted(if s.data.loaded { "The connections could not be loaded." } else { "Loading" })];
    };
    let shared = plugins::shared(project);
    let chosen = plugins::gateway(project).is_some();
    let entries = plugins::own_entries(project, s.data.person_id.as_deref());
    let mode = (!shared)
        .then(|| segmented(p, &[(false, "All of mine"), (true, "Only what I choose")], chosen, plugins::pick_mode));
    let sub = if shared {
        "Turn on what this project may use. Everyone in the project then acts with your sign-in."
    } else if chosen {
        "Agents here see only what is on. A connection that you add later starts off."
    } else {
        "Agents here can use every connection you have, also ones you add later."
    };
    let mut parts = part_head(p, "MCP connections", sub, mode).to_vec();
    parts.extend(failure(p, s.plugins.notice.as_ref()));
    if connections.is_empty() {
        let add = quiet_button(p, "Add one")
            .key("plugins-add")
            .on_press(|s: &mut State| go(s, Route::Plugins(None, Part::Connections)));
        parts.push(row().w_full().gap(4.0).items_center().child(muted("You have no connections yet.")).child(add));
    } else {
        parts.push(list_box(
            p,
            connections.iter().map(|connection| {
                let entry = entries.iter().find(|entry| entry.connection_id == connection.id);
                uses_row(s, p, connection, chosen, entry)
            }),
        ));
    }
    let mine = |id: &str| connections.iter().any(|connection| connection.id == id);
    let others: Vec<&McpConnection> = project.mcp.iter().filter(|connection| shared && !mine(&connection.id)).collect();
    if !others.is_empty() {
        parts.push(label("From other people", sans(14.0, 21.0, 600.0), p.ink.c()).mt(12.0));
        parts.push(list_box(
            p,
            others.into_iter().map(|connection| {
                let line = connection_line(p, connection, status_text(connection), false);
                col().key(connection.id.clone()).w_full().py(14.0).px(16.0).child(line)
            }),
        ));
    }
    parts
}
