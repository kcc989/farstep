//! Plugins: the person's MCP connections, and what one project uses of them (`Mcp.ts`,
//! `Plugins.ts`). The view is `ui/plugins.rs` and `ui/mcp.rs`; skills and plugins of the `.claude`
//! folder are in `ui/skills.rs`.

use rune::TextEdit;

use crate::app::{Route, State, Update, run_job};
use crate::generated::contract::{
    AddMcpConnection, AddMcpConnectionPayload, AddMcpConnectionPayloadClient, AddMcpConnectionPayloadClientSignIn,
    CheckMcpConnection, FollowMcpSignIn, FollowMcpSignInPayload, ListMcpConnections, McpConnection, McpConnectionAuth,
    McpConnectionStatus, McpGateway, McpGatewayServer, Project, RemoveMcpConnection, RemoveMcpConnectionPayload,
    SetMcpGateway, SetMcpGatewayPayload, StartMcpSignIn,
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
    (
        Access::Auto,
        "Detect automatically",
        "Farstep checks the URL and offers OAuth sign-in if the server requires it.",
    ),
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
    pub sign_in: Option<SignIn>,
    /// The server whose tools are in view.
    pub open: Option<String>,
}

pub struct SignIn {
    pub id: String,
    pub url: String,
    attempt: String,
    started: std::time::Instant,
    next: std::time::Instant,
    reading: bool,
    cancel: bool,
}

/// What a call brought back.
pub enum News {
    Connections(Result<Vec<McpConnection>, String>),
    Added(Vec<McpConnection>, Option<String>),
    SignIn(Result<SignIn, String>),
    Followed(std::time::Instant, Option<String>, Option<Vec<McpConnection>>),
    Gateway(Result<Box<Project>, String>),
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
    if !matches!(news, News::Followed(..)) {
        page.busy = false;
    }
    let failed = match news {
        News::Followed(started, problem, connections) => {
            let Some(login) = page.sign_in.as_mut().filter(|login| login.started == started) else { return };
            login.reading = false;
            login.next = std::time::Instant::now() + std::time::Duration::from_secs(2);
            if connections.is_some() || problem.is_some() {
                page.sign_in = None;
                page.notice = problem;
                if let Some(list) = connections {
                    s.data.connections = Some(list);
                    s.page_is_old = true;
                }
            }
            return;
        }
        News::Added(connections, login) => {
            page.form = None;
            s.data.connections = Some(connections);
            s.page_is_old = true;
            if let Some(id) = login {
                start_sign_in(s, id);
            }
            return;
        }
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
        News::Connections(Err(reason)) | News::SignIn(Err(reason)) | News::Gateway(Err(reason)) => Some(reason),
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
    if !(1..=40).contains(&name.len()) || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == ' ') {
        return Err("Use 1 to 40 letters (A–Z or a–z), digits, spaces or hyphens for the name.");
    }
    if !url.starts_with("https://") {
        return Err("Use an HTTPS server URL.");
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
        Ok(payload) => call(s, move |client| match client.call::<AddMcpConnection>(&payload) {
            Err(e) => News::Connections(Err(error_text(e, "Could not save"))),
            Ok(list) => {
                let login = list
                    .iter()
                    .find(|c| {
                        c.name == payload.name
                            && c.status == McpConnectionStatus::Pending
                            && c.auth == Some(Some(McpConnectionAuth::Oauth))
                            && c.app != Some(Some(true))
                            && c.error.as_ref().and_then(Option::as_ref).is_none()
                    })
                    .map(|c| c.id.clone());
                News::Added(list, login)
            }
        }),
    }
}

pub fn check(s: &mut State, connection_id: String) {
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
        News::SignIn(started.map_err(|e| error_text(e, "Sign-in could not start")).map(|page| {
            let now = std::time::Instant::now();
            SignIn {
                id: key.connection_id,
                url: page.url,
                attempt: page.attempt.flatten().unwrap_or_default(),
                started: now,
                next: now,
                reading: false,
                cancel: false,
            }
        }))
    });
}

pub fn cancel(s: &mut State) {
    if let Some(login) = &mut s.plugins.sign_in {
        login.cancel = true;
    }
}

/// Only follow the pending attempt. The callback already checked the server and listed its tools.
pub fn track(s: &mut State, tx: &mut rune::Tx) {
    if !matches!(s.route, Route::Plugins(None, Part::Connections)) {
        return;
    }
    let Some(login) = &mut s.plugins.sign_in else { return };
    if login.reading {
        return;
    }
    let wait = login.next.saturating_duration_since(std::time::Instant::now());
    if !login.cancel && !wait.is_zero() {
        tx.wake_after(wait);
        return;
    }
    login.reading = true;
    let key = FollowMcpSignInPayload {
        connection_id: login.id.clone(),
        attempt: login.attempt.clone(),
        // A callback already checking tools cannot be cancelled. Resume the normal interval.
        cancel: std::mem::take(&mut login.cancel),
    };
    let started = login.started;
    // Older deployments return just a URL. Their callback still updates checked_at.
    if key.attempt.is_empty() {
        let checked =
            s.data.connections.iter().flatten().find(|c| c.id == key.connection_id).and_then(|c| c.checked_at);
        run_job(s, move |client| {
            let timeout = started.elapsed().as_secs() >= 900;
            let list = client
                .call::<ListMcpConnections>(&())
                .ok()
                .filter(|rows| rows.iter().find(|c| c.id == key.connection_id).is_none_or(|c| c.checked_at != checked));
            let problem = if key.cancel {
                Some("Sign-in closed.".into())
            } else if timeout {
                Some("This sign-in link expired. Sign in again.".into())
            } else {
                None
            };
            Update::Plugins(News::Followed(started, problem, list))
        });
        return;
    }
    run_job(s, move |client| {
        let (error, list) = match client.call::<FollowMcpSignIn>(&key) {
            Ok(reply) if reply.done => match client.call::<ListMcpConnections>(&()) {
                Ok(list) => (reply.error, Some(list)),
                Err(_) => (Some("Could not reload connections. Open Plugins again.".into()), None),
            },
            Ok(_) => (None, None),
            Err(_) => (Some("Could not follow sign-in. Check the connection.".into()), None),
        };
        Update::Plugins(News::Followed(started, error, list))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_form_says_what_is_missing_and_sends_only_what_its_access_needs() {
        let mut form =
            Form { name: TextEdit::new("Lore"), url: TextEdit::new("http://a.example/mcp"), ..Form::default() };
        assert!(payload(&form).is_err());
        form.url = TextEdit::new("https://a.example/mcp");
        assert_eq!(payload(&form).unwrap().name, "Lore");
        form.name = TextEdit::new(" Lore News ");
        assert_eq!(payload(&form).unwrap().name, "Lore News");
        form.name = TextEdit::new("bad/name");
        assert!(payload(&form).is_err());
        form.name = TextEdit::new("lore");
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
