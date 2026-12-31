//! The dialogs of Settings > Tools (`Integrations.ts`, `Linear.ts`, `Cloudflare.ts`): the GitHub App
//! and the Linear app agents act as, and the Cloudflare account projects deploy to. Pages that they
//! serve open in the browser.

use super::parts::Words as _;
use rune::{El, Tx, col, row};

use super::flat::{
    bad, buttons, copy_row, danger, dialog, field, input, line, note, press_if, primary, rows, segments, soft_button,
    steps,
};
use super::general::select_box;
use super::parts::{icon, label, quiet_button};
use super::tools::service_logo;
use crate::app::{State, ago};
use crate::generated::contract::{
    CloudflareStatus, GitHubInstallation, GitHubInstallationAccountType, GitHubInstallationRepositorySelection,
    GitHubStatus, LinearStatus,
};
use crate::generated::icons;
use crate::generated::network::CLOUDFLARE_TOKEN_URL;
use crate::generated::tokens::{self, Palette};
use crate::integrations::{
    Service, close_linear_form, close_service, connect_cloudflare, connect_linear, disconnect_cloudflare,
    forget_github, forget_linear, moved_linear, refresh_github, save_linear, set_linear_project, start_github,
};
use crate::select::Options;
use crate::theme::sans;

/// Linear's form for a new OAuth application.
const NEW_LINEAR_APP: &str = "https://linear.app/settings/api/applications/new";

/// Opens `url` in the browser when the element is pressed.
fn opens(element: El, url: String) -> El {
    element.on_press(move |_: &mut State, tx: &mut Tx| {
        let _ = tx.open_url_redacted(&url);
    })
}

/// `.button` that leaves the app: its text, then the external mark.
pub fn external(p: &Palette, text: &str, primary: bool, url: String) -> El {
    let (ink, fill) = if primary { (p.on_ink.c(), p.ink.c()) } else { (p.ink.c(), p.bubble.c()) };
    let body = row().h(32.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(fill);
    opens(body.child(label(text, sans(13.0, 16.0, 500.0), ink)).child(icon(&icons::EXTERNAL, 14.0, ink)), url)
}

/// `.st-dialog-text`: what this step is about.
fn text(p: &Palette, words: impl Into<String>) -> El {
    label(words, sans(14.0, 21.0, 400.0), p.ink2.c()).wraps()
}

/// What is connected: its name, a line about it, and buttons at its right.
fn named(p: &Palette, name: &str, sub: &str, side: impl IntoIterator<Item = El>) -> El {
    line(p, None, name, sub, side)
}

fn block(children: impl IntoIterator<Item = El>) -> El {
    col().w_full().gap(14.0).children(children)
}

/// The page is connected once the service's own page is done: read the statuses again.
fn check_again(p: &Palette) -> El {
    soft_button(p, "Check again").key("check-again").on_press(|s: &mut State| {
        let route = s.route.clone();
        crate::app::navigate(s, route);
    })
}

/// "Last webhook event 3m ago."
fn last_event(at: Option<f64>, now: f64) -> String {
    match at.map(|at| ago(at, now)) {
        None => "No webhook events yet.".into(),
        Some(text) if text == "now" => "Last webhook event just now.".into(),
        Some(text) => format!("Last webhook event {text} ago."),
    }
}

/// The question before something is removed, and its two answers.
fn confirm(p: &Palette, question: &str, yes: &str, on_yes: fn(&mut State), on_no: fn(&mut State)) -> El {
    buttons([
        note(p, question),
        danger(p, yes).key("confirm-remove").on_press(on_yes),
        quiet_button(p, "Keep").key("cancel-remove").on_press(on_no),
    ])
}

/* ---------- GitHub ---------- */

fn github_form(s: &State, p: &Palette) -> El {
    let forms = &s.integrations;
    if let Some(url) = &forms.github_start {
        return block([
            text(
                p,
                "GitHub asks you to confirm the App, then where to install it. Pick the repositories agents may use, \
                 then come back here.",
            ),
            buttons([
                external(p, "Continue on GitHub", true, url.clone()).key("github-continue"),
                check_again(p),
                quiet_button(p, "Cancel")
                    .key("github-cancel")
                    .on_press(|s: &mut State| s.integrations.github_start = None),
            ]),
        ]);
    }
    let name = input(p, "github-name", "GitHub App name", &forms.github_name, false, "")
        .on_edit(|s: &mut State| &mut s.integrations.github_name)
        .on_submit(|s: &mut State, _| start_github(s));
    let owner = segments(
        p,
        &[(false, "My account"), (true, "An organization")],
        Some(forms.github_org_owner),
        |s: &mut State, org| {
            s.integrations.github_org_owner = org;
            s.integrations.github_notice = None;
        },
    );
    let org = forms.github_org_owner.then(|| {
        let org = input(p, "github-org", "Organization login", &forms.github_org, true, "acme")
            .on_edit(|s: &mut State| &mut s.integrations.github_org)
            .on_submit(|s: &mut State, _| start_github(s));
        field(p, "Organization", org)
    });
    let create =
        press_if(forms.github_busy.is_none(), primary(p, "Create on GitHub").key("github-create"), start_github);
    let about = "GitHub opens with the App filled in. Create it there, then pick the repositories agents may use.";
    block(
        [
            Some(text(p, about)),
            Some(field(p, "App name", name)),
            Some(row().child(owner)),
            org,
            Some(buttons([create])),
        ]
        .into_iter()
        .flatten(),
    )
}

fn install_row(p: &Palette, item: &GitHubInstallation) -> El {
    let mut parts = vec![
        if item.account_type == GitHubInstallationAccountType::Organization { "Organization" } else { "Personal" },
        if item.repository_selection == GitHubInstallationRepositorySelection::All {
            "all repositories"
        } else {
            "selected repositories"
        },
    ];
    if item.suspended {
        parts.push("suspended");
    }
    let manage = opens(quiet_button(p, "Manage"), item.manage_url.clone()).key(format!("manage-{}", item.id.0));
    line(p, None, &item.account, &parts.join(" · "), [manage])
}

fn github_connected(s: &State, p: &Palette, status: &GitHubStatus) -> Option<El> {
    let app = status.app.as_ref()?;
    let forms = &s.integrations;
    let install_url = format!("https://github.com/apps/{}/installations/new", app.slug);
    let refreshing = forms.github_busy == Some("refresh");
    let refresh = soft_button(p, if refreshing { "Refreshing" } else { "Refresh" }).key("github-refresh");
    let sub = format!("App on {}. {}", app.owner, last_event(status.last_event_at.map(|at| at.0), s.now));
    let head = named(
        p,
        &app.name,
        &sub,
        [
            external(p, "App settings", false, app.html_url.clone()).key("github-settings"),
            press_if(!refreshing, refresh, refresh_github),
        ],
    );
    let moved = status.app_api_url.as_ref().filter(|old| **old != status.api_url).map(|old| {
        text(
            p,
            format!(
                "Farstep has a new address. The App still sends webhooks to {old}. Press Refresh to move them to {}.",
                status.api_url
            ),
        )
    });
    let rest = if status.installations.is_empty() {
        vec![
            text(p, "Install the App on your account or an organization and pick the repositories agents may use."),
            buttons([external(p, "Install on GitHub", true, install_url).key("github-install"), check_again(p)]),
        ]
    } else {
        let foot = if forms.github_confirm_remove {
            confirm(p, "Remove the App from Farstep?", "Remove", forget_github, |s| {
                s.integrations.github_confirm_remove = false
            })
        } else {
            buttons([
                external(p, "Install on another account", false, install_url).key("github-install"),
                quiet_button(p, "Remove App")
                    .key("github-remove")
                    .on_press(|s: &mut State| s.integrations.github_confirm_remove = true),
            ])
        };
        let start =
            format!("To start work from GitHub, write @{} in a comment on an issue or a pull request.", app.slug);
        vec![rows(p, status.installations.iter().map(|item| install_row(p, item))), text(p, start), foot]
    };
    Some(block([head].into_iter().chain(moved).chain(rest)))
}

fn github(s: &State, p: &Palette, room: f32) -> Option<El> {
    let Some(Ok(status)) = &s.data.github else { return None };
    let at = match (&status.app, status.installations.is_empty()) {
        (None, _) => Some(1),
        (_, true) => Some(2),
        _ => None,
    };
    let title = if status.app.is_none() { "Connect GitHub" } else { "GitHub" };
    let body = if status.app.is_none() { Some(github_form(s, p)) } else { github_connected(s, p, status) };
    let children = [
        at.map(|at| steps(p, at, 2)),
        s.integrations.github_notice.as_ref().map(|notice| bad(p, notice)),
        body,
        Some(note(p, "Agents never see the token. Farstep adds one that lasts an hour to each GitHub request.")),
    ];
    Some(dialog(p, service_logo(Service::GitHub), title, room, close_service, children.into_iter().flatten()))
}

/* ---------- Linear ---------- */

fn addresses(s: &State, p: &Palette, status: &LinearStatus) -> [El; 2] {
    [
        field(p, "Callback URL", copy_row(s, p, "linear-callback", &status.callback_url)),
        field(p, "Webhook URL", copy_row(s, p, "linear-webhook", &status.webhook_url)),
    ]
}

/// Step 1: the app is made in Linear, by hand.
fn linear_app(s: &State, p: &Palette, status: &LinearStatus) -> El {
    let about = text(
        p,
        "Linear opens its form for a new app. Name it Farstep, or what people will mention. Paste these two \
         addresses, turn on Webhooks, and tick Agent session events and App events.",
    );
    let next = buttons([
        external(p, "Open Linear", true, NEW_LINEAR_APP.into()).key("linear-new-app"),
        quiet_button(p, "I made the app")
            .key("linear-made")
            .on_press(|s: &mut State| s.integrations.linear_made = true),
    ]);
    block([about].into_iter().chain(addresses(s, p, status)).chain([next]))
}

/// Step 2: its keys.
fn linear_keys(s: &State, p: &Palette) -> El {
    let forms = &s.integrations;
    let client_id = input(p, "linear-client-id", "Client ID", &forms.linear_client_id, true, "")
        .on_edit(|s: &mut State| &mut s.integrations.linear_client_id)
        .on_submit(|s: &mut State, _| save_linear(s));
    let client_secret = input(p, "linear-client-secret", "Client secret", &forms.linear_client_secret, true, "")
        .secure()
        .on_edit(|s: &mut State| &mut s.integrations.linear_client_secret)
        .on_submit(|s: &mut State, _| save_linear(s));
    let webhook = "Webhook signing secret";
    let webhook_secret =
        input(p, "linear-webhook-secret", webhook, &forms.linear_webhook_secret, true, "lin_wh_… (optional)")
            .secure()
            .on_edit(|s: &mut State| &mut s.integrations.linear_webhook_secret)
            .on_submit(|s: &mut State, _| save_linear(s));
    let back = quiet_button(p, if forms.linear_editing { "Cancel" } else { "Back" });
    block([
        text(p, "Linear shows these on the page of the app that you made."),
        field(p, "Client ID", client_id),
        field(p, "Client secret", client_secret),
        field(p, webhook, webhook_secret),
        buttons([
            press_if(forms.linear_busy != Some("save"), primary(p, "Save app").key("linear-save"), save_linear),
            back.key("linear-cancel").on_press(close_linear_form),
        ]),
    ])
}

/// The deployment moved to a new domain since the app was saved: Linear still names the old one.
fn linear_moved(s: &State, p: &Palette, status: &LinearStatus) -> Option<El> {
    let old = status.app_webhook_url.as_ref().filter(|old| **old != status.webhook_url)?;
    let about = text(
        p,
        format!(
            "Farstep has a new address. Linear still sends webhooks to {old}. In Linear, open Settings > API, edit \
             this app, and paste these as its callback URL and webhook URL."
        ),
    );
    let ready = s.integrations.linear_busy != Some("moved");
    let done = buttons([press_if(ready, primary(p, "I changed them").key("linear-moved"), moved_linear)]);
    Some(block([about].into_iter().chain(addresses(s, p, status)).chain([done])))
}

fn change_app(p: &Palette) -> El {
    quiet_button(p, "Change app").key("linear-change").on_press(|s: &mut State| {
        s.integrations.linear_editing = true;
        s.integrations.linear_notice = None;
    })
}

/// Step 3: Linear's own page approves the app.
fn linear_sign_in(s: &State, p: &Palette) -> El {
    let forms = &s.integrations;
    let go = match &forms.linear_start {
        Some(url) => external(p, "Continue in Linear", true, url.clone()).key("linear-continue"),
        None => {
            let connect = primary(p, "Connect Linear").key("linear-connect");
            press_if(forms.linear_busy != Some("connect"), connect, connect_linear)
        }
    };
    let check = forms.linear_start.is_some().then(|| check_again(p));
    block([
        text(
            p,
            "Approve the app in Linear. It joins the workspace as its own user: agents act as it, and people can \
             mention it or delegate issues to it.",
        ),
        buttons([go].into_iter().chain(check).chain([change_app(p)])),
    ])
}

/// The menu of projects a Linear request can start its thread in.
fn pick_linear_project(s: &mut State, tx: &mut Tx) {
    let Some(Ok(status)) = &s.data.linear else { return };
    let selected = status.project_id.clone().unwrap_or_default();
    let mut items = vec![(String::new(), "The first project".to_owned())];
    items.extend(s.data.projects.iter().map(|project| (project.id.clone(), project.name.clone())));
    crate::select::open(s, tx, "linear-project", Options::new(items, selected), |s: &mut State, picked| {
        set_linear_project(s, (!picked.is_empty()).then(|| picked.to_owned()));
    });
}

fn linear_connected(s: &State, p: &Palette, status: &LinearStatus) -> Option<El> {
    let workspace = status.workspace.as_ref()?;
    let forms = &s.integrations;
    let events = if status.webhooks {
        last_event(status.last_event_at.map(|at| at.0), s.now)
    } else {
        "Webhooks are off: add the signing secret to start threads from Linear.".into()
    };
    let open = external(p, "Open", false, format!("https://linear.app/{}", workspace.url_key)).key("linear-open");
    let head = named(p, &workspace.name, &format!("Agents act as {}. {events}", workspace.app_user_name), [open]);
    let project = status.webhooks.then(|| {
        let chosen = status
            .project_id
            .as_ref()
            .and_then(|id| s.data.projects.iter().find(|project| &project.id == id))
            .map_or("The first project", |project| project.name.as_str());
        let pick = select_box(p, chosen).key("linear-project").on_press(pick_linear_project);
        field(p, "Mentions and delegations start threads in", pick)
    });
    let foot = if forms.linear_confirm_remove {
        confirm(p, "Disconnect Linear?", "Disconnect", forget_linear, |s| s.integrations.linear_confirm_remove = false)
    } else {
        buttons([
            change_app(p),
            quiet_button(p, "Disconnect")
                .key("linear-remove")
                .on_press(|s: &mut State| s.integrations.linear_confirm_remove = true),
        ])
    };
    Some(block([head].into_iter().chain(project).chain([foot])))
}

fn linear(s: &State, p: &Palette, room: f32) -> Option<El> {
    let Some(Ok(status)) = &s.data.linear else { return None };
    let forms = &s.integrations;
    let connected = status.workspace.is_some();
    // Make the app, paste its keys, approve it. A connected Linear has no steps.
    let at = match (status.client_id.is_some(), forms.linear_editing) {
        (false, _) => Some(if forms.linear_made { 2 } else { 1 }),
        (true, _) if connected => None,
        (true, true) => Some(2),
        (true, false) => Some(3),
    };
    let body = match at {
        Some(1) => Some(linear_app(s, p, status)),
        Some(3) => Some(linear_sign_in(s, p)),
        None if !forms.linear_editing => linear_connected(s, p, status),
        _ => Some(linear_keys(s, p)),
    };
    let heading = at.map(|at| {
        let name = ["Create the app in Linear", "Paste its keys", "Approve it"][at - 1];
        label(name, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c())
    });
    let children = [
        at.map(|at| steps(p, at, 3)),
        heading,
        forms.linear_notice.as_ref().map(|notice| bad(p, notice)),
        linear_moved(s, p, status).filter(|_| !forms.linear_editing),
        body,
        Some(note(p, "Agents never see these keys. Farstep adds them to each Linear request.")),
    ];
    let title = if at.is_none() { "Linear" } else { "Connect Linear" };
    Some(dialog(p, service_logo(Service::Linear), title, room, close_service, children.into_iter().flatten()))
}

/* ---------- Cloudflare ---------- */

fn cloudflare_form(s: &State, p: &Palette, replacing: bool) -> El {
    let forms = &s.integrations;
    let token = input(p, "cloudflare-token", "Cloudflare API token", &forms.cloudflare_token, true, "")
        .secure()
        .on_edit(|s: &mut State| &mut s.integrations.cloudflare_token)
        .on_submit(|s: &mut State, _| connect_cloudflare(s, None));
    let about =
        "Cloudflare opens with the permissions filled in. Pick the account, create the token, then paste it here.";
    let create = external(p, "Create a token on Cloudflare", false, CLOUDFLARE_TOKEN_URL.into()).key("cloudflare-new");
    let rest = if forms.cloudflare_accounts.is_empty() {
        let connect = primary(p, if forms.cloudflare_busy { "Checking" } else { "Connect" }).key("cloudflare-connect");
        let cancel = replacing.then(|| {
            quiet_button(p, "Cancel").key("cloudflare-cancel").on_press(|s: &mut State| {
                s.integrations.cloudflare_editing = false;
                s.integrations.cloudflare_token = rune::TextEdit::default();
                s.integrations.cloudflare_notice = None;
            })
        });
        buttons([press_if(!forms.cloudflare_busy, connect, |s| connect_cloudflare(s, None))].into_iter().chain(cancel))
    } else {
        let accounts = forms.cloudflare_accounts.iter().map(|account| {
            let id = account.id.clone();
            let next = icon(&icons::CHEVRON_RIGHT_W2, 13.0, p.ink3.c());
            press_if(
                !forms.cloudflare_busy,
                line(p, None, &account.name, "", [next]).key(format!("cloudflare-{id}")),
                move |s| connect_cloudflare(s, Some(id.clone())),
            )
        });
        field(p, "This token reaches several accounts. Deploy to:", rows(p, accounts))
    };
    block([text(p, about), row().child(create), field(p, "API token", token), rest])
}

fn cloudflare_body(s: &State, p: &Palette, status: &CloudflareStatus) -> El {
    let Some(account) = &status.account else { return cloudflare_form(s, p, false) };
    let forms = &s.integrations;
    let since = match status.connected_at.map(|at| ago(at.0, s.now)) {
        None => "Set up by the installer".into(),
        Some(text) if text == "now" => "Connected just now".into(),
        Some(text) => format!("Connected {text} ago"),
    };
    let foot = if forms.cloudflare_editing {
        cloudflare_form(s, p, true)
    } else if forms.cloudflare_confirm_remove {
        confirm(p, "Stop deploys from this Farstep?", "Disconnect", disconnect_cloudflare, |s| {
            s.integrations.cloudflare_confirm_remove = false
        })
    } else {
        let change = soft_button(p, "Change account").key("cloudflare-change").on_press(|s: &mut State| {
            s.integrations.cloudflare_editing = true;
            s.integrations.cloudflare_notice = None;
        });
        // The installer's token is part of the deployment.
        let remove = status.connected_at.is_some().then(|| {
            quiet_button(p, "Disconnect")
                .key("cloudflare-remove")
                .on_press(|s: &mut State| s.integrations.cloudflare_confirm_remove = true)
        });
        buttons([change].into_iter().chain(remove))
    };
    block([named(p, &account.name, &since, []), foot])
}

fn cloudflare(s: &State, p: &Palette, room: f32) -> Option<El> {
    let Some(Ok(status)) = &s.data.cloudflare else { return None };
    let title = if status.account.is_none() { "Connect Cloudflare" } else { "Cloudflare" };
    let notice = s.integrations.cloudflare_notice.as_ref().map(|notice| bad(p, notice));
    let about = "Agents never see the token. Farstep adds it only to a deploy, in projects where deploys are on. \
                 A token you paste also reads the cost on the Usage page, if it is for the account Farstep runs in.";
    let children = notice.into_iter().chain([cloudflare_body(s, p, status), note(p, about)]);
    Some(dialog(p, service_logo(Service::Cloudflare), title, room, close_service, children))
}

/// The open service's dialog, over the window. `room` is the app window's height.
pub fn view(s: &State, p: &Palette, room: f32) -> Option<El> {
    match s.integrations.open? {
        Service::GitHub => github(s, p, room),
        Service::Linear => linear(s, p, room),
        Service::Cloudflare => cloudflare(s, p, room),
    }
}
