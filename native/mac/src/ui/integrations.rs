//! Settings > Account > Integrations (`Integrations.ts`, `Linear.ts`): the GitHub App and the
//! Linear OAuth app agents act as. Pages that GitHub and Linear serve open in the browser.

use rune::{El, PopupMenu, Span, TextEdit, Tx, col, el, rich, row, text_input};

use super::general::{field_box, select_box};
use super::parts::{
    button, elevate, icon, label, link, list_box, page_head, quiet_button, segmented, setting_head, settings_page,
};
use crate::app::{Route, State, ago};
use crate::generated::contract::{
    GitHubInstallation, GitHubInstallationAccountType, GitHubInstallationRepositorySelection, GitHubStatus,
    LinearStatus,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::integrations::{
    close_linear_form, connect_linear, forget_github, forget_linear, moved_linear, refresh_github, save_linear,
    set_linear_project, start_github,
};
use crate::theme::{mono, sans};

/// Linear's form for a new OAuth application.
const NEW_LINEAR_APP: &str = "https://linear.app/settings/api/applications/new";

const META: rune::tok::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);

/// Opens `url` in the browser when the element is pressed.
fn opens(element: El, url: String) -> El {
    element.on_press(move |_: &mut State, tx: &mut Tx| {
        let _ = tx.open_url_redacted(&url);
    })
}

/// `.button` that leaves the app: its text, then the external mark.
fn external(p: &Palette, text: &str, primary: bool, url: String) -> El {
    let ink = if primary { p.on_ink.c() } else { p.ink.c() };
    let base = row().h(36.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON);
    let body = if primary { base.fill(p.ink.c()) } else { elevate(base.fill(p.raised.c()), p.control) };
    opens(body.child(label(text, sans(13.0, 16.0, 500.0), ink)).child(icon(&icons::EXTERNAL, 14.0, ink)), url)
}

/// `.button`, faded and not pressable while its call runs.
fn action(p: &Palette, text: &str, primary: bool, busy: bool, press: fn(&mut State)) -> El {
    let base = button(p, text, primary, 36.0);
    if busy { base.opacity(0.45) } else { base.on_press(press) }
}

/// `.button-row`: buttons in a line, 4px under what comes before.
fn button_row(children: impl IntoIterator<Item = El>) -> El {
    row().w_full().pt(4.0).gap(8.0).items_center().children(children)
}

/// `.models-head`: the service's two-letter tile, its name and what agents do with it.
fn service_head(p: &Palette, letters: &str, title: &str, sub: &str) -> El {
    let tile = el().size(40.0, 40.0).center().radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c()).child(label(
        letters,
        mono(12.0, 12.0, 600.0).tracking(0.48),
        p.ink.c(),
    ));
    row().w_full().gap(12.0).items_center().child(tile).child(setting_head(p, title, sub))
}

/// `.github-next`: what to do next, in a sunken card.
fn next_card(p: &Palette, text: &str, children: impl IntoIterator<Item = El>) -> El {
    col()
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap())
        .children(children)
}

/// `.lock-note`: where the tokens live. `link_text`, when it is in `text`, opens Agent controls.
fn lock_note(p: &Palette, text: &str, link_text: Option<&str>) -> El {
    let spans = link_text
        .and_then(|part| text.find(part).map(|start| Span::new(start, start + part.len()).underline(p.ink2.c())))
        .into_iter()
        .collect();
    let body = rich(text, spans).font(sans(13.0, 19.5, 400.0)).color(p.ink2.c()).wrap().grow(1.0).flex_basis(0.0);
    let body = if link_text.is_some() { link(body.key("lock-note-controls"), Route::Controls) } else { body };
    row()
        .w_full()
        .py(12.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(el().mt(1.0).child(icon(&icons::LOCK, 15.0, p.ink3.c())))
        .child(body)
}

/// `.field`: a small label over an input.
fn field(p: &Palette, title: &str, input: El) -> El {
    col().w_full().gap(6.0).child(label(title, sans(12.5, 18.75, 500.0), p.ink2.c())).child(input)
}

/// An `input` the owner types in.
fn input(p: &Palette, key: &'static str, title: &str, edit: &TextEdit, monospace: bool, placeholder: &str) -> El {
    let style = if monospace { mono(14.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    text_input(edit, style)
        .key(key)
        .label(title)
        .w_full()
        .min_h(38.0)
        .py(8.0)
        .px(12.0)
        .radius(10.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
}

/// A value to paste into Linear's form: it can be selected, and Copy puts it on the clipboard.
fn paste_row(p: &Palette, title: &str, value: &str) -> El {
    let copied = value.to_owned();
    // The field keeps the web app's 420px; Copy sits past it.
    let shown = field_box(p, 38.0).w(420.0).items_center().child(
        label(value, mono(14.0, 21.0, 400.0), p.ink.c())
            .selectable(true)
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .truncate(),
    );
    let copy = quiet_button(p, "Copy").key(format!("copy-{title}")).on_press(move |_: &mut State, tx: &mut Tx| {
        tx.copy(copied.clone());
    });
    field(p, title, row().w_full().gap(8.0).items_center().child(shown).child(copy))
}

/// "Last webhook event 3m ago." as both sections say it.
fn last_event(at: Option<f64>, now: f64) -> String {
    match at.map(|at| ago(at, now)) {
        None => "No webhook events yet.".into(),
        Some(text) if text == "now" => "Last webhook event just now.".into(),
        Some(text) => format!("Last webhook event {text} ago."),
    }
}

/// `.github-remove`: the question and its two answers, at the right of a button row.
fn confirm(p: &Palette, question: &str, yes: &str, on_yes: fn(&mut State), on_no: fn(&mut State)) -> El {
    let danger = elevate(row().h(32.0).px(14.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c()), p.control)
        .child(label(yes, sans(13.0, 16.0, 500.0), p.danger.c()))
        .key("confirm-remove")
        .on_press(on_yes);
    row()
        .gap(8.0)
        .items_center()
        .child(label(question, META, p.ink2.c()))
        .child(danger)
        .child(quiet_button(p, "Keep").key("cancel-remove").on_press(on_no))
}

/* ---------- GitHub ---------- */

fn github_form(s: &State, p: &Palette) -> El {
    let forms = &s.integrations;
    let name = input(p, "github-name", "GitHub App name", &forms.github_name, false, "")
        .on_edit(|s: &mut State| &mut s.integrations.github_name)
        .on_submit(|s: &mut State, _| start_github(s));
    let owner = segmented(
        p,
        &[(false, "My account"), (true, "An organization")],
        forms.github_org_owner,
        |s: &mut State, org| {
            s.integrations.github_org_owner = org;
            s.integrations.github_notice = None;
        },
    );
    let mut form = col().w_full().max_w(420.0).gap(14.0).child(field(p, "App name", name)).child(row().child(owner));
    if forms.github_org_owner {
        let org = input(p, "github-org", "Organization login", &forms.github_org, true, "acme")
            .on_edit(|s: &mut State| &mut s.integrations.github_org)
            .on_submit(|s: &mut State, _| start_github(s));
        form = form.child(field(p, "Organization", org));
    }
    form = form.child(button_row([
        action(p, "Create on GitHub", true, forms.github_busy.is_some(), start_github).key("github-create")
    ]));
    let about = label(
        "Create a GitHub App for this Farstep, then install it on the accounts whose repositories agents may use. \
         Agents then clone, push, open pull requests and work on issues and reviews.",
        META,
        p.ink3.c(),
    )
    .wrap()
    .mt(3.0);
    let mut block = col().w_full().gap(12.0).child(about).child(form);
    if let Some(url) = &forms.github_start {
        block = block.child(next_card(
            p,
            "GitHub asks you to confirm the App, then where to install it. Pick the repositories agents may use, \
             then come back here and press Check again.",
            [button_row([
                external(p, "Continue on GitHub", true, url.clone()).key("github-continue"),
                // The App exists once GitHub's page is done: read the status again.
                button(p, "Check again", false, 36.0).key("github-check").on_press(|s: &mut State| {
                    let route = s.route.clone();
                    crate::app::navigate(s, route);
                }),
                quiet_button(p, "Cancel")
                    .key("github-cancel")
                    .on_press(|s: &mut State| s.integrations.github_start = None),
            ])],
        ));
    }
    block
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
    row()
        .w_full()
        .min_h(52.0)
        .py(8.0)
        .pl(16.0)
        .pr(12.0)
        .gap(12.0)
        .items_center()
        .child(label(&item.account, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(parts.join(" · "), META, p.ink3.c()).truncate())
        .child(opens(quiet_button(p, "Manage"), item.manage_url.clone()).key(format!("manage-{}", item.id.0)))
}

fn github_connected(s: &State, p: &Palette, status: &GitHubStatus) -> Option<El> {
    let app = status.app.as_ref()?;
    let forms = &s.integrations;
    let install_url = format!("https://github.com/apps/{}/installations/new", app.slug);
    let refreshing = forms.github_busy == Some("refresh");
    let sub = format!("App on {}. {}", app.owner, last_event(status.last_event_at.map(|at| at.0), s.now));
    let head = row().w_full().gap(16.0).items_end().child(setting_head(p, &app.name, &sub)).child(
        row()
            .pt(4.0)
            .gap(8.0)
            .child(external(p, "App settings", false, app.html_url.clone()).key("github-settings"))
            .child(
                action(p, if refreshing { "Refreshing" } else { "Refresh" }, false, refreshing, refresh_github)
                    .key("github-refresh"),
            ),
    );
    let mut block = col().w_full().gap(12.0).child(head);
    if let Some(old) = status.app_api_url.as_ref().filter(|old| **old != status.api_url) {
        block = block.child(next_card(
            p,
            &format!(
                "Farstep has a new address. The App still sends webhooks to {old}. Press Refresh to move them to {}.",
                status.api_url
            ),
            [],
        ));
    }
    if status.installations.is_empty() {
        return Some(block.child(next_card(
            p,
            "Install the App on your account or an organization and pick the repositories agents may use.",
            [button_row([external(p, "Install on GitHub", true, install_url).key("github-install")])],
        )));
    }
    block = block.child(list_box(p, status.installations.iter().map(|item| install_row(p, item))));
    let remove = if forms.github_confirm_remove {
        confirm(p, "Remove the App from Farstep?", "Remove", forget_github, |s| {
            s.integrations.github_confirm_remove = false
        })
    } else {
        quiet_button(p, "Remove App")
            .key("github-remove")
            .on_press(|s: &mut State| s.integrations.github_confirm_remove = true)
    };
    // `.github-remove` has `margin-left: auto`: the question goes to the right edge.
    let gap = forms.github_confirm_remove.then(|| el().grow(1.0));
    let install = external(p, "Install on another account", false, install_url).key("github-install");
    Some(block.child(button_row([Some(install), gap, Some(remove)].into_iter().flatten())))
}

fn github_section(s: &State, p: &Palette) -> El {
    let mut section = col().w_full().gap(12.0).child(service_head(
        p,
        "GH",
        "GitHub",
        "Pull requests, issues, reviews and code, through a GitHub App.",
    ));
    if let Some(notice) = &s.integrations.github_notice {
        section = section.child(label(notice, sans(14.0, 21.0, 400.0), p.danger.c()).wrap());
    }
    section = section.children(match &s.data.github {
        None => Some(loading(p)),
        Some(Err(())) => Some(label("Could not load the GitHub integration.", sans(14.0, 21.0, 400.0), p.danger.c())),
        Some(Ok(status)) if status.app.is_none() => Some(github_form(s, p)),
        Some(Ok(status)) => github_connected(s, p, status),
    });
    section.child(lock_note(
        p,
        "Tokens never enter a workspace: the network proxy adds a token that lasts an hour to each GitHub request. \
         Agent controls decide whether agents may read or change GitHub.",
        Some("Agent controls"),
    ))
}

/// `.page-loading`.
fn loading(p: &Palette) -> El {
    row().w_full().py(64.0).center().child(label("Loading", sans(14.0, 21.0, 400.0), p.ink3.c()))
}

/* ---------- Linear ---------- */

/// One numbered step of the setup list (`ol.linear-steps`).
fn step(p: &Palette, number: usize, text: &str, link_text: Option<&str>) -> El {
    let spans = link_text
        .and_then(|part| text.find(part).map(|start| Span::new(start, start + part.len()).underline(p.ink3.c())))
        .into_iter()
        .collect();
    let body = rich(text, spans).font(META).color(p.ink3.c()).wrap().grow(1.0).flex_basis(0.0);
    let body = if link_text.is_some() { opens(body.key("linear-new-app"), NEW_LINEAR_APP.into()) } else { body };
    // `padding-left: 1.25em`, the number at the right of that gutter.
    let marker = row().w(15.625).pr(3.5).justify_end().child(label(format!("{number}."), META, p.ink3.c()));
    row().w_full().child(marker).child(body)
}

fn linear_form(s: &State, p: &Palette, status: &LinearStatus) -> El {
    let forms = &s.integrations;
    let steps = col()
        .w_full()
        .max_w(560.0)
        .gap(6.0)
        .child(step(
            p,
            1,
            "In Linear, open Settings > API > New OAuth application. Name it (people will mention it, for example \
             Farstep) and paste the callback URL below.",
            Some("Settings > API > New OAuth application"),
        ))
        .child(step(
            p,
            2,
            "Turn on Webhooks, paste the webhook URL, and tick Agent session events (and App events, so revoking \
             it reaches Farstep).",
            None,
        ))
        .child(step(
            p,
            3,
            "Create the app, then paste its client ID, client secret and webhook signing secret here.",
            None,
        ));
    let urls = col().w_full().gap(14.0).child(paste_row(p, "Callback URL", &status.callback_url)).child(paste_row(
        p,
        "Webhook URL",
        &status.webhook_url,
    ));
    let client_id = input(p, "linear-client-id", "Client ID", &forms.linear_client_id, true, "")
        .on_edit(|s: &mut State| &mut s.integrations.linear_client_id)
        .on_submit(|s: &mut State, _| save_linear(s));
    let client_secret = input(p, "linear-client-secret", "Client secret", &forms.linear_client_secret, true, "")
        .secure()
        .on_edit(|s: &mut State| &mut s.integrations.linear_client_secret)
        .on_submit(|s: &mut State, _| save_linear(s));
    let webhook_secret = input(
        p,
        "linear-webhook-secret",
        "Webhook signing secret",
        &forms.linear_webhook_secret,
        true,
        "lin_wh_… (optional)",
    )
    .secure()
    .on_edit(|s: &mut State| &mut s.integrations.linear_webhook_secret)
    .on_submit(|s: &mut State, _| save_linear(s));
    let mut buttons =
        vec![action(p, "Save app", true, forms.linear_busy == Some("save"), save_linear).key("linear-save")];
    if forms.linear_editing {
        buttons.push(quiet_button(p, "Cancel").key("linear-cancel").on_press(close_linear_form));
    }
    let form = col()
        .w_full()
        .max_w(420.0)
        .gap(14.0)
        .child(field(p, "Client ID", client_id))
        .child(field(p, "Client secret", client_secret))
        .child(field(p, "Webhook signing secret", webhook_secret))
        .child(button_row(buttons));
    col().w_full().gap(12.0).child(steps).child(urls).child(form)
}

/// The deployment moved to a new domain since the app was saved: Linear still names the old one.
fn linear_moved(s: &State, p: &Palette, status: &LinearStatus) -> Option<El> {
    let old = status.app_webhook_url.as_ref().filter(|old| **old != status.webhook_url)?;
    Some(next_card(
        p,
        &format!(
            "Farstep has a new address. Linear still sends webhooks to {old}. In Linear, open Settings > API, edit \
             this app, and paste these as its callback URL and webhook URL."
        ),
        [
            paste_row(p, "Callback URL", &status.callback_url),
            paste_row(p, "Webhook URL", &status.webhook_url),
            button_row([action(p, "I changed them", true, s.integrations.linear_busy == Some("moved"), moved_linear)
                .key("linear-moved")]),
        ],
    ))
}

fn change_app(p: &Palette) -> El {
    quiet_button(p, "Change app").key("linear-change").on_press(|s: &mut State| {
        s.integrations.linear_editing = true;
        s.integrations.linear_notice = None;
    })
}

fn linear_sign_in(s: &State, p: &Palette) -> El {
    let forms = &s.integrations;
    let go = match &forms.linear_start {
        Some(url) => external(p, "Continue in Linear", true, url.clone()).key("linear-continue"),
        None => action(p, "Connect Linear", true, forms.linear_busy == Some("connect"), connect_linear)
            .key("linear-connect"),
    };
    let mut buttons = vec![go];
    if forms.linear_start.is_some() {
        // The workspace is connected once Linear's page is done: read the status again.
        buttons.push(button(p, "Check again", false, 36.0).key("linear-check").on_press(|s: &mut State| {
            let route = s.route.clone();
            crate::app::navigate(s, route);
        }));
    }
    buttons.push(change_app(p));
    next_card(
        p,
        "Approve the app in Linear. It joins the workspace as its own user: agents act as it, and people can mention \
         it or delegate issues to it.",
        [button_row(buttons)],
    )
}

/// The menu of projects a Linear request can start its thread in.
fn pick_linear_project(s: &mut State, tx: &mut Tx) {
    let Some(Ok(status)) = &s.data.linear else { return };
    let selected = status.project_id.clone().unwrap_or_default();
    let mut items = vec![(String::new(), "The first project".to_owned())];
    items.extend(s.data.projects.iter().map(|project| (project.id.clone(), project.name.clone())));
    tx.popup_menu(PopupMenu::picker(items, &selected), "linear-project", |s: &mut State, picked, _| {
        if let Some(id) = picked {
            set_linear_project(s, (!id.is_empty()).then(|| id.to_owned()));
        }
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
    let sub = format!("Agents act as {}. {events}", workspace.app_user_name);
    let head = row().w_full().gap(16.0).items_end().child(setting_head(p, &workspace.name, &sub)).child(
        row()
            .pt(4.0)
            .child(external(p, "Open", false, format!("https://linear.app/{}", workspace.url_key)).key("linear-open")),
    );
    let mut block = col().w_full().gap(12.0).child(head);
    if status.webhooks {
        let chosen = status
            .project_id
            .as_ref()
            .and_then(|id| s.data.projects.iter().find(|project| &project.id == id))
            .map_or("The first project", |project| project.name.as_str());
        block = block.child(el().w_full().max_w(420.0).child(field(
            p,
            "Mentions and delegations start threads in",
            select_box(p, chosen).key("linear-project").on_press(pick_linear_project),
        )));
    }
    let remove = if forms.linear_confirm_remove {
        confirm(p, "Disconnect Linear?", "Disconnect", forget_linear, |s| s.integrations.linear_confirm_remove = false)
    } else {
        quiet_button(p, "Disconnect")
            .key("linear-remove")
            .on_press(|s: &mut State| s.integrations.linear_confirm_remove = true)
    };
    let gap = forms.linear_confirm_remove.then(|| el().grow(1.0));
    Some(block.child(button_row([Some(change_app(p)), gap, Some(remove)].into_iter().flatten())))
}

fn linear_section(s: &State, p: &Palette) -> El {
    let mut section = col().w_full().gap(12.0).child(service_head(
        p,
        "LN",
        "Linear",
        "Issues, projects and comments through Linear's MCP server. Mention the app or delegate an issue to it to \
         start a thread.",
    ));
    if let Some(notice) = &s.integrations.linear_notice {
        section = section.child(label(notice, sans(14.0, 21.0, 400.0), p.danger.c()).wrap());
    }
    section = match &s.data.linear {
        None => section.child(loading(p)),
        Some(Err(())) => {
            section.child(label("Could not load the Linear integration.", sans(14.0, 21.0, 400.0), p.danger.c()))
        }
        Some(Ok(status)) if status.client_id.is_none() || s.integrations.linear_editing => {
            section.child(linear_form(s, p, status))
        }
        Some(Ok(status)) => section.children(linear_moved(s, p, status)).children(if status.workspace.is_none() {
            Some(linear_sign_in(s, p))
        } else {
            linear_connected(s, p, status)
        }),
    };
    section.child(lock_note(
        p,
        "Tokens never enter a workspace: the MCP gateway and the network proxy add them. Agent controls decide \
         whether agents may read or change Linear.",
        None,
    ))
}

pub fn view(s: &State, p: &Palette) -> El {
    let head = page_head(p, "Integrations", "Services your agents work in.", None);
    col()
        .key("integrations-page")
        .w_full()
        .h_full()
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(settings_page([head, github_section(s, p), linear_section(s, p)]))
}
