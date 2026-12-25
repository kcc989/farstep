//! Settings, Project, General (`ProjectSettings.ts`): name, instructions, repositories and model,
//! then what a person said in the chat that still holds.

use rune::{El, Tx, col, row, text_input};

use super::flat;
use super::look::look_button;
use super::parts::{
    icon, label, list_box, model_field_options, quiet_button, save_actions, setting_head, window_head, window_page,
};
use super::repos::{add_button, repo_picker};
use crate::app::{State, model_name, save_project};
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
            || project.model != s.project_model
    });
    let actions = save_actions(s, p, changed, save_project);
    let head = window_head(
        p,
        "General",
        "Say anything else in the project chat, such as “review each change for security” or “update the dependencies \
         every Monday”.",
        Some(actions),
    );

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

    let instructions =
        col().w_full().gap(12.0).child(setting_head(p, "Instructions", "Rules that every thread follows.")).child(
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
                .child(setting_head(p, "Repositories", "Each thread works on a copy of these."))
                .children(s.repo_picker.is_none().then(|| add_button(p))),
        )
        .children(s.repo_picker.as_ref().map(|picker| repo_picker(p, picker, repos, s.now)))
        .child(if repos.is_empty() {
            label("No repositories yet.", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
        } else {
            list_box(p, repo_rows)
        });

    let mut parts = vec![name_field, instructions, repositories, model_setting(s, p)];
    parts.extend(super::merging::setting(s, p));
    parts.extend(super::in_force::parts(s, p));
    window_page(head, parts)
}

/// One model for the project chat and for new threads (`modelSetting`).
fn model_setting(s: &State, p: &Palette) -> El {
    let credentials = &s.data.credentials;
    let choice = s.project_model.as_ref();
    let credential = choice.and_then(|choice| credentials.iter().find(|item| item.id == choice.credential_id));
    let name = choice.filter(|_| credential.is_some()).map(|choice| model_name(&choice.model));
    let pick = select_box(p, name.as_deref().unwrap_or("Choose a model")).key("project-model");
    let pick = if credentials.is_empty() { pick.opacity(0.5) } else { pick.on_press(pick_model) };
    let warning = if credentials.is_empty() {
        Some("Add a credential in Settings first.")
    } else if credential.is_some_and(|item| item.status == CredentialStatus::Failed) {
        Some("This credential needs a new sign-in.")
    } else {
        None
    };
    let about = "For the project chat and new threads. You can pick another one in any chat.";
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Model", about))
        .child(row().w(320.0).child(pick))
        .children(warning.map(|text| flat::note(p, text)))
}

fn pick_model(s: &mut State, tx: &mut Tx) {
    let menu = model_field_options(s, s.project_model.as_ref());
    crate::select::open(s, tx, "project-model", menu, |s: &mut State, picked| {
        let Some((id, model)) = picked.split_once('|') else { return };
        s.project_model = Some(ModelChoice { credential_id: id.to_owned(), model: model.to_owned() });
    });
}
