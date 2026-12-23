//! Plugins: the person's MCP connections, and what one project uses of them (`Mcp.ts`,
//! `Plugins.ts`). The view is `ui/plugins.rs` and `ui/mcp.rs`; skills and plugins of the `.claude`
//! folder are in `ui/skills.rs`.

use rune::TextEdit;

use crate::app::{Route, State, Update, navigate, run_job};
use crate::generated::contract::{
    AddMcpConnection, AddMcpConnectionPayload, AddMcpConnectionPayloadClient, AddMcpConnectionPayloadClientSignIn,
    CheckMcpConnection, McpConnection, McpGateway, McpGatewayServer, Project, RemoveMcpConnection,
    RemoveMcpConnectionPayload, SetMcpGateway, SetMcpGatewayPayload, StartMcpSignIn, UnsubscribeMcpEvent,
    UnsubscribeMcpEventPayload,
};
use crate::integrations::error_text;

/// The parts of the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Connections,
    Skills,
    Plugins,
    /// What agents changed in how agents work.
    Changes,
}

/// How a server lets Farstep in (`Access`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Access {
    /// Open servers, and a sign-in in the browser.
    #[default]
    Auto,
    Token,
    /// A sign-in with an OAuth client that the person made.
    Client,
    /// The OAuth client signs in as itself.
    App,
}

pub const ACCESS: [(Access, &str, &str); 4] = [
    (Access::Auto, "Sign in with the browser, or none", "Farstep checks what the server needs and offers a sign-in."),
    (Access::Token, "Token", "The gateway sends it as a bearer token. It never reaches a thread."),
    (
        Access::Client,
        "Sign in with my own OAuth app",
        "For a provider that lets no new apps register. Give it this redirect address:",
    ),
    (
        Access::App,
        "App credentials, no person",
        "The app signs in as itself (client credentials). Nobody has to sign in.",
    ),
];

/// A new connection, or a new secret for one.
#[derive(Default)]
pub struct Form {
    pub name: TextEdit,
    pub url: TextEdit,
    pub token: TextEdit,
    pub client_id: TextEdit,
    pub client_secret: TextEdit,
    pub access: Access,
    /// The name stays: this replaces the secret of a connection.
    pub replacing: bool,
}

/// What the page holds besides what the Api answered.
#[derive(Default)]
pub struct Page {
    pub form: Option<Form>,
    /// Why the form or the last press did not work.
    pub notice: Option<String>,
    /// A call runs now: another press waits for its answer.
    pub busy: bool,
    /// The connection to sign in to, and the page that does it.
    pub sign_in: Option<(String, String)>,
    /// The server whose tools are in view.
    pub open: Option<String>,
}

/// What a call brought back.
pub enum News {
    Connections(Result<Vec<McpConnection>, String>),
    SignIn(Result<(String, String), String>),
    Gateway(Result<Box<Project>, String>),
    /// An event no longer starts threads.
    Stopped(Result<(), String>),
}

/// The project whose use of the connections is on show.
fn project_on_show(s: &State) -> Option<&Project> {
    matches!(s.route, Route::Plugins(Some(_), _)).then_some(s.data.project.as_ref()).flatten()
}

/// Starts a call, unless one runs. `job` answers with what `take` stores.
fn call(s: &mut State, job: impl FnOnce(&crate::rpc::Client) -> News + Send + 'static) {
    if std::mem::replace(&mut s.plugins.busy, true) {
        return;
    }
    s.plugins.notice = None;
    run_job(s, move |client| Update::Plugins(job(client)));
}

pub fn take(s: &mut State, news: News) {
    let page = &mut s.plugins;
    page.busy = false;
    let failed = match news {
        News::Connections(Ok(connections)) => {
            page.form = None;
            s.data.connections = Some(connections);
            s.page_is_old = true;
            None
        }
        News::SignIn(Ok(sign_in)) => {
            page.sign_in = Some(sign_in);
            None
        }
        News::Gateway(Ok(project)) => {
            s.data.project = Some(*project);
            None
        }
        News::Stopped(Ok(())) => {
            navigate(s, s.route.clone());
            None
        }
        News::Connections(Err(reason))
        | News::SignIn(Err(reason))
        | News::Gateway(Err(reason))
        | News::Stopped(Err(reason)) => Some(reason),
    };
    if failed.is_some() {
        s.plugins.notice = failed;
    }
}

/* ---------- the person's connections ---------- */

pub fn open_form(s: &mut State) {
    s.plugins.notice = None;
    s.plugins.form = Some(Form::default());
}

/// Opens the form for a new secret of `connection`.
pub fn replace(s: &mut State, connection: &McpConnection) {
    let access = if connection.app == Some(Some(true)) { Access::App } else { Access::Token };
    s.plugins.notice = None;
    s.plugins.form = Some(Form {
        name: TextEdit::new(connection.name.clone()),
        url: TextEdit::new(connection.url.clone()),
        access,
        replacing: true,
        ..Form::default()
    });
}

pub fn close_form(s: &mut State) {
    s.plugins.form = None;
    s.plugins.notice = None;
}

/// What the form saves, or what is missing.
fn payload(form: &Form) -> Result<AddMcpConnectionPayload, &'static str> {
    let text = |edit: &TextEdit| edit.text.trim().to_owned();
    let (name, url, token) = (text(&form.name), text(&form.url), text(&form.token));
    let (id, secret) = (text(&form.client_id), text(&form.client_secret));
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if name.is_empty() || !name.chars().all(plain) || !url.starts_with("https://") {
        return Err("Use a lowercase name and an https URL.");
    }
    let sign_in = match form.access {
        Access::Token if token.is_empty() => return Err("Enter the token."),
        Access::Client | Access::App if id.is_empty() => return Err("Enter the client ID."),
        Access::App if secret.is_empty() => return Err("Enter the client secret."),
        Access::Auto | Access::Token => None,
        Access::Client => Some(AddMcpConnectionPayloadClientSignIn::Person),
        Access::App => Some(AddMcpConnectionPayloadClientSignIn::App),
    };
    Ok(AddMcpConnectionPayload {
        name,
        url,
        token: if form.access == Access::Token { token } else { String::new() },
        client: sign_in.map(|sign_in| Some(AddMcpConnectionPayloadClient { id, secret, sign_in })),
    })
}

pub fn save_form(s: &mut State) {
    let Some(form) = &s.plugins.form else { return };
    match payload(form) {
        Err(reason) => s.plugins.notice = Some(reason.into()),
        Ok(payload) => call(s, move |client| {
            let saved = client.call::<AddMcpConnection>(&payload);
            News::Connections(saved.map_err(|e| error_text(e, "Could not save")))
        }),
    }
}

pub fn check(s: &mut State, connection_id: String) {
    s.plugins.sign_in = None;
    call(s, move |client| {
        let checked = client.call::<CheckMcpConnection>(&RemoveMcpConnectionPayload { connection_id });
        News::Connections(checked.map_err(|e| error_text(e, "Check failed")))
    });
}

pub fn remove(s: &mut State, connection_id: String) {
    call(s, move |client| {
        let left = client.call::<RemoveMcpConnection>(&RemoveMcpConnectionPayload { connection_id });
        News::Connections(left.map_err(|e| error_text(e, "Could not remove it. Try again.")))
    });
}

pub fn start_sign_in(s: &mut State, connection_id: String) {
    call(s, move |client| {
        let key = RemoveMcpConnectionPayload { connection_id };
        let started = client.call::<StartMcpSignIn>(&key);
        News::SignIn(
            started.map(|page| (key.connection_id, page.url)).map_err(|e| error_text(e, "Sign-in could not start")),
        )
    });
}

/* ---------- what one project uses ---------- */

/// A project uses all of the person's connections, or only what its gateway lists.
pub fn gateway(project: &Project) -> Option<&McpGateway> {
    project.gateway.as_ref()?.as_ref()
}

pub fn shared(project: &Project) -> bool {
    matches!(project.sharing, Some(Some(_)))
}

/// The person's own entries of a project's gateway: all of them in a project of one person.
pub fn own_entries(project: &Project, me: Option<&str>) -> Vec<McpGatewayServer> {
    let mine = |entry: &&McpGatewayServer| {
        !shared(project) || (me.is_some() && entry.user_id.as_ref().and_then(Option::as_deref) == me)
    };
    gateway(project).into_iter().flat_map(|gateway| &gateway.servers).filter(mine).cloned().collect()
}

fn entry(connection_id: &str) -> McpGatewayServer {
    McpGatewayServer { connection_id: connection_id.to_owned(), name: None, tools: None, user_id: None }
}

fn save_gateway(s: &mut State, servers: Option<Vec<McpGatewayServer>>) {
    let Some(project_id) = project_on_show(s).map(|project| project.id.clone()) else { return };
    let gateway = servers.map(|servers| McpGateway { servers });
    call(s, move |client| {
        let saved = client.call::<SetMcpGateway>(&SetMcpGatewayPayload { project_id, gateway });
        News::Gateway(saved.map(Box::new).map_err(|e| error_text(e, "Could not save. Try again.")))
    });
}

/// `chosen`: only what the person chooses. It starts with what the project uses now, so the switch
/// alone changes nothing.
pub fn pick_mode(s: &mut State, chosen: bool) {
    let Some(project) = project_on_show(s) else { return };
    if gateway(project).is_some() == chosen {
        return;
    }
    let servers = chosen.then(|| project.mcp.iter().map(|connection| entry(&connection.id)).collect());
    save_gateway(s, servers);
}

/// Changes the person's own entries and saves them.
fn change_entries(s: &mut State, change: impl FnOnce(&mut Vec<McpGatewayServer>)) {
    let Some(project) = project_on_show(s) else { return };
    let mut entries = own_entries(project, s.data.person_id.as_deref());
    change(&mut entries);
    save_gateway(s, Some(entries));
}

pub fn use_server(s: &mut State, connection_id: &str, on: bool) {
    change_entries(s, |entries| {
        entries.retain(|entry| entry.connection_id != connection_id);
        if on {
            entries.push(entry(connection_id));
        }
    });
}

/// The tools that are on after `tool` is turned on or off. `known` are the server's.
fn with_tool(tools: Option<Vec<String>>, known: &[String], tool: &str, on: bool) -> Vec<String> {
    let mut tools = tools.unwrap_or_else(|| known.to_vec());
    tools.retain(|name| name != tool);
    if on {
        tools.push(tool.to_owned());
    }
    tools
}

pub fn use_tool(s: &mut State, connection_id: &str, tool: &str, on: bool) {
    let known = s.data.connections.iter().flatten().find(|connection| connection.id == connection_id);
    let known = known.and_then(|connection| connection.tools.clone().flatten()).unwrap_or_default();
    change_entries(s, |entries| {
        for entry in entries.iter_mut().filter(|entry| entry.connection_id == connection_id) {
            entry.tools = Some(with_tool(entry.tools.take(), &known, tool, on));
        }
    });
}

/// Every tool of the server, also the ones it adds later.
pub fn use_all_tools(s: &mut State, connection_id: &str) {
    change_entries(s, |entries| {
        for entry in entries.iter_mut().filter(|entry| entry.connection_id == connection_id) {
            entry.tools = None;
        }
    });
}

/// The event starts no more threads.
pub fn stop_event(s: &mut State, subscription_id: String) {
    let Some(project_id) = project_on_show(s).map(|project| project.id.clone()) else { return };
    call(s, move |client| {
        let stopped = client.call::<UnsubscribeMcpEvent>(&UnsubscribeMcpEventPayload { project_id, subscription_id });
        News::Stopped(stopped.map(drop).map_err(|e| error_text(e, "Could not stop it. Try again.")))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_form_says_what_is_missing_and_sends_only_what_its_access_needs() {
        let mut form =
            Form { name: TextEdit::new("Linear"), url: TextEdit::new("https://a.dev/mcp"), ..Form::default() };
        assert!(payload(&form).is_err(), "a name is lowercase");
        form.name = TextEdit::new("linear");
        form.token = TextEdit::new("left over");
        let open = payload(&form).expect("an open server needs no secret");
        assert_eq!((open.token.as_str(), open.client), ("", None));

        form.access = Access::App;
        form.client_id = TextEdit::new("id");
        assert_eq!(payload(&form), Err("Enter the client secret."));
        form.access = Access::Client;
        let client = payload(&form).expect("a public client has no secret").client.flatten();
        assert_eq!(client.map(|client| client.sign_in), Some(AddMcpConnectionPayloadClientSignIn::Person));
    }

    #[test]
    fn turning_one_tool_off_lists_the_others() {
        let known = ["read".to_owned(), "write".to_owned()];
        assert_eq!(with_tool(None, &known, "write", false), ["read"]);
        assert_eq!(with_tool(Some(vec!["read".into()]), &known, "write", true), ["read", "write"]);
        assert!(with_tool(Some(vec!["read".into()]), &known, "read", false).is_empty());
    }
}
