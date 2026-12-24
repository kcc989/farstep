//! Settings, Project, Environment (`Environment.ts`): the container template every
//! thread of the project starts from.

use rune::{El, Tx, col, el, row, text_input};

use super::general::{field_box, select_box};
use super::parts::{
    button, elevate, icon, label, list_box, quiet_button, save_actions, segmented, setting_head, window_head,
    window_page,
};
use crate::app::{DEFAULT_SIZE, State, run_then_reload, save_environment};
use crate::generated::contract::{ClearSetupCache, GetSetupCachePayload, NetworkAccess, WorkspaceSize};
use crate::generated::icons;
use crate::generated::network::PACKAGE_MANAGER_HOSTS;
use crate::generated::tokens::{self, Palette};
use crate::select::Options;
use crate::theme::{mono, sans};

const GITHUB: &str = "GITHUB_TOKEN";

/// `SIZE_LABEL`, in `WorkspaceSize.literals` order.
const SIZES: [(WorkspaceSize, &str, &str); 5] = [
    (WorkspaceSize::Basic, "basic", "1/4 vCPU, 1 GB memory, 4 GB disk"),
    (WorkspaceSize::Standard1, "standard-1", "4 vCPU, 4 GB memory, 8 GB disk"),
    (WorkspaceSize::Standard2, "standard-2", "4 vCPU, 6 GB memory, 12 GB disk"),
    (WorkspaceSize::Standard3, "standard-3", "4 vCPU, 8 GB memory, 16 GB disk"),
    (WorkspaceSize::Standard4, "standard-4", "4 vCPU, 12 GB memory, 20 GB disk"),
];

fn size_title(size: WorkspaceSize, text: &str) -> String {
    if size == DEFAULT_SIZE { format!("{text} (default)") } else { text.to_owned() }
}

fn pick_size(s: &mut State, tx: &mut Tx) {
    let selected = SIZES.iter().find(|(size, ..)| *size == s.env_size).map_or("standard-1", |(_, id, _)| id);
    let items = SIZES.iter().map(|(size, id, text)| ((*id).to_owned(), size_title(*size, text)));
    crate::select::open(s, tx, "env-size", Options::new(items, selected), |s: &mut State, picked| {
        if let Some((size, ..)) = SIZES.iter().find(|(_, id, _)| *id == picked) {
            s.env_size = *size;
        }
    });
}

/// Whether the page holds something that is not saved. A project's first environment always does.
fn env_changed(s: &State) -> bool {
    let Some(env) = &s.data.environment else { return true };
    env.name != s.env_name.text
        || env.size.unwrap_or(DEFAULT_SIZE) != s.env_size
        || env.setup_script != s.env_setup.text
        || env.allowed_hosts != s.env_hosts
        || env.env_vars.as_deref().unwrap_or_default() != s.env_vars.text.as_str()
        || env.network.unwrap_or(NetworkAccess::Limited) != s.env_network
        || env.package_managers.unwrap_or(true) != s.env_package_managers
        || env.web_pages.unwrap_or(true) != s.env_web_pages
}

pub fn view(s: &State, p: &Palette) -> El {
    let actions = save_actions(s, p, env_changed(s), save_environment);
    let head = window_head(
        p,
        "Default environment",
        "A template for every container in this project. Changes apply to new containers.",
        Some(actions),
    );

    let title = |text: &str| label(text, sans(14.0, 21.0, 600.0), p.ink.c());
    let size_text = SIZES.iter().find(|(size, ..)| *size == s.env_size).map_or("", |(_, _, text)| text);
    let size = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(6.0)
        .child(title("Workspace size"))
        .child(select_box(p, &size_title(s.env_size, size_text)).key("env-size").on_press(pick_size))
        .child(
            label(
                "Larger workspaces cost more. A workspace takes a new size at its next start.",
                sans(tokens::TYPE_META, 18.75, 400.0),
                p.ink3.c(),
            )
            .wrap(),
        );
    let name = col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(6.0).child(title("Name")).child(
        field_box(p, 38.0).items_center().child(
            text_input(&s.env_name, sans(14.0, 21.0, 400.0))
                .key("env-name")
                .label("Name")
                .color(p.ink.c())
                .on_edit(|s: &mut State| &mut s.env_name)
                .grow(1.0),
        ),
    );
    let pair = row().w_full().gap(16.0).child(size).child(name);

    let sub = sans(tokens::TYPE_META, 18.75, 400.0);
    let mut setup = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Setup script",
            "Runs with bash in the repository after a fresh clone, before the agent starts. What it installs is \
             cached for two days when it finishes within five minutes.",
        ))
        .child(code_editor(p, &s.env_setup, "env-setup", "Setup script", "bun install --frozen-lockfile", |s| {
            &mut s.env_setup
        }));
    if let Some(environment) = &s.data.environment {
        let status = match &s.data.setup_cache {
            None => "The setup cache could not be read.".to_owned(),
            Some(None) => {
                "No setup cache yet. The next new container runs the script and saves what it installs.".into()
            }
            Some(Some(cache)) => format!(
                "Setup cache built {}, {}. New containers restore it and skip the script.",
                format_age(cache.built_at.0, s.now),
                format_bytes(cache.bytes.0)
            ),
        };
        let mut cache_row = row()
            .w_full()
            .justify_between()
            .items_center()
            .gap(12.0)
            .child(label(status, sub, p.ink3.c()).wrap().shrink());
        if matches!(s.data.setup_cache, Some(Some(_))) {
            let id = environment.id.clone();
            cache_row = cache_row.child(button(p, "Rebuild", false, 32.0).on_press(move |s: &mut State| {
                let payload = GetSetupCachePayload { environment_id: id.clone() };
                run_then_reload(s, move |client| client.call::<ClearSetupCache>(&payload).is_ok());
            }));
        }
        setup = setup.child(cache_row);
    }

    let variables = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Environment variables",
            "One NAME=value per line, in .env format. Set in every command the agent runs, not in the setup script.",
        ))
        .child(code_editor(
            p,
            &s.env_vars,
            "env-vars",
            "Environment variables",
            "NODE_ENV=development\nLOG_LEVEL=debug",
            |s| &mut s.env_vars,
        ))
        .child(
            label("Agents can read these values. Put keys and tokens in a network secret instead.", sub, p.ink3.c())
                .mt(3.0),
        );

    let note = match s.env_network {
        NetworkAccess::None => "No internet. Only GitHub, the agent's own model service and network-secret hosts.",
        NetworkAccess::Limited => "GitHub, the model service, network-secret hosts and the hosts below.",
        NetworkAccess::Full => "Any host. Network secrets still go only to their own hosts.",
    };
    let choices = [(NetworkAccess::None, "None"), (NetworkAccess::Limited, "Limited"), (NetworkAccess::Full, "Full")];
    let mut network = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Network access", note))
        .child(row().child(segmented(p, &choices, s.env_network, |s, choice| s.env_network = choice)));
    if s.env_network == NetworkAccess::Limited {
        network = network.child(limited(s, p));
    }
    let secrets = s.data.environment.as_ref().map(|env| env.secrets.as_slice()).unwrap_or(&[]);
    let github = secrets.iter().any(|secret| secret.name.starts_with(GITHUB));
    let mut rows = vec![secret_row(p, GITHUB, "github.com, api.github.com", github, false)];
    rows.extend(
        secrets
            .iter()
            .filter(|secret| !secret.name.starts_with(GITHUB))
            .map(|secret| secret_row(p, &secret.name, &secret.host, true, true)),
    );
    let mut secrets_section = col()
        .w_full()
        .gap(12.0)
        .child(
            row()
                .w_full()
                .items_end()
                .justify_between()
                .gap(16.0)
                .child(setting_head(
                    p,
                    "Network secrets",
                    "Added to requests by the proxy, after they leave the container.",
                ))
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
        .child(list_box(p, rows));
    if !github {
        secrets_section = secrets_section.child(label(
            "Add a GitHub token so threads can clone, push and open pull requests.",
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        ));
    }
    let items = vec![pair, setup, variables, network, secrets_section];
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

/// `.code-editor`: line numbers beside the text, at least five lines.
fn code_editor(
    p: &Palette,
    edit: &rune::TextEdit,
    key: &'static str,
    name: &'static str,
    placeholder: &'static str,
    field: fn(&mut State) -> &mut rune::TextEdit,
) -> El {
    let lines = edit.text.lines().count().max(5);
    let code = mono(tokens::TYPE_CODE, 22.0, 400.0);
    let gutter =
        col().pl(20.0).pr(12.0).items_end().children((1..=lines).map(|n| label(n.to_string(), code, p.ink3.c())));
    let input = text_input(edit, code)
        .key(key)
        .label(name)
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
        .on_edit(field)
        .grow(1.0)
        .pl(4.0)
        .pr(16.0);
    row()
        .w_full()
        .py(14.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(gutter)
        .child(input)
}

/// `.check-row`: a checkbox with its text.
fn check_row(p: &Palette, on: bool, text: &str) -> El {
    let check = row()
        .size(13.0, 13.0)
        .center()
        .radius(3.0)
        .fill(if on { p.signal.c() } else { p.raised.c() })
        .border(1.0, if on { p.signal.c() } else { p.ink3.c() });
    let check = if on { check.child(icon(&icons::CHECK_W24, 11.0, p.on_ink.c())) } else { check };
    row().gap(8.0).items_center().pl(4.0).child(check).child(label(text, sans(14.0, 21.0, 400.0), p.ink.c()))
}

const WEB_PAGES_NOTE: &str = "Agents can read a page that you, a search or a page they read named. Commands and the browser reach only the hosts above, and package managers are for downloads only.";

/// `.network-limited`: package managers, their hosts, and the extra allowed hosts.
fn limited(s: &State, p: &Palette) -> El {
    let count: usize = PACKAGE_MANAGER_HOSTS.iter().map(|(_, hosts)| hosts.len()).sum();
    let toggle_row = row()
        .gap(8.0)
        .items_center()
        .child(
            check_row(p, s.env_package_managers, "Allow package managers")
                .on_press(|s: &mut State| s.env_package_managers = !s.env_package_managers),
        )
        .child(
            label(
                if s.show_hosts { "Hide the list".to_owned() } else { format!("See the {count} hosts") },
                sans(14.0, 21.0, 400.0),
                p.signal.c(),
            )
            .on_press(|s: &mut State| s.show_hosts = !s.show_hosts),
        );
    let mut body = col().w_full().gap(12.0).child(toggle_row);
    if s.show_hosts {
        let groups = PACKAGE_MANAGER_HOSTS.iter().map(|(name, hosts)| {
            col()
                .w_full()
                .gap(2.0)
                .child(label(*name, sans(tokens::TYPE_META, 18.75, 500.0), p.ink2.c()))
                .child(label(hosts.join("  "), mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).wrap())
        });
        body = body.child(
            col()
                .w_full()
                .py(12.0)
                .px(16.0)
                .gap(10.0)
                .radius(tokens::RADIUS_CARD)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .children(groups),
        );
    }
    let chips = s.env_hosts.iter().map(|host| {
        let gone = host.clone();
        let remove = el()
            .size(22.0, 22.0)
            .center()
            .radius(tokens::RADIUS_PILL)
            .hover_fill(p.sunken.c())
            .child(icon(&icons::CLOSE_W2, 12.0, p.ink3.c()))
            .on_press(move |s: &mut State| s.env_hosts.retain(|item| *item != gone));
        elevate(
            row()
                .key(host.clone())
                .h(30.0)
                .pl(10.0)
                .pr(4.0)
                .gap(6.0)
                .items_center()
                .radius(tokens::RADIUS_PILL)
                .fill(p.raised.c()),
            p.control,
        )
        .child(label(host, mono(tokens::TYPE_CODE, 16.0, 400.0), p.ink.c()))
        .child(remove)
    });
    let add = row()
        .w(180.0)
        .h(30.0)
        .px(12.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(
            text_input(&s.host_draft, mono(tokens::TYPE_CODE, 16.0, 400.0))
                .key("host-draft")
                .label("Add a host")
                .placeholder("Add a host, *.example.com", p.ink3.c())
                .color(p.ink.c())
                .on_edit(|s: &mut State| &mut s.host_draft)
                .on_submit(|s: &mut State, _| {
                    let host = s.host_draft.text.trim().to_lowercase();
                    if !host.is_empty() && !s.env_hosts.contains(&host) {
                        s.env_hosts.push(host);
                    }
                    s.host_draft = rune::TextEdit::default();
                })
                .grow(1.0),
        );
    body.child(label("Allowed hosts", sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(row().w_full().gap(8.0).items_center().children(chips).child(add))
        .child(
            check_row(p, s.env_web_pages, "Read web pages of other hosts")
                .on_press(|s: &mut State| s.env_web_pages = !s.env_web_pages),
        )
        .child(label(WEB_PAGES_NOTE, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap())
}

/// "184 MB", "1.2 GB", "12 KB" (`formatBytes` on this page).
fn format_bytes(bytes: f64) -> String {
    if bytes >= 1e9 {
        format!("{:.1} GB", bytes / 1e9)
    } else if bytes >= 1e6 {
        format!("{} MB", (bytes / 1e6).round())
    } else {
        format!("{} KB", (bytes / 1e3).round().max(1.0))
    }
}

/// "just now", "12 min ago", "3 h ago", "2 d ago" (`formatAge`).
fn format_age(at: f64, now: f64) -> String {
    let minutes = ((now - at) / 60_000.0).round().max(0.0);
    if minutes < 60.0 {
        return if minutes <= 1.0 { "just now".into() } else { format!("{minutes} min ago") };
    }
    let hours = (minutes / 60.0).round();
    if hours < 24.0 { format!("{hours} h ago") } else { format!("{} d ago", (hours / 24.0).round()) }
}
