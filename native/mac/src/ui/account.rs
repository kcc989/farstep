//! Settings > Account (`Account.ts`): who the person is, where they are signed in, their passkeys,
//! and how this app connects.

use rune::{El, col, row};

use super::controls;
use super::flat::{
    avatar, bad, buttons, copy_row, danger, field, input, item, line, more, note, page, press_if, primary, rows,
    section, share, soft_button,
};
use super::parts::{icon, label, mark, quiet_button};
use crate::account::{
    Form, disconnect_agent, make_token, no_email, remove_passkey, revoke_device, save_agent_projects, save_profile,
    set_access_login, toggle,
};
use crate::app::{State, ago, save_access, save_token};
use crate::config::{self, Deployment};
use crate::deployments::{rename, save_server, sign_out, start_sign_in, switch};
use crate::generated::contract::{Device, Passkey, Project, ProjectKind, Role};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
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
    let silent = config::token().is_some() && !s.data.denied;
    let title = if silent { "Farstep did not answer" } else { "Sign in" };
    let sub = if silent {
        "Check the server under Connection details, or sign in again."
    } else {
        "Your browser signs you in and sends you back here."
    };
    section(p, title, None, [note(p, sub).mb(10.0), browser_form(s, p)])
}

/// The page while the server does not take this Mac's sign-in: nothing on it would work.
pub fn gate(s: &State, p: &Palette) -> El {
    let middle = |el: El| row().w_full().justify_center().child(el);
    col().w_full().h_full().items_center().pt(148.0).child(
        col()
            .w(480.0)
            .gap(12.0)
            .child(middle(mark(p, 52.0)))
            .child(middle(label("Sign in to Farstep", sans(28.0, 42.0, 600.0).tracking(-0.56), p.ink.c())))
            .child(middle(note(p, "Your browser signs you in and sends you back here.")))
            .child(browser_form(s, p))
            .children(s.device_notice.as_ref().map(|notice| middle(note(p, notice)))),
    )
}

fn sign_in_here(s: &mut State) {
    let web = s.web_address.text.clone();
    start_sign_in(s, &web);
}

fn sign_in_more(s: &mut State) {
    let web = s.account.text.text.clone();
    start_sign_in(s, &web);
}

fn sign_out_here(s: &mut State) {
    sign_out(s, config::here().id);
}

/// One deployment: its name, its address, and Switch when another one is in use.
fn deployment_row(s: &State, p: &Palette, one: &Deployment, here: bool) -> El {
    let (id, key) = (one.id.clone(), one.id.as_deref().unwrap_or("first"));
    let state = match (here, one.token.is_some()) {
        (true, _) => Some("In use"),
        (false, false) => Some("Signed out"),
        (false, true) => None,
    };
    let address = Some(one.address()).filter(|address| *address != one.label());
    let sub: Vec<&str> = address.into_iter().chain(state).collect();
    let form = Form::Rename(id.clone());
    if s.account.form.as_ref() == Some(&form) {
        let name = input(p, "deployment-name", "Name", &s.account.text, false, one.address())
            .on_edit(|s: &mut State| &mut s.account.text)
            .on_submit(|s: &mut State, _| rename(s));
        let save = primary(p, "Save").key("deployment-save").on_press(rename);
        let cancel = quiet_button(p, "Cancel").key("deployment-cancel").on_press(|s: &mut State| s.account.form = None);
        return row().w_full().min_h(52.0).py(9.0).gap(8.0).items_center().child(share(name)).children([save, cancel]);
    }
    let name = one.name.clone().unwrap_or_default();
    let edit = quiet_button(p, "Rename").key(format!("rename-{key}")).on_press(move |s: &mut State| {
        toggle(s, form.clone());
        s.account.text = rune::TextEdit::new(name.clone());
    });
    let (out, go) = (id.clone(), id);
    let leave =
        quiet_button(p, "Sign out").key(format!("leave-{key}")).on_press(move |s: &mut State| sign_out(s, out.clone()));
    let open = (!here).then(|| {
        soft_button(p, "Switch").key(format!("switch-{key}")).on_press(move |s: &mut State| switch(s, go.clone()))
    });
    line(p, None, one.label(), &sub.join(" · "), [edit, leave].into_iter().chain(open))
}

/// The deployments of Farstep that this Mac is signed in to. With one there is nothing to choose,
/// so only the way to add another shows.
fn deployments(s: &State, p: &Palette) -> El {
    let here = config::here().id;
    let many = s.deployments.len() > 1;
    let known = s.deployments.iter().filter(|_| many).map(|one| deployment_row(s, p, one, one.id == here));
    let adding = s.account.form == Some(Form::Deployment);
    let button = if adding { quiet_button(p, "Cancel") } else { soft_button(p, "Add") };
    let add = line(
        p,
        None,
        "Add a deployment",
        "Stay signed in here, and switch from the menu at the bottom left.",
        [button.key("deployment-add").on_press(|s: &mut State| toggle(s, Form::Deployment))],
    );
    let form = adding.then(|| {
        let address = input(p, "deployment-address", "Web app address", &s.account.text, true, "https://")
            .on_edit(|s: &mut State| &mut s.account.text)
            .on_submit(|s: &mut State, _| sign_in_more(s));
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(share(address))
            .child(browser_button(s, p).key("deployment-sign-in").on_press(sign_in_more))
    });
    section(p, "Deployments", None, [Some(rows(p, known.chain([add]))), form].into_iter().flatten())
}

fn browser_button(s: &State, p: &Palette) -> El {
    if s.browser_sign_in.is_some() { soft_button(p, "Cancel") } else { primary(p, "Sign in with browser") }
}

fn browser_form(s: &State, p: &Palette) -> El {
    let address = input(p, "web-address", "Web app address", &s.web_address, true, "https://")
        .on_edit(|s: &mut State| &mut s.web_address)
        .on_submit(|s: &mut State, _| sign_in_here(s));
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(share(address))
        .child(browser_button(s, p).key("browser-sign-in").on_press(sign_in_here))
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
                .child(label(&me.name, sans(tokens::TYPE_HEADING, 27.0, 600.0), p.ink.c()).truncate())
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
        button.on_press(sign_out_here)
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
    let list = rows(
        p,
        s.data
            .devices
            .iter()
            .filter(|device| device.agent.is_none())
            .map(|device| device_row(s, p, device))
            .chain([add]),
    );
    section(p, "Signed in on", None, [Some(list), form, made].into_iter().flatten())
}

/// The projects that an outside agent can get (`givable`): a chat outside projects is none.
fn givable(s: &State) -> Vec<&Project> {
    let mut projects: Vec<&Project> =
        s.data.projects.iter().filter(|project| project.kind != Some(Some(ProjectKind::Conversation))).collect();
    projects.sort_by_key(|project| project.name.to_lowercase());
    projects
}

/// One outside agent (`Device.agent`): its projects, which can change, and the way to end it.
fn agent_row(s: &State, p: &Palette, device: &Device, projects: &[&Project]) -> El {
    let ids = device.agent.as_ref().map(|agent| agent.project_ids.as_slice()).unwrap_or_default();
    let open: Vec<&Project> = projects.iter().copied().filter(|project| ids.contains(&project.id)).collect();
    let names = open.iter().map(|project| project.name.as_str()).collect::<Vec<_>>().join(", ");
    let names = if names.is_empty() { "No projects" } else { &names };
    let sub = format!("{names} · {}", when("Used", device.last_used_at.0, s.now));
    let form = Form::AgentProjects(device.id.clone());
    let editing = s.account.form.as_ref() == Some(&form);
    let now: Vec<String> = open.iter().map(|project| project.id.clone()).collect();
    let edit = quiet_button(p, if editing { "Cancel" } else { "Projects" })
        .key(format!("agent-projects-{}", device.id))
        .on_press(move |s: &mut State| {
            toggle(s, form.clone());
            s.account.picked = now.clone();
        });
    let id = device.id.clone();
    let end = quiet_button(p, "Disconnect")
        .key(format!("agent-end-{id}"))
        .on_press(move |s: &mut State| disconnect_agent(s, id.clone()));
    let head = line(p, Some(icon(&icons::PLUG, 18.0, p.ink2.c())), &device.name, &sub, [edit, end]);
    let under = editing.then(|| {
        let switches = projects.iter().map(|project| {
            let on = s.account.picked.contains(&project.id);
            let id = project.id.clone();
            let control = controls::switch(p, on)
                .key(format!("agent-project-{id}"))
                .label(project.name.clone())
                .on_press(move |s: &mut State| {
                    let picked = &mut s.account.picked;
                    if picked.contains(&id) {
                        picked.retain(|other| *other != id);
                    } else {
                        picked.push(id.clone());
                    }
                });
            line(p, None, &project.name, "", [control])
        });
        let ready = !s.account.busy && !s.account.picked.is_empty();
        let save = press_if(ready, primary(p, "Save").key("agent-save"), save_agent_projects);
        col().w_full().child(rows(p, switches)).child(buttons([save]))
    });
    item(head, under)
}

/// `OutsideAgentsSection`: agents outside Farstep that may give work to projects here.
fn outside_agents(s: &State, p: &Palette, address: &str) -> El {
    let projects = givable(s);
    let agents = s.data.devices.iter().filter(|device| device.agent.is_some());
    let open = s.account.form == Some(Form::ConnectAgent);
    let how = if open { quiet_button(p, "Close") } else { soft_button(p, "Show how") };
    let connect = line(
        p,
        None,
        "Connect an agent",
        "An agent such as Claude Code can give work to the projects that you pick.",
        [how.key("connect-agent").on_press(|s: &mut State| toggle(s, Form::ConnectAgent))],
    );
    let steps = open.then(|| {
        let command = format!("claude mcp add --transport http farstep {address}");
        col()
            .w_full()
            .gap(12.0)
            .child(field(p, "MCP server address", copy_row(s, p, "agent-address", address)))
            .child(field(p, "For Claude Code", copy_row(s, p, "agent-command", &command)))
            .child(note(
                p,
                "Then start the sign-in in the agent. In Claude Code, type /mcp. Your browser opens Farstep, and you pick the projects there.",
            ))
    });
    let list = rows(p, agents.map(|device| agent_row(s, p, device, &projects)).chain([connect]));
    section(p, "Outside agents", None, [Some(list), steps].into_iter().flatten())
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

/// Sign in with the login of Cloudflare Access (`AccessLogin.ts`). Not there without Access.
fn access_login(s: &State, p: &Palette) -> Option<El> {
    let login = s.data.access_login.as_ref()?;
    let on = login.linked.is_some();
    let email = login.linked.as_ref().or(login.current.as_ref())?;
    let sub = if on {
        format!("On for {email}. Anyone who can use this Cloudflare login can sign in as you.")
    } else {
        format!("Sign in on any phone or laptop with your Cloudflare Access login, {email}.")
    };
    let button = soft_button(p, if on { "Turn off" } else { "Turn on" }).key("access-login");
    let button = press_if(!s.account.busy, button, move |s: &mut State| set_access_login(s, !on));
    Some(section(p, "Cloudflare", None, [rows(p, [line(p, None, "Continue with Cloudflare", &sub, [button])])]))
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
    let saved = config::here().access_client_secret.is_some();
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
    // An older deployment has no address for agents.
    let agents = s.data.agent_address.as_ref().map(|address| outside_agents(s, p, address));
    let lists = known
        .then(|| [Some(devices(s, p)), agents, Some(passkeys(s, p)), access_login(s, p)])
        .into_iter()
        .flatten()
        .flatten();
    page(
        "account-page",
        [profile(s, p)]
            .into_iter()
            .chain(failed)
            .chain(quiet(&s.device_notice))
            .chain([deployments(s, p)])
            .chain(lists)
            .chain([details(s, p)]),
    )
}
