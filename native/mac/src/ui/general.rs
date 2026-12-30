//! Settings, Project, General (`ProjectSettings.ts`): name, instructions, repositories, models and
//! effort, then what a person said in the chat that still holds.

use rune::{El, Tx, col, row, text_input};

use super::controls::{effort_id, effort_items, effort_of, switch};
use super::flat;
use super::look::look_button;
use super::parts::{
    TEXT_BOX, icon, label, list_box, model_field_options, quiet_button, save_actions, setting_head, window_head,
    window_page,
};
use super::repos::{add_button, repo_picker};
use crate::app::{State, effort_label, model_name, models_changed, save_project};
use crate::generated::contract::{CredentialStatus, Effort, ModelChoice};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{Layer, Switch, flip, has_github_comments, has_messages};
use crate::models::level_of;
use crate::select::Options;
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
            || models_changed(s, project)
            || project.thread_effort.flatten() != s.project_effort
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
    let name_box = field_box(p, 38.0).role(TEXT_BOX).items_center().grow(1.0).flex_basis(0.0).child(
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
            field_box(p, 124.0).role(TEXT_BOX).child(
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

    let mut parts = vec![name_field, instructions, repositories, models(s, p)];
    parts.extend(switches(s, p));
    parts.extend(super::merging::setting(s, p));
    parts.extend(super::in_force::parts(s, p));
    window_page(head, parts)
}

/// The switches that are saved at once, like the icon.
fn switches(s: &State, p: &Palette) -> Vec<El> {
    let Some(project) = &s.data.project else { return Vec::new() };
    let line = |key: &'static str, which: Switch, title: &'static str, sub: &'static str| {
        let press = switch(p, which.is_on(project)).key(key).label(title).on_press(move |s: &mut State| flip(s, which));
        flat::line(p, None, title, sub, [press])
    };
    let messages = has_messages(project).then(|| {
        line(
            "project-messages",
            Switch::Messages,
            "Let this project and other projects message each other",
            "You see the first message to a project before it goes. Off also clears what you always allow.",
        )
    });
    let github = has_github_comments(project).then(|| {
        line(
            "github-comments",
            Switch::GitHubComments,
            "Let everyone with write access start work from GitHub",
            "They mention the App in a comment on an issue or a pull request. Their threads use your models and this \
             project's tools. The account that made the App can always do it.",
        )
    });
    messages.into_iter().chain(github).collect()
}

/// The models of the project chat and of the threads, and the effort of the threads.
fn models(s: &State, p: &Palette) -> El {
    let about = "You can pick another model in any chat, and another effort in any thread.";
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Models", about))
        .child(model_line(s, p, "Project chat", "chat-model", s.chat_model.as_ref(), pick_chat_model, None))
        .child(model_line(s, p, "Threads", "project-model", s.project_model.as_ref(), pick_model, effort_field(s, p)))
}

/// A model for the chat or the threads, and at the right what goes with it (`modelRow`).
fn model_line(
    s: &State,
    p: &Palette,
    name: &str,
    key: &'static str,
    choice: Option<&ModelChoice>,
    pick: fn(&mut State, &mut Tx),
    level: Option<El>,
) -> El {
    let credentials = &s.data.credentials;
    let credential = choice.and_then(|choice| credentials.iter().find(|item| item.id == choice.credential_id));
    let shown = choice.filter(|_| credential.is_some()).map(|choice| model_name(&choice.model));
    let field = select_box(p, shown.as_deref().unwrap_or("Choose a model")).key(key);
    let field = if credentials.is_empty() { field.opacity(0.5) } else { field.on_press(pick) };
    let warning = if credentials.is_empty() {
        Some("Add a credential in Settings first.")
    } else if credential.is_some_and(|item| item.status == CredentialStatus::Failed) {
        Some("This credential needs a new sign-in.")
    } else {
        None
    };
    let line = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(label(name, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0))
        .child(row().w(262.0).child(field))
        .child(row().w(130.0).children(level));
    col().w_full().gap(6.0).child(line).children(warning.map(|text| flat::note(p, text)))
}

/// The effort that the threads run at, and all that their model has.
fn thread_effort(s: &State) -> Option<(Effort, Vec<Effort>)> {
    let usual = s.data.controls.as_ref().and_then(|view| view.general.effort);
    level_of(s, s.project_model.as_ref()?, s.project_effort.or(usual))
}

/// How hard the threads think; none when their model has no levels (`effortPick`).
fn effort_field(s: &State, p: &Palette) -> Option<El> {
    let (level, _) = thread_effort(s)?;
    Some(select_box(p, effort_label(level)).key("project-effort").on_press(pick_effort))
}

fn pick_effort(s: &mut State, tx: &mut Tx) {
    let Some((level, efforts)) = thread_effort(s) else { return };
    let menu = Options::new(effort_items(&efforts), effort_id(level));
    crate::select::open(s, tx, "project-effort", menu, |s: &mut State, picked| s.project_effort = effort_of(picked));
}

fn choice_of(picked: &str) -> Option<ModelChoice> {
    let (id, model) = picked.split_once('|')?;
    Some(ModelChoice { credential_id: id.to_owned(), model: model.to_owned() })
}

fn pick_model(s: &mut State, tx: &mut Tx) {
    let menu = model_field_options(s, s.project_model.as_ref());
    crate::select::open(s, tx, "project-model", menu, |s: &mut State, picked| {
        s.project_model = choice_of(picked).or(s.project_model.take());
    });
}

fn pick_chat_model(s: &mut State, tx: &mut Tx) {
    let menu = model_field_options(s, s.chat_model.as_ref());
    crate::select::open(s, tx, "chat-model", menu, |s: &mut State, picked| {
        s.chat_model = choice_of(picked).or(s.chat_model.take());
    });
}
