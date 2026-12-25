//! Settings, Project, Environment (`Environment.ts`): the secrets that Farstep adds to requests, and
//! the setup that an agent changed after a yes on a card.

use rune::{El, col, row};

use super::flat;
use super::parts::{button, icon, label, list_box, quiet_button, save_actions, setting_head, window_head, window_page};
use crate::app::{DEFAULT_SIZE, SetupPart, State, save_environment};
use crate::generated::contract::{Environment, NetworkAccess, WorkspaceSize};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

const GITHUB: &str = "GITHUB_TOKEN";

/// `SIZE_LABEL`.
fn size_text(size: WorkspaceSize) -> &'static str {
    match size {
        WorkspaceSize::Basic => "1/4 vCPU, 1 GB memory, 4 GB disk",
        WorkspaceSize::Standard1 => "4 vCPU, 4 GB memory, 8 GB disk",
        WorkspaceSize::Standard2 => "4 vCPU, 6 GB memory, 12 GB disk",
        WorkspaceSize::Standard3 => "4 vCPU, 8 GB memory, 16 GB disk",
        WorkspaceSize::Standard4 => "4 vCPU, 12 GB memory, 20 GB disk",
    }
}

fn network_facts(env: &Environment) -> Vec<String> {
    match env.network.unwrap_or(NetworkAccess::Limited) {
        NetworkAccess::None => vec!["No internet access".into()],
        NetworkAccess::Full => vec!["Agents reach every address".into()],
        NetworkAccess::Limited => {
            let hosts = &env.allowed_hosts;
            let also = (!hosts.is_empty()).then(|| format!("Also allowed: {}", hosts.join(", ")));
            let packages = (env.package_managers == Some(false)).then(|| "No package registries".to_owned());
            let pages = (env.web_pages == Some(false)).then(|| "No web pages of other hosts".to_owned());
            [also, packages, pages].into_iter().flatten().collect()
        }
    }
}

/// The names in a `.env` text. The values do not show.
fn variable_names(text: &str) -> Vec<&str> {
    text.lines()
        .map(|line| line.trim().trim_start_matches("export "))
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| Some(line.split_once('=')?.0.trim()))
        .collect()
}

/// A part that differs from a new project: its name, what holds, and its code when it has some.
type Changed<'a> = (SetupPart, &'static str, String, Option<&'a str>);

/// `changedParts`.
fn changed_parts(env: &Environment) -> Vec<Changed<'_>> {
    let size = env.size.filter(|size| *size != DEFAULT_SIZE);
    let script = env.setup_script.trim();
    let names = variable_names(env.env_vars.as_deref().unwrap_or_default());
    let network = network_facts(env);
    [
        size.map(|size| (SetupPart::Size, "Workspace size", size_text(size).to_owned(), None)),
        (!script.is_empty()).then(|| {
            let about = "Runs in each new workspace, before the agent works.".to_owned();
            (SetupPart::Script, "Setup script", about, Some(script))
        }),
        (!names.is_empty())
            .then(|| (SetupPart::Variables, "Variables", format!("Agents can read them: {}.", names.join(", ")), None)),
        (!network.is_empty()).then(|| (SetupPart::Network, "Network access", format!("{}.", network.join(". ")), None)),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// There is nothing to set here: a part shows while it differs, with a way back.
fn changed_part(p: &Palette, (part, title, text, code): Changed<'_>) -> El {
    let act = if matches!(part, SetupPart::Script | SetupPart::Variables) { "Remove" } else { "Use the default" };
    let back = button(p, act, false, 36.0)
        .key(format!("setup-{title}"))
        .label(format!("{title}: use the default"))
        .on_press(move |s: &mut State| s.env_back.push(part));
    let code = code.map(|code| {
        row()
            .w_full()
            .py(12.0)
            .px(16.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(label(code, mono(tokens::TYPE_CODE, 20.0, 400.0), p.ink2.c()).wrap().selectable(true))
    });
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(flat::note(p, text));
    let line = row().w_full().gap(16.0).items_center().child(words).child(back);
    col().w_full().gap(12.0).child(line).children(code)
}

pub fn view(s: &State, p: &Palette) -> El {
    let actions = save_actions(s, p, !s.env_back.is_empty(), save_environment);
    let head = window_head(
        p,
        "Environment",
        "Agents work in a container of their own, and set it up themselves. To change the setup, such as the sites \
         that agents reach, ask in the project chat.",
        Some(actions),
    );
    let secrets = s.data.environment.as_ref().map(|env| env.secrets.as_slice()).unwrap_or(&[]);
    let github = secrets.iter().any(|secret| secret.name.starts_with(GITHUB));
    let mut rows = vec![secret_row(p, GITHUB, "github.com, api.github.com", github, false)];
    rows.extend(
        secrets
            .iter()
            .filter(|secret| !secret.name.starts_with(GITHUB))
            .map(|secret| secret_row(p, &secret.name, &secret.host, true, true)),
    );
    let mut items = vec![
        col()
            .w_full()
            .gap(12.0)
            .child(
                row()
                    .w_full()
                    .items_end()
                    .justify_between()
                    .gap(16.0)
                    .child(setting_head(p, "Secrets", "Keys that Farstep adds to requests to one host."))
                    .child(button(p, "Add secret", false, 36.0)),
            )
            .child(
                row()
                    .w_full()
                    .py(12.0)
                    .px(16.0)
                    .gap(10.0)
                    .radius(tokens::RADIUS_CARD)
                    .fill(p.sunken.c())
                    .border(1.0, p.line.c())
                    .child(icon(&icons::LOCK, 15.0, p.ink3.c()).mt(1.0))
                    .child(label(
                        "Secret values never enter the container, so an agent cannot read or leak them.",
                        sans(13.0, 19.5, 400.0),
                        p.ink2.c(),
                    )),
            )
            .child(list_box(p, rows))
            .children(
                (!github)
                    .then(|| flat::note(p, "Add a GitHub token so threads can clone, push and open pull requests.")),
            ),
    ];
    let changed = s.data.environment.as_ref().map(changed_parts).unwrap_or_default();
    items.extend(changed.into_iter().filter(|(part, ..)| !s.env_back.contains(part)).map(|one| changed_part(p, one)));
    window_page(head, items)
}

/// `.secret-row`: name, hosts, a masked value and the actions.
fn secret_row(p: &Palette, name: &str, host: &str, set: bool, removable: bool) -> El {
    let small = mono(tokens::TYPE_CODE, 18.75, 400.0);
    let value = if set {
        label("••••••••", small.tracking(1.5), p.ink3.c())
    } else {
        label("Not set", small, p.signal.c())
    };
    let mut actions = row().gap(0.0).items_center().child(quiet_button(p, if set { "Replace" } else { "Add" }));
    if removable {
        actions = actions.child(quiet_button(p, "Remove"));
    }
    row()
        .key(name.to_owned())
        .w_full()
        .min_h(52.0)
        .pt(8.0)
        .pr(10.0)
        .pb(8.0)
        .pl(16.0)
        .gap(12.0)
        .items_center()
        .child(
            label(name, mono(tokens::TYPE_CODE, 18.75, 500.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(120.0)
                .truncate(),
        )
        .child(label(host, small, p.ink3.c()).grow(1.4).flex_basis(0.0).min_w(120.0).truncate())
        .child(row().w(96.0).child(value))
        .child(actions)
}
