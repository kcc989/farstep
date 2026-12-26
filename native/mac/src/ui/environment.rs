//! Settings, Project, Environment (`Environment.ts`): the secrets that Farstep adds to requests, and
//! the setup that an agent changed after a yes on a card.

use rune::{El, Tx, col, el, row};

use super::controls::switch;
use super::flat::{self, bad, field, input, share};
use super::parts::{
    button, elevate, icon, label, list_box, quiet_button, save_actions, segmented, setting_head, window_head,
    window_page,
};
use crate::app::{FormSave, State};
use crate::environment::{DEFAULT_SIZE, GITHUB, SecretEditor, SetupPart, save};
use crate::generated::contract::{Environment, NetworkAccess, WorkspaceSize};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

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

/// A part that differs from a new project: its name, what holds, and its code when it has some.
type Changed<'a> = (SetupPart, &'static str, String, Option<&'a str>);

/// `changedParts`.
fn changed_parts(env: &Environment) -> Vec<Changed<'_>> {
    let size = env.size.filter(|size| *size != DEFAULT_SIZE);
    let script = env.setup_script.trim();
    [
        size.map(|size| (SetupPart::Size, "Workspace size", size_text(size).to_owned(), None)),
        (!script.is_empty()).then(|| {
            let about = "Runs in each new workspace, before the agent works.".to_owned();
            (SetupPart::Script, "Setup script", about, Some(script))
        }),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// There is nothing to set here: a part shows while it differs, with a way back.
fn changed_part(p: &Palette, (part, title, text, code): Changed<'_>) -> El {
    let act = if part == SetupPart::Script { "Remove" } else { "Use the default" };
    let back = button(p, act, false, 36.0)
        .key(format!("setup-{title}"))
        .label(format!("{title}: use the default"))
        .on_press(move |s: &mut State| s.environment.back.push(part));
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
    let form = &s.environment;
    let changed = s.data.loaded && form.changed(s.data.environment.as_ref());
    let actions = save_actions(s, p, changed, save);
    let head = window_head(
        p,
        "Environment",
        "Agents work in a container of their own, and set it up themselves. You can also ask for a change in \
         the project chat.",
        Some(actions),
    );
    let secrets = &form.secrets;
    let github = secrets.iter().any(|secret| secret.name.starts_with(GITHUB));
    let own = secrets.iter().filter(|secret| !secret.name.starts_with(GITHUB));
    let listed = std::iter::once((GITHUB, "github.com, api.github.com", github, false))
        .chain(own.map(|secret| (secret.name.as_str(), secret.host.as_str(), true, true)));
    let mut rows = Vec::new();
    for (name, host, set, removable) in listed {
        rows.push(secret_row(p, name, host, set, form.values.contains_key(name), removable));
        let open = form.editor.as_ref().filter(|editor| editor.replaces.as_deref() == Some(name));
        rows.extend(open.map(|editor| secret_editor(p, editor)));
    }
    let new = form.editor.as_ref().filter(|editor| editor.replaces.is_none());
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
                    .child(
                        button(p, "Add secret", false, 36.0)
                            .key("secret-new")
                            .on_press(|s: &mut State, tx: &mut Tx| open_editor(s, tx, None)),
                    ),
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
            .children(new.map(|editor| {
                let line = p.line.c();
                secret_editor(p, editor).radius(tokens::RADIUS_CARD).border(1.0, line)
            }))
            .child(list_box(p, rows).key("secrets"))
            .children(
                (!github)
                    .then(|| flat::note(p, "Add a GitHub token so threads can clone, push and open pull requests.")),
            ),
        variables(s, p),
        network(s, p),
    ];
    let changed = s.data.environment.as_ref().map(changed_parts).unwrap_or_default();
    items.extend(changed.into_iter().filter(|(part, ..)| !form.back.contains(part)).map(|one| changed_part(p, one)));
    window_page(head, items)
}

fn variables(s: &State, p: &Palette) -> El {
    let text = input(p, "env-vars", "Variables", &s.environment.variables, true, "LOG_LEVEL=debug")
        .min_h(96.0)
        .wrap_anywhere()
        .on_edit(|s: &mut State| &mut s.environment.variables);
    let refused = s.form_refused.as_ref().filter(|_| s.form_save == FormSave::Failed);
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Variables",
            "One NAME=value on each line. Agents can read them, so put a key in Secrets.",
        ))
        .child(text)
        .children(refused.map(|why| bad(p, why).key("env-refused")))
}

/// `networkEditor`.
fn network(s: &State, p: &Palette) -> El {
    let form = &s.environment;
    let about = match form.network {
        NetworkAccess::None => "Agents reach only the project's code, their model and the hosts of secrets.",
        NetworkAccess::Limited => {
            "Agents reach the project's code, their model, the hosts of secrets and the hosts that you add."
        }
        NetworkAccess::Full => "Agents reach every address. Secrets still go only to their own hosts.",
    };
    let choices = [(NetworkAccess::None, "None"), (NetworkAccess::Limited, "Limited"), (NetworkAccess::Full, "Full")];
    let part = col().w_full().gap(12.0).child(setting_head(p, "Network access", about)).child(row().child(segmented(
        p,
        &choices,
        form.network,
        |s, choice| s.environment.network = choice,
    )));
    if form.network != NetworkAccess::Limited {
        return part;
    }
    let chips = (!form.hosts.is_empty()).then(|| {
        row().key("hosts").w_full().gap(8.0).flex_wrap().children(form.hosts.iter().map(|host| host_chip(p, host)))
    });
    let host = input(p, "host-draft", "Add a host", &form.host, true, "api.example.com")
        .on_edit(|s: &mut State| &mut s.environment.host)
        .on_submit(|s: &mut State, _| {
            s.environment.add_host();
        });
    let add = button(p, "Add host", false, 38.0).key("host-add").on_press(|s: &mut State| {
        s.environment.add_host();
    });
    part.children(chips)
        .child(row().w_full().gap(8.0).items_center().child(share(host)).child(add))
        .children(form.host_problem().map(|why| bad(p, why).key("host-refused")))
        .child(switch_row(
            p,
            "Package managers",
            "Download from npm, PyPI, Docker Hub and others.",
            form.package_managers,
            |s| s.environment.package_managers = !s.environment.package_managers,
        ))
        .child(switch_row(
            p,
            "Web pages of other hosts",
            "Only to read a page that you, a search or another page named.",
            form.web_pages,
            |s| s.environment.web_pages = !s.environment.web_pages,
        ))
}

fn switch_row(p: &Palette, title: &'static str, about: &str, on: bool, act: fn(&mut State)) -> El {
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()))
        .child(flat::note(p, about));
    let control = switch(p, on).key(format!("switch-{title}")).label(title).on_press(act);
    row().w_full().gap(16.0).items_center().child(words).child(control)
}

/// `.chip` with `.chip-remove`.
fn host_chip(p: &Palette, host: &str) -> El {
    let gone = host.to_owned();
    let remove = el()
        .size(22.0, 22.0)
        .center()
        .radius(tokens::RADIUS_PILL)
        .hover_fill(p.sunken.c())
        .key(format!("host-remove-{host}"))
        .label(format!("Remove {host}"))
        .child(icon(&icons::CLOSE_W2, 12.0, p.ink3.c()))
        .on_press(move |s: &mut State| s.environment.hosts.retain(|item| *item != gone));
    let chip = row().h(30.0).pl(10.0).pr(4.0).gap(6.0).items_center().radius(tokens::RADIUS_PILL).fill(p.raised.c());
    elevate(chip, p.control).child(label(host, mono(tokens::TYPE_CODE, 16.0, 400.0), p.ink.c())).child(remove)
}

/// Opens the secret's form with the caret in its first field.
fn open_editor(s: &mut State, tx: &mut Tx, replaces: Option<String>) {
    tx.focus(if replaces.is_some() { "secret-value" } else { "secret-name" }, false);
    s.environment.edit_secret(replaces);
}

/// The secret's form, which is on screen only while there is one.
fn editor(s: &mut State) -> &mut SecretEditor {
    if s.environment.editor.is_none() {
        s.environment.edit_secret(None);
    }
    s.environment.editor.as_mut().expect("it was just made")
}

/// `.secret-editor`.
fn secret_editor(p: &Palette, now: &SecretEditor) -> El {
    let submit = |s: &mut State, _: &mut Tx| s.environment.submit_secret();
    let pair = |left: El, right: El| row().w_full().gap(12.0).child(share(left)).child(share(right));
    let head = match &now.replaces {
        Some(name) => vec![label(name, mono(tokens::TYPE_CODE, 18.75, 500.0), p.ink.c())],
        None => {
            let name = input(p, "secret-name", "Name", &now.name, true, "NPM_TOKEN")
                .on_edit(|s: &mut State| &mut editor(s).name)
                .on_submit(submit);
            let host = input(p, "secret-host", "Host", &now.host, true, "registry.npmjs.org")
                .on_edit(|s: &mut State| &mut editor(s).host)
                .on_submit(submit);
            let header = input(p, "secret-header", "Header", &now.header, true, "authorization")
                .on_edit(|s: &mut State| &mut editor(s).header)
                .on_submit(submit);
            let template = input(p, "secret-template", "Value template", &now.template, true, "Bearer {secret}")
                .on_edit(|s: &mut State| &mut editor(s).template)
                .on_submit(submit);
            vec![
                pair(field(p, "Name", name), field(p, "Host", host)),
                pair(field(p, "Header", header), field(p, "Value template", template)),
            ]
        }
    };
    let (title, done) = if now.replaces.is_some() { ("New value", "Replace") } else { ("Value", "Add secret") };
    let value = input(p, "secret-value", title, &now.value, true, "Paste the secret")
        .secure()
        .on_edit(|s: &mut State| &mut editor(s).value)
        .on_submit(submit);
    let foot = row()
        .w_full()
        .gap(8.0)
        .justify_end()
        .items_center()
        .children(now.problem.map(|why| row().grow(1.0).flex_basis(0.0).min_w(0.0).child(bad(p, why))))
        .child(quiet_button(p, "Cancel").key("secret-cancel").on_press(|s: &mut State| s.environment.editor = None))
        .child(button(p, done, true, 36.0).key("secret-save").on_press(|s: &mut State| s.environment.submit_secret()));
    col()
        .key("secret-editor")
        .w_full()
        .padding(16.0)
        .gap(12.0)
        .fill(p.sunken.c())
        .children(head)
        .child(field(p, title, value))
        .child(foot)
}

/// `.secret-row`: name, hosts, a masked value and the actions.
fn secret_row(p: &Palette, name: &str, host: &str, set: bool, pending: bool, removable: bool) -> El {
    let small = mono(tokens::TYPE_CODE, 18.75, 400.0);
    let value = if pending {
        label("new value", small, p.ink3.c())
    } else if set {
        label("••••••••", small.tracking(1.5), p.ink3.c())
    } else {
        label("Not set", small, p.signal.c())
    };
    let mut actions = row().gap(0.0).items_center().child({
        let name = name.to_owned();
        quiet_button(p, if set { "Replace" } else { "Add" })
            .key(format!("secret-replace-{name}"))
            .on_press(move |s: &mut State, tx: &mut Tx| open_editor(s, tx, Some(name.clone())))
    });
    if removable {
        let name = name.to_owned();
        let remove = quiet_button(p, "Remove")
            .key(format!("secret-remove-{name}"))
            .on_press(move |s: &mut State| s.environment.remove_secret(&name));
        actions = actions.child(remove);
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
