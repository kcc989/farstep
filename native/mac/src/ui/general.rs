//! Settings, Project, General (`ProjectSettings.ts`): name, instructions, repositories,
//! and the orchestrator's and the threads' model and effort.

use rune::{El, PopupMenu, Tx, col, row, text_input};

use super::controls::{EFFORTS, effort_id};
use super::look::look_button;
use super::parts::{
    button, icon, label, list_box, quiet_button, setting_head, settings_model_menu, window_head, window_page,
};
use super::repos::{add_button, repo_picker};
use crate::app::{Role, RoleModel, State, effort_label, efforts_of, fill_forms, model_name, save_project, saved_role};
use crate::generated::contract::{CredentialStatus, ModelChoice};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::Layer;
use crate::theme::{mono, sans};

/// `input` and `textarea`: sunken, 10px radius, a hairline inside.
pub fn field_box(p: &Palette, height: f32) -> El {
    row()
        .w_full()
        .min_h(height)
        .py(8.0)
        .px(12.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
}

/// `select`: the field box with the up-down chevron at the right.
pub fn select_box(p: &Palette, text: &str) -> El {
    field_box(p, 38.0)
        .items_center()
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).truncate())
        .child(icon(&icons::UPDOWN, 14.0, p.ink3.c()))
}

fn field_title(p: &Palette, text: &str) -> El {
    label(text, sans(14.0, 21.0, 600.0), p.ink.c())
}

pub fn view(s: &State, p: &Palette) -> El {
    let changed = s.data.project.as_ref().is_some_and(|project| {
        project.name != s.project_name.text
            || project.instructions != s.project_instructions.text
            || project.repositories != s.project_repos
            || saved_role(project, Role::Orchestrator) != s.project_orchestrator
            || saved_role(project, Role::Thread) != s.project_thread
    });
    let save = button(p, "Save", true, 36.0);
    let actions = row()
        .gap(8.0)
        .items_center()
        .child(button(p, "Discard", false, 36.0).on_press(fill_forms))
        .child(if changed { save.on_press(save_project) } else { save });
    let name = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or("this project");
    let head =
        window_head(p, "General", &format!("Standing context every thread in {name} starts with."), Some(actions));

    let look = s.data.project.as_ref().map(|project| {
        let id = project.id.clone();
        look_button(p, project).on_press(move |s: &mut State| s.layer = Some(Layer::Look(id.clone())))
    });
    let name_box = field_box(p, 38.0).items_center().grow(1.0).flex_basis(0.0).child(
        text_input(&s.project_name, sans(14.0, 21.0, 400.0))
            .key("project-name")
            .label("Name")
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.project_name)
            .on_submit(|s: &mut State, _| save_project(s))
            .grow(1.0),
    );
    let name_field = col()
        .w_full()
        .gap(6.0)
        .child(field_title(p, "Name"))
        .child(row().w_full().gap(8.0).items_center().children(look).child(name_box));

    let instructions = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Instructions", "Rules every thread follows. Thread messages win where the two differ."))
        .child(
            field_box(p, 124.0).child(
                text_input(&s.project_instructions, sans(14.0, 21.7, 400.0))
                    .key("project-instructions")
                    .label("Instructions")
                    .color(p.ink.c())
                    .on_edit(|s: &mut State| &mut s.project_instructions)
                    .grow(1.0),
            ),
        );

    let repos = s.project_repos.as_slice();
    let repo_rows = repos.iter().map(|repo| {
        row()
            .key(repo.slug.clone())
            .w_full()
            .min_h(52.0)
            .pt(8.0)
            .pr(12.0)
            .pb(8.0)
            .pl(16.0)
            .gap(12.0)
            .items_center()
            .child(icon(&icons::BOOK, 16.0, p.ink3.c()))
            .child(label(&repo.slug, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).shrink().truncate())
            .child(label(&repo.default_branch, mono(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
            .child({
                let slug = repo.slug.clone();
                quiet_button(p, "Remove")
                    .key(format!("remove-{slug}"))
                    .on_press(move |s: &mut State| crate::repos::remove(s, &slug))
            })
    });
    let repositories = col()
        .w_full()
        .gap(12.0)
        .child(
            row()
                .w_full()
                .items_end()
                .justify_between()
                .gap(16.0)
                .child(setting_head(p, "Repositories", "Each worker thread clones these into its own workspace."))
                .children(s.repo_picker.is_none().then(|| add_button(p))),
        )
        .children(s.repo_picker.as_ref().map(|picker| repo_picker(p, picker, repos, s.now)))
        .child(if repos.is_empty() {
            label("No repositories yet.", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
        } else {
            list_box(p, repo_rows)
        });

    let mut parts = vec![head, name_field, instructions, repositories];
    parts.extend(super::principles::setting(s, p));
    parts.extend(super::merging::settings(s, p));
    parts.extend([role_setting(s, p, Role::Orchestrator), role_setting(s, p, Role::Thread)]);
    window_page(parts)
}

fn role_of(s: &State, role: Role) -> &RoleModel {
    match role {
        Role::Orchestrator => &s.project_orchestrator,
        Role::Thread => &s.project_thread,
    }
}

fn role_mut(s: &mut State, role: Role) -> &mut RoleModel {
    match role {
        Role::Orchestrator => &mut s.project_orchestrator,
        Role::Thread => &mut s.project_thread,
    }
}

/// The keys of a role's two menus.
fn role_keys(role: Role) -> (&'static str, &'static str) {
    match role {
        Role::Orchestrator => ("orchestrator-model", "orchestrator-effort"),
        Role::Thread => ("thread-model", "thread-effort"),
    }
}

/// One role's model and its effort, side by side (`roleSetting`).
fn role_setting(s: &State, p: &Palette, role: Role) -> El {
    let (title, sub) = match role {
        Role::Orchestrator => ("Orchestrator model", "Answers you in the project chat and starts threads."),
        Role::Thread => ("Thread model", "Does the work. You can pick another model in any thread."),
    };
    let (model_key, effort_key) = role_keys(role);
    let RoleModel { model, effort } = role_of(s, role);
    let credential =
        model.as_ref().and_then(|choice| s.data.credentials.iter().find(|item| item.id == choice.credential_id));
    let efforts = efforts_of(s, model.as_ref());

    let model_text = match model {
        Some(choice) if credential.is_some() => model_name(&choice.model),
        _ => "Choose a model".into(),
    };
    let effort_text = match effort {
        _ if credential.is_none() => "Choose a model first".to_owned(),
        _ if efforts.is_empty() => "Not available for this model".to_owned(),
        Some(effort) => effort_label(*effort).to_owned(),
        None => default_effort(s),
    };
    let hint = |text: &str| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
    let field = |title: &str, control: El| {
        col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(6.0).child(hint(title)).child(control)
    };

    let model_box = select_box(p, &model_text).key(model_key);
    let model_box = if s.data.credentials.is_empty() {
        model_box.opacity(0.5)
    } else {
        model_box.on_press(move |s: &mut State, tx: &mut Tx| pick_model(s, tx, role))
    };
    let effort_box = select_box(p, &effort_text).key(effort_key);
    let effort_box = if efforts.is_empty() {
        effort_box.opacity(0.5)
    } else {
        effort_box.on_press(move |s: &mut State, tx: &mut Tx| pick_effort(s, tx, role))
    };
    let warning = if s.data.credentials.is_empty() {
        Some("Add a credential in Settings first.")
    } else if credential.is_some_and(|item| item.status == CredentialStatus::Failed) {
        Some("This credential needs a new sign-in.")
    } else {
        None
    };

    col().w_full().gap(12.0).child(setting_head(p, title, sub)).child(
        row()
            .w_full()
            .gap(16.0)
            .child(field("Model", model_box).children(warning.map(hint)))
            .child(field("Effort", effort_box)),
    )
}

/// What no effort of its own means: the level from Settings, or the model's.
fn default_effort(s: &State) -> String {
    match s.data.controls.as_ref().and_then(|view| view.general.effort) {
        Some(effort) => format!("Default ({})", effort_label(effort)),
        None => "Model default".to_owned(),
    }
}

fn pick_model(s: &mut State, tx: &mut Tx, role: Role) {
    let menu = settings_model_menu(s, role_of(s, role).model.as_ref());
    tx.popup_menu(menu, role_keys(role).0, move |s: &mut State, picked, _| {
        let Some((id, model)) = picked.and_then(|value| value.split_once('|')) else { return };
        let choice = ModelChoice { credential_id: id.to_owned(), model: model.to_owned() };
        // The effort stays when the new model has it too.
        let efforts = efforts_of(s, Some(&choice));
        let runs = role_mut(s, role);
        runs.effort = runs.effort.filter(|effort| efforts.contains(effort));
        runs.model = Some(choice);
    });
}

fn pick_effort(s: &mut State, tx: &mut Tx, role: Role) {
    let RoleModel { model, effort } = role_of(s, role);
    let efforts = efforts_of(s, model.as_ref());
    let mut items = vec![("default".to_owned(), default_effort(s))];
    // A saved level that this model lacks still shows, so the menu tells what is saved.
    items.extend(
        EFFORTS
            .iter()
            .filter(|level| efforts.contains(level) || Some(**level) == *effort)
            .map(|level| (effort_id(*level).to_owned(), effort_label(*level).to_owned())),
    );
    let selected = effort.map_or("default", effort_id);
    tx.popup_menu(PopupMenu::picker(items, selected), role_keys(role).1, move |s: &mut State, picked, _| {
        let Some(picked) = picked else { return };
        role_mut(s, role).effort = EFFORTS.into_iter().find(|level| effort_id(*level) == picked);
    });
}
