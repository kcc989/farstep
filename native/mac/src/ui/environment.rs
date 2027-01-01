//! Settings, Project, Environment (`Environment.ts`): the secrets that Farstep adds to requests, and
//! the setup that an agent changed after a yes on a card.

use super::parts::Words as _;
use std::rc::Rc;

use rune::{El, Tx, col, el, row};

use super::controls::switch;
use super::flat::{self, bad, input, share};
use super::parts::{
    button, elevate, icon, icon_button, label, list_box, quiet_button, save_actions, segmented, setting_head,
    window_head, window_page,
};
use super::secrets::{Place, fields};
use crate::app::{FormSave, State};
use crate::environment::{Action, Binding, DEFAULT_SIZE, GITHUB, SetupPart, save, submit_binding};
use crate::generated::contract::{Environment, NetworkAccess, WorkspaceSize};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::secrets::{SecretForm, headers_of, hosts_of};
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
            .child(label(code, mono(tokens::TYPE_CODE, 20.0, 400.0), p.ink2.c()).wraps().selectable(true))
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
    let changed = s.binding.action.is_none() && s.data.loaded && form.changed(s.data.environment.as_ref());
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
    let listed =
        std::iter::once((GITHUB, vec!["github.com", "api.github.com"], github, false, vec![GITHUB.to_owned()])).chain(
            own.map(|secret| {
                let keys = headers_of(secret).into_iter().map(|one| one.key).collect();
                (secret.name.as_str(), hosts_of(secret), true, true, keys)
            }),
        );
    let mut rows = Vec::new();
    for (name, hosts, set, removable, keys) in listed {
        let pending = keys.iter().any(|key| form.values.contains_key(key));
        rows.push(secret_row(p, name, &hosts, set, pending, removable));
        let open = form.editor.as_ref().filter(|editor| editor.editing.as_deref() == Some(name));
        rows.extend(open.map(|editor| secret_editor(p, editor)));
    }
    let new = form.editor.as_ref().filter(|editor| editor.editing.is_none());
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
                    .child(setting_head(
                        p,
                        "Network secrets",
                        "Requests to the websites you add go through a proxy that adds the secret.",
                    ))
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
    if s.data.project.as_ref().is_some_and(crate::in_force::deploys) {
        items.push(production(s, p));
    }
    window_page(head, items)
}

fn variables(s: &State, p: &Palette) -> El {
    let text = flat::textarea(p, "env-vars", "Variables", &s.environment.variables, true, "LOG_LEVEL=debug")
        .min_h(96.0)
        .wraps()
        .on_edit(|s: &mut State| &mut s.environment.variables);
    let refused = s.form_refused.as_ref().filter(|_| s.form_save == FormSave::Failed);
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Variables",
            "One NAME=value on each line. Agents can read them, so put a key in Network secrets.",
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
    let chip = row()
        .h(30.0)
        .max_w_full()
        .pl(10.0)
        .pr(4.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.raised.c());
    elevate(chip, p.control)
        .child(label(host, mono(tokens::TYPE_CODE, 16.0, 400.0), p.ink.c()).truncate())
        .child(remove)
}

/// Opens the secret's form with the caret in its first field.
fn open_editor(s: &mut State, tx: &mut Tx, name: Option<&str>) {
    let first = match name {
        None => "secret-name",
        Some(GITHUB) => "secret-value-first",
        Some(_) => "secret-host",
    };
    tx.focus(first, false);
    s.environment.edit_secret(name);
}

/// `.secret-editor`.
fn secret_editor(p: &Palette, now: &SecretForm) -> El {
    let place = Place {
        key: "secret".into(),
        // It is on screen only while there is one.
        form: Rc::new(|s| s.environment.editor.get_or_insert_with(SecretForm::default)),
        submit: Rc::new(|s| s.environment.submit_secret()),
    };
    let new = now.editing.is_none();
    let head = now.editing.as_ref().map(|name| label(name, mono(tokens::TYPE_CODE, 18.75, 500.0), p.ink.c()));
    let body = if now.editing.as_deref() == Some(GITHUB) {
        super::secrets::value(p, &place, 0, &now.headers[0], "Token", false)
    } else {
        fields(p, &place, now, new)
    };
    let foot = row()
        .w_full()
        .gap(8.0)
        .justify_end()
        .items_center()
        .children(now.problem.clone().map(|why| row().grow(1.0).flex_basis(0.0).min_w(0.0).child(bad(p, why))))
        .child(quiet_button(p, "Cancel").key("secret-cancel").on_press(|s: &mut State| s.environment.editor = None))
        .child(
            button(p, if new { "Add" } else { "Done" }, true, 36.0)
                .key("secret-save")
                .on_press(|s: &mut State| s.environment.submit_secret()),
        );
    col()
        .key("secret-editor")
        .w_full()
        .padding(16.0)
        .gap(16.0)
        .fill(p.sunken.c())
        .children(head)
        .child(body)
        .child(foot)
}

/// `.secret-row`: name, websites, a masked value and the actions.
fn secret_row(p: &Palette, name: &str, hosts: &[&str], set: bool, pending: bool, removable: bool) -> El {
    let small = mono(tokens::TYPE_CODE, 18.75, 400.0);
    let value = if pending {
        label("new value", small, p.ink3.c())
    } else if set {
        label("••••••••", small.tracking(1.5), p.ink3.c())
    } else {
        label("Not set", small, p.signal.c())
    };
    let (edit, gone) = (name.to_owned(), name.to_owned());
    let edit = icon_button(p, if set { &icons::PEN } else { &icons::PLUS })
        .key(format!("secret-edit-{name}"))
        .label(format!("Edit {name}"))
        .help(if set { "Edit" } else { "Add" })
        .on_press(move |s: &mut State, tx: &mut Tx| open_editor(s, tx, Some(&edit)));
    let remove = removable.then(|| {
        icon_button(p, &icons::TRASH)
            .key(format!("secret-remove-{name}"))
            .label(format!("Remove {name}"))
            .help("Remove")
            .on_press(move |s: &mut State| s.environment.remove_secret(&gone))
    });
    let chips = hosts.iter().map(|host| {
        row()
            .max_w_full()
            .py(3.0)
            .px(9.0)
            .radius(tokens::RADIUS_PILL)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(label(*host, small, p.ink2.c()).truncate())
    });
    let what = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(8.0)
        .flex_wrap()
        .items_center()
        .child(label(name, mono(tokens::TYPE_CODE, 18.75, 500.0), p.ink.c()).wraps().max_w_full().mr(4.0))
        .children(chips);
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
        .child(what)
        .child(row().w(96.0).child(value))
        .child(row().w(74.0).gap(2.0).justify_end().items_center().child(edit).children(remove))
}

fn production(s: &State, p: &Palette) -> El {
    let form = &s.binding;
    let title = setting_head(
        p,
        "Production Worker secrets",
        "Farstep applies each secret on the next production upload of that Worker from the selected repository. Previews never get these values.",
    );
    let mut head = row().w_full().items_end().gap(16.0).justify_between().child(title);
    let section = col().w_full().gap(12.0);
    let Some(saved) = &s.data.deployment_secrets else {
        return section.child(head).children(
            s.data.loaded.then(|| bad(p, "Could not load production secrets. Reopen Environment to try again.")),
        );
    };
    if form.busy {
        return section.child(head).child(flat::note(p, "Updating production secrets…"));
    }
    if let Some(action) = &form.action {
        return section.child(head).child(binding_editor(p, form, action));
    }
    let first = s.data.project.as_ref().and_then(|project| project.repositories.first());
    if let Some(repo) = first {
        let slug = repo.slug.clone();
        head = head.child(button(p, "Add a production secret", false, 36.0).key("binding-new").on_press(
            move |s: &mut State, tx: &mut Tx| {
                s.binding = Binding { action: Some(Action::Add), repository: slug.clone(), ..Default::default() };
                tx.focus("binding-worker", false);
            },
        ));
    }
    let rows = saved.iter().enumerate().map(|(i, secret)| {
        let (edit, remove) = (secret.clone(), secret.clone());
        let what = col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .child(label(&secret.name, mono(tokens::TYPE_CODE, 19.0, 500.0), p.ink.c()).wraps())
            .child(flat::note(p, format!("{} · {}", secret.repository, secret.worker)));
        row()
            .w_full()
            .px(16.0)
            .py(10.0)
            .gap(12.0)
            .items_center()
            .child(what)
            .child(quiet_button(p, "Replace").key(format!("binding-replace-{i}")).on_press(
                move |s: &mut State, tx: &mut Tx| {
                    s.binding = Binding { action: Some(Action::Replace(edit.clone())), ..Default::default() };
                    tx.focus("binding-value", false);
                },
            ))
            .child(
                quiet_button(p, "Remove")
                    .key(format!("binding-remove-{i}"))
                    .label(format!("Remove {}", secret.name))
                    .on_press(move |s: &mut State| {
                        s.binding = Binding { action: Some(Action::Remove(remove.clone())), ..Default::default() };
                    }),
            )
    });
    section
        .child(head)
        .children(first.is_none().then(|| flat::note(p, "Add a repository to this project first.")))
        .children(form.notice.map(|notice| flat::note(p, notice)))
        .children((!saved.is_empty()).then(|| list_box(p, rows)))
}

fn binding_editor(p: &Palette, form: &Binding, action: &Action) -> El {
    let mut editor = col().w_full().padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).border(1.0, p.line.c());
    match action {
        Action::Add => {
            let repo = super::general::select_box(p, &form.repository)
                .key("binding-repo")
                .label("Repository")
                .on_press(|s: &mut State, tx: &mut Tx| {
                    let Some(project) = &s.data.project else { return };
                    let rows = project.repositories.iter().map(|repo| (&repo.slug, &repo.slug));
                    let options = crate::select::Options::new(rows, &s.binding.repository);
                    crate::select::open(s, tx, "binding-repo", options, |s, slug| {
                        s.binding.repository = slug.to_owned()
                    });
                });
            let worker = input(p, "binding-worker", "Worker", &form.worker, true, "notes-api")
                .on_edit(|s: &mut State| &mut s.binding.worker);
            let name = input(p, "binding-name", "Binding", &form.name, true, "MAIL_API_KEY")
                .on_edit(|s: &mut State| &mut s.binding.name);
            editor = editor.child(flat::field(p, "Repository", repo)).child(
                row()
                    .w_full()
                    .gap(12.0)
                    .child(share(flat::field(p, "Exact Worker name (lowercase)", worker)))
                    .child(share(flat::field(p, "Binding name (uppercase)", name))),
            );
        }
        Action::Replace(secret) | Action::Remove(secret) => {
            editor = editor.child(
                label(
                    format!("{} · {} · {}", secret.repository, secret.worker, secret.name),
                    mono(tokens::TYPE_CODE, 19.0, 500.0),
                    p.ink.c(),
                )
                .wraps(),
            );
        }
    }
    let submit = if matches!(action, Action::Remove(_)) {
        editor = editor.child(flat::note(
            p,
            "Remove from Farstep? To stop the Worker using this secret, also delete the binding in Cloudflare.",
        ));
        "Remove from Farstep"
    } else {
        let value = input(p, "binding-value", "Secret value", &form.value, true, "Paste the value")
            .secure()
            .on_edit(|s: &mut State| &mut s.binding.value)
            .on_submit(|s: &mut State, _| submit_binding(s));
        editor = editor.child(flat::field(p, "Secret value", value));
        if matches!(action, Action::Add) { "Save binding" } else { "Replace" }
    };
    editor.children(form.problem.map(|why| bad(p, why))).child(
        row()
            .w_full()
            .justify_end()
            .gap(8.0)
            .items_center()
            .child(
                quiet_button(p, "Cancel")
                    .key("binding-cancel")
                    .on_press(|s: &mut State| s.binding = Binding::default()),
            )
            .child(button(p, submit, true, 36.0).key("binding-save").on_press(submit_binding)),
    )
}
