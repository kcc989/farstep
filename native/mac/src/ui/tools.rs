//! Settings > Tools (`Integrations.ts`, `Controls.ts`): the services agents work in, what agents
//! may do.

use rune::{El, Icon};

use super::controls::tool_rules;
use super::flat::{line, page, primary, rows, section, soft_button, tile};
use crate::app::{State, ago};
use crate::generated::tokens::Palette;
use crate::integrations::Service;

/// Served by the web app from packages/web/public/logos.
const GITHUB: Icon = Icon::svg("logo-github", include_str!("../../../../packages/web/public/logos/github.svg"));
const LINEAR: Icon = Icon::svg("logo-linear", include_str!("../../../../packages/web/public/logos/linear.svg"));
const CLOUDFLARE: Icon =
    Icon::svg("logo-cloudflare", include_str!("../../../../packages/web/public/logos/cloudflare.svg"));

pub fn service_logo(service: Service) -> &'static Icon {
    match service {
        Service::GitHub => &GITHUB,
        Service::Linear => &LINEAR,
        Service::Cloudflare => &CLOUDFLARE,
    }
}

/// How a service stands, in one line, and the word on its button. No button until its status is read.
fn standing(s: &State, service: Service) -> (String, Option<&'static str>) {
    const LOADING: &str = "Loading";
    match service {
        Service::GitHub => match &s.data.github {
            None => (LOADING.into(), None),
            Some(Err(())) => ("Could not load GitHub.".into(), None),
            Some(Ok(status)) if status.app.is_none() => {
                ("Agents open pull requests and answer reviews.".into(), Some("Connect"))
            }
            Some(Ok(status)) if status.installations.is_empty() => {
                ("One step left: pick the repositories.".into(), Some("Finish"))
            }
            Some(Ok(status)) => {
                let accounts: Vec<&str> = status.installations.iter().map(|item| item.account.as_str()).collect();
                let heard = match status.last_event_at.map(|at| ago(at.0, s.now)) {
                    None => String::new(),
                    Some(text) if text == "now" => " Heard from it just now.".into(),
                    Some(text) => format!(" Heard from it {text} ago."),
                };
                (format!("Connected to {}.{heard}", accounts.join(", ")), Some("Manage"))
            }
        },
        Service::Linear => match &s.data.linear {
            None => (LOADING.into(), None),
            Some(Err(())) => ("Could not load Linear.".into(), None),
            Some(Ok(status)) => match &status.workspace {
                _ if status.client_id.is_none() => {
                    ("Give an issue to Farstep, and a thread starts on it.".into(), Some("Connect"))
                }
                None => ("One step left: approve the app in Linear.".into(), Some("Finish")),
                Some(workspace) => (
                    format!("Connected to {}. Agents act as {}.", workspace.name, workspace.app_user_name),
                    Some("Manage"),
                ),
            },
        },
        Service::Cloudflare => match &s.data.cloudflare {
            None => (LOADING.into(), None),
            Some(Err(())) => ("Could not load the Cloudflare connection.".into(), None),
            Some(Ok(status)) if status.connected_at.is_none() => {
                ("Deploy projects to your account, and see what Farstep costs.".into(), Some("Connect"))
            }
            Some(Ok(status)) => match &status.account {
                Some(account) => (format!("Projects deploy to {}.", account.name), Some("Manage")),
                None if status.deploys => ("Pick the account that projects deploy to.".into(), Some("Manage")),
                None => ("Connected.".into(), Some("Manage")),
            },
        },
    }
}

pub fn view(s: &State, p: &Palette) -> El {
    let services = [(Service::GitHub, "GitHub"), (Service::Linear, "Linear"), (Service::Cloudflare, "Cloudflare")].map(
        |(service, name)| {
            let (sub, word) = standing(s, service);
            let open = word.map(|word| {
                let button = if word == "Manage" { soft_button(p, word) } else { primary(p, word) };
                button.key(format!("service-{name}")).on_press(move |s: &mut State| s.integrations.open = Some(service))
            });
            line(p, Some(tile(service_logo(service), 40.0)), name, &sub, open)
        },
    );
    let services = section(p, "Services", None, [rows(p, services)]);
    page("tools-page", std::iter::once(services).chain(tool_rules(s, p)))
}
