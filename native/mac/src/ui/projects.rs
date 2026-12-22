//! The project list and the New project form (`ProjectsPage` in `Pages.ts`).

use rune::{El, col, el, row, text_input};

use super::general::field_box;
use super::parts::{button, elevate, label, link};
use crate::app::{Route, State};
use crate::generated::contract::{Project, ProjectKind};
use crate::generated::tokens::{self, Palette};
use crate::projects::{create, open};
use crate::theme::sans;

/// `.cards`: as many 240px columns as fit in the page's 760px.
const COLUMNS: usize = 3;

/// `.page`: the centred 824px column.
fn page(children: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(24.0).children(children);
    col().w_full().h_full().items_center().child(page)
}

fn title(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c())
}

pub fn list(s: &State, p: &Palette) -> El {
    let head = row()
        .w_full()
        .items_end()
        .gap(12.0)
        .child(title(p, "Projects").grow(1.0))
        .child(button(p, "New project", true, 36.0).key("new-project").on_press(open));
    let projects: Vec<&Project> =
        s.data.projects.iter().filter(|project| project.kind != Some(Some(ProjectKind::Conversation))).collect();
    let muted = |text: &str| label(text, sans(14.0, 21.0, 400.0), p.ink3.c());
    let body = match s.data.projects_read {
        _ if !projects.is_empty() => cards(p, &projects),
        None => muted("Loading"),
        Some(false) => muted("Projects could not be loaded."),
        Some(true) => empty(p),
    };
    page([head, body])
}

fn cards(p: &Palette, projects: &[&Project]) -> El {
    col().w_full().gap(12.0).children(projects.chunks(COLUMNS).map(|line| {
        let spacers = (line.len()..COLUMNS).map(|_| el().grow(1.0).flex_basis(0.0));
        row().w_full().gap(12.0).children(line.iter().map(|project| card(p, project))).children(spacers)
    }))
}

/// `.card`: the project's name over its repositories.
fn card(p: &Palette, project: &Project) -> El {
    let repos: Vec<&str> = project.repositories.iter().map(|repo| repo.slug.as_str()).collect();
    let repos = if repos.is_empty() { "No repository".to_owned() } else { repos.join(", ") };
    let body = col()
        .key(format!("project-card-{}", project.id))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .py(16.0)
        .px(18.0)
        .gap(4.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c());
    let body = elevate(body, p.card)
        .child(label(&project.name, sans(15.0, 22.5, 600.0), p.ink.c()).wrap())
        .child(label(repos, sans(13.0, 19.5, 400.0), p.ink3.c()).wrap());
    link(body, Route::Project(project.id.clone()))
}

/// `.empty`: what a project is, before there is one.
fn empty(p: &Palette) -> El {
    let what = "A project holds instructions, memory, context files, repositories and one environment. You talk to \
                the project in its chat; it starts threads that do the work.";
    col()
        .w_full()
        .items_center()
        .pt(36.0)
        .pb(52.0)
        .px(32.0)
        .gap(8.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label("Start your first project", sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0), p.ink.c()))
        .child(label(what, sans(14.0, 21.0, 400.0), p.ink2.c()).wrap().align(rune::Align::Center).max_w(480.0))
}

/// The New project form: a name, and Create.
pub fn new(s: &State, p: &Palette) -> El {
    let form = &s.new_project;
    let name = field_box(p, 38.0).items_center().child(
        text_input(&form.name, sans(14.0, 21.0, 400.0))
            .key("new-project-name")
            .label("Name")
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.new_project.name)
            .on_submit(|s: &mut State, _| create(s))
            .grow(1.0),
    );
    let field = col().w_full().gap(6.0).child(label("Name", sans(14.0, 21.0, 600.0), p.ink.c())).child(name);
    let save = button(p, "Create project", true, 36.0).key("create-project");
    let save = if form.creating { save.opacity(0.45) } else { save.on_press(create) };
    let error = form.error.as_ref().map(|error| label(error, sans(14.0, 21.0, 400.0), p.danger.c()).wrap());
    page([title(p, "New project"), field].into_iter().chain(error).chain([row().w_full().justify_end().child(save)]))
}
