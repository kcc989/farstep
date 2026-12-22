//! Settings, Project, General (`ProjectSettings.ts`): name, instructions, project
//! memory, repositories, and the default model and credential.

use rune::{El, PopupMenu, Tx, col, row, text_input};

use super::parts::{button, icon, label, list_box, page_head, quiet_button, setting_head, settings_page};
use super::repos::{add_button, branch_select, repo_picker};
use crate::app::{State, credential_name, fill_forms, model_name, picker_models, save_project};
use crate::generated::contract::{CredentialStatus, ModelChoice};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::repos::on_github;
use crate::theme::{mono, sans};

/// `input` and `textarea`: sunken, 10px radius, a hairline inside.
pub fn field_box(p: &Palette, height: f32) -> El {
    row().w_full().min_h(height).py(8.0).px(12.0).radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c())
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
            || project.model != s.project_model
    });
    let save = button(p, "Save", true, 36.0);
    let actions = row()
        .gap(8.0)
        .items_center()
        .child(button(p, "Discard", false, 36.0).on_press(fill_forms))
        .child(if changed { save.on_press(save_project) } else { save });
    let name = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or("this project");
    let head = page_head(
        p,
        "Project settings",
        &format!("Standing context every thread in {name} starts with."),
        Some(actions),
    );

    let name_field = col().w_full().gap(6.0).child(field_title(p, "Name")).child(
        field_box(p, 38.0).items_center().child(
            text_input(&s.project_name, sans(14.0, 21.0, 400.0))
                .key("project-name")
                .label("Name")
                .color(p.ink.c())
                .on_edit(|s: &mut State| &mut s.project_name)
                .on_submit(|s: &mut State, _| save_project(s))
                .grow(1.0),
        ),
    );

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

    let memory = super::memory::browser(
        s,
        p,
        Some((
            "Memory",
            "What threads of this project know. They look it up when a task needs it and save what they learn. \
             Facts about you go in general memory, under Settings, Memory.",
        )),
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
            .child(if on_github(repo) {
                branch_select(p, repo)
            } else {
                label(&repo.default_branch, mono(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
            })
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

    let model = s.project_model.as_ref();
    let chosen = model.and_then(|choice| s.data.credentials.iter().find(|item| item.id == choice.credential_id));
    let model_text = match model {
        Some(choice) if chosen.is_some() && !choice.model.is_empty() => model_name(&choice.model),
        _ => "Pick a credential first".into(),
    };
    let credential = chosen.map(credential_name).unwrap_or_else(|| "Choose a credential".into());
    let credential_hint = if s.data.credentials.is_empty() {
        "Add one under Credentials first."
    } else if chosen.is_some_and(|item| item.status == CredentialStatus::Failed) {
        "This credential needs a new sign-in."
    } else {
        "Used when a thread names no other."
    };
    let pair = |title: &str, control: El, hint: &str| {
        col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(6.0).child(field_title(p, title)).child(control).child(label(
            hint,
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        ))
    };
    let model_box = select_box(p, &model_text).key("default-model");
    let model_box = if chosen.is_some() { model_box.on_press(pick_model) } else { model_box };
    let defaults =
        row().w_full().gap(16.0).child(pair("Default model", model_box, "Threads can override this.")).child(pair(
            "Default credential",
            select_box(p, &credential).key("default-credential").on_press(pick_credential),
            credential_hint,
        ));

    settings_page([head, name_field, instructions, memory, repositories, defaults])
}

/// The default credential's menu; a new credential keeps the model when it offers it.
fn pick_credential(s: &mut State, tx: &mut Tx) {
    let selected = s.project_model.as_ref().map(|choice| choice.credential_id.clone()).unwrap_or_default();
    let items: Vec<(String, String)> =
        s.data.credentials.iter().map(|item| (item.id.clone(), credential_name(item))).collect();
    if items.is_empty() {
        return;
    }
    tx.popup_menu(PopupMenu::picker(items, &selected), "default-credential", |s: &mut State, picked, _| {
        let Some(id) = picked else { return };
        let Some(credential) = s.data.credentials.iter().find(|item| item.id == id) else { return };
        let models = picker_models(s.data.model_settings.as_ref(), credential.provider);
        let current = s.project_model.as_ref().map(|choice| choice.model.clone()).unwrap_or_default();
        let model = if models.contains(&current) { current } else { models.first().cloned().unwrap_or_default() };
        s.project_model = Some(ModelChoice { credential_id: id.to_owned(), model });
    });
}

/// The default model's menu: the models the chosen credential offers.
fn pick_model(s: &mut State, tx: &mut Tx) {
    let Some(choice) = s.project_model.clone() else { return };
    let Some(credential) = s.data.credentials.iter().find(|item| item.id == choice.credential_id) else { return };
    let mut models = picker_models(s.data.model_settings.as_ref(), credential.provider);
    if !choice.model.is_empty() && !models.contains(&choice.model) {
        models.insert(0, choice.model.clone());
    }
    let items: Vec<(String, String)> = models.iter().map(|m| (m.clone(), model_name(m))).collect();
    tx.popup_menu(PopupMenu::picker(items, &choice.model), "default-model", |s: &mut State, picked, _| {
        if let (Some(model), Some(choice)) = (picked, s.project_model.as_mut()) {
            choice.model = model.to_owned();
        }
    });
}
