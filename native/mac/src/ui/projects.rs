//! The project list (`ProjectsPage` in `Pages.ts`), the New project dialog (`NewProject.ts`) and the
//! first screen of a project's chat (`projectStart` in `ThreadPage.ts`).

use super::parts::Words as _;
use rune::{El, Icon, ScrollSpec, Tx, col, el, row, text_input};

use super::context::format_bytes;
use super::general::field_box;
use super::look::project_icon;
use super::parts::{TEXT_BOX, button, elevate, icon, icon_button, label, link, project_model_picker, spinner};
use super::repos::{repo_picker, small_button};
use crate::app::{Route, State};
use crate::generated::contract::{Project, ProjectKind};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::Layer;
use crate::projects::{self, Code, Form, add_files, create, open};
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
        Some(false) => super::failed::load(p, "Your projects did not load"),
        Some(true) => empty(p),
    };
    page([head, body])
}

fn cards(p: &Palette, projects: &[&Project]) -> El {
    col().w_full().gap(12.0).children(projects.chunks(COLUMNS).map(|line| {
        // A card's padding adds to its share of the line, so an empty place has it too.
        let spacers = (line.len()..COLUMNS).map(|_| el().grow(1.0).flex_basis(0.0).px(18.0));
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
        .child(
            row()
                .gap(9.0)
                .items_center()
                .child(project_icon(p, project, 18.0))
                .child(label(&project.name, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()).wraps().min_w(0.0)),
        )
        .child(label(repos, sans(13.0, 19.5, 400.0), p.ink3.c()).wraps());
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
        .child(label(what, sans(14.0, 21.0, 400.0), p.ink2.c()).wraps().align(rune::Align::Center).max_w(480.0))
}

/// `.field-label`, with "(optional)" after it.
fn field_label(p: &Palette, text: &str, optional: bool) -> El {
    let rest = optional.then(|| label("(optional)", sans(14.0, 21.0, 400.0), p.ink3.c()));
    row().gap(4.0).child(label(text, sans(14.0, 21.0, 600.0), p.ink.c())).children(rest)
}

fn hint(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps()
}

/// `.np-item`: a repository or a file of the new project, with a button to take it out.
fn item(p: &Palette, glyph: &'static Icon, name: &str, meta: Option<El>, remove: impl Fn(&mut State) + 'static) -> El {
    row()
        .key(format!("np-{name}"))
        .w_full()
        .min_h(34.0)
        .gap(10.0)
        .items_center()
        .child(icon(glyph, 15.0, p.ink3.c()))
        .child(label(name, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .children(meta)
        .child(small_button(p, &icons::CLOSE, 13.0).help("Remove").key(format!("np-remove-{name}")).on_press(remove))
}

/// `.button-small` with a plus.
fn add_button(p: &Palette, text: &str) -> El {
    let base = row().h(32.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c());
    elevate(base, p.control).child(icon(&icons::PLUS_W2, 13.0, p.ink.c())).child(label(
        text,
        sans(13.0, 16.0, 500.0),
        p.ink.c(),
    ))
}

/// `.np-choice`: one place the project's code can live.
fn choice(p: &Palette, glyph: &'static Icon, title: &str, text: &str, on: bool) -> El {
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(hint(p, text));
    let body = row()
        .key(format!("np-choice-{title}"))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .py(12.0)
        .px(14.0)
        .gap(10.0)
        .items_start()
        .radius(tokens::RADIUS_CARD)
        .hover_fill(p.sunken.c())
        .child(icon(glyph, 17.0, p.ink2.c()).mt(2.0))
        .child(words);
    if on { body.fill(p.sunken.c()).border(1.5, p.ink.c()) } else { body.border(1.0, p.line.c()) }
}

/// The new code that Farstep stores, with its name to change.
fn code_row(p: &Palette, code: &Code) -> El {
    let name = row()
        .role(TEXT_BOX)
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(30.0)
        .px(8.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(
            text_input(&code.name, sans(14.0, 21.0, 400.0))
                .key("np-code-name")
                .label("Name of the code in Farstep")
                .placeholder("name-of-the-code", p.ink3.c())
                .color(p.ink.c())
                .on_edit(|s: &mut State| match &mut s.layer {
                    Some(Layer::NewProject(form)) if form.code.is_some() => {
                        form.code.as_mut().map_or(&mut s.unused_edit, |code| &mut code.name)
                    }
                    _ => &mut s.unused_edit,
                })
                .on_input_change(|s: &mut State, _: &mut Tx| {
                    if let Some(code) = projects::form(s).and_then(|form| form.code.as_mut()) {
                        code.typed = true;
                    }
                })
                .on_submit(|s: &mut State, _| create(s))
                .grow(1.0),
        );
    row()
        .key("np-code")
        .w_full()
        .min_h(34.0)
        .gap(10.0)
        .items_center()
        .child(icon(&icons::CLOUD, 15.0, p.ink3.c()))
        .child(name)
        .child(label("New, in Farstep", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .child(
            small_button(p, &icons::CLOSE, 13.0)
                .help("Do not store code in Farstep")
                .key("np-remove-code")
                .on_press(toggle_code),
        )
}

fn toggle_code(s: &mut State) {
    if let Some(form) = projects::form(s) {
        form.toggle_code();
    }
}

/// `.np-code`: new code in Farstep, repositories on GitHub, or both.
fn code(p: &Palette, form: &Form, now: f64) -> El {
    let picking = form.picker.is_some();
    let farstep = choice(
        p,
        &icons::CLOUD,
        "In Farstep",
        "Start new code, kept private in your Cloudflare account. No GitHub needed.",
        form.code.is_some(),
    );
    let github = choice(
        p,
        &icons::BOOK,
        "On GitHub",
        "Work on repositories you have there. To add one from GitLab, use the web app.",
        picking || !form.repos.is_empty(),
    );
    let github = github.on_press(
        move |s: &mut State, tx: &mut Tx| {
            if picking { crate::repos::close(s) } else { crate::repos::open(s, tx) }
        },
    );
    let repos = form.repos.iter().map(|repo| {
        let slug = repo.slug.clone();
        item(p, &icons::BOOK, &repo.slug, None, move |s| crate::repos::remove(s, &slug))
    });
    let rows = (form.code.is_some() || !form.repos.is_empty())
        .then(|| col().w_full().gap(2.0).children(form.code.as_ref().map(|code| code_row(p, code))).children(repos));
    col()
        .w_full()
        .gap(8.0)
        .child(field_label(p, "Where should the code live?", true))
        .child(hint(p, "For ideas, research and writing, choose none. You can add code later."))
        .child(row().w_full().gap(8.0).child(farstep.on_press(toggle_code)).child(github))
        .children(rows)
        .children(form.picker.as_ref().map(|picker| repo_picker(p, picker, &form.repos, now)))
}

/// `.np-context`: the files every thread can use. It lights up while files are dragged over the dialog.
fn context(p: &Palette, form: &Form) -> El {
    let body = col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .border(1.0, if form.over { p.ink2.c() } else { p.line.c() })
        .child(field_label(p, "Files", true));
    let body = if form.over { body.fill(p.sunken.c()) } else { body };
    let files = form.files.iter().map(|file| {
        let name = file.name.clone();
        let size = label(format_bytes(file.size as f64), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
        item(p, &icons::FILE, &file.name, Some(size), move |s| {
            if let Some(form) = projects::form(s) {
                form.files.retain(|file| file.name != name);
            }
        })
    });
    let shown = if form.files.is_empty() {
        hint(p, "Files every thread can use. Drop them here.")
    } else {
        col().w_full().gap(2.0).children(files)
    };
    body.child(shown).child(row().child(add_button(p, "Add files").key("np-files").on_press(projects::pick_files)))
}

/// The New project dialog. `height` is the window's.
pub fn dialog(s: &State, p: &Palette, form: &Form, height: f32) -> El {
    let name = field_box(p, 38.0).role(TEXT_BOX).items_center().child(
        text_input(&form.name, sans(14.0, 21.0, 400.0))
            .key("new-project-name")
            .label("Name")
            .placeholder("API performance", p.ink3.c())
            .color(p.ink.c())
            .on_edit(|s: &mut State| match &mut s.layer {
                Some(Layer::NewProject(form)) => &mut form.name,
                _ => &mut s.unused_edit,
            })
            .on_input_change(|s: &mut State, _: &mut Tx| {
                if let Some(form) = projects::form(s) {
                    form.follow();
                }
            })
            .on_submit(|s: &mut State, _| create(s))
            .grow(1.0),
    );
    let goal = field_box(p, 81.0).role(TEXT_BOX).child(
        text_input(&form.goal, sans(14.0, 21.7, 400.0))
            .key("new-project-goal")
            .label("What do you want to work on?")
            .placeholder("Fix the slow search page, or think through an idea", p.ink3.c())
            .color(p.ink.c())
            .on_edit(|s: &mut State| match &mut s.layer {
                Some(Layer::NewProject(form)) => &mut form.goal,
                _ => &mut s.unused_edit,
            })
            .grow(1.0),
    );
    let head = row()
        .w_full()
        .pt(18.0)
        .pr(16.0)
        .pb(4.0)
        .pl(24.0)
        .items_center()
        .justify_between()
        .child(label("New project", sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0).tracking(-0.42), p.ink.c()).mt(4.0))
        .child(icon_button(p, &icons::CLOSE).help("Close").key("new-project-close").on_press(close));
    let error = form.error.as_ref().map(|error| label(error, sans(14.0, 21.0, 400.0), p.danger.c()).wraps());
    // The head and the foot take 124px, and 24px stay free over and under the sheet.
    let body = col()
        .key("new-project-body")
        .w_full()
        .max_h((height - 172.0).max(120.0))
        .pt(14.0)
        .px(24.0)
        .pb(20.0)
        .gap(20.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().gap(6.0).child(field_label(p, "Name", false)).child(name))
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(field_label(p, "What do you want to work on?", true))
                .child(goal)
                .child(hint(p, "The first message in the project's chat.")),
        )
        .child(code(p, form, s.now))
        .child(context(p, form))
        .children(error);
    let submit = if form.creating {
        row()
            .h(36.0)
            .px(14.0)
            .gap(6.0)
            .center()
            .radius(tokens::RADIUS_BUTTON)
            .fill(p.ink.c())
            .opacity(0.45)
            .child(spinner(14.0, p, p.on_ink.c()))
            .child(label("Creating", sans(13.0, 16.0, 500.0), p.on_ink.c()))
    } else {
        button(p, "Create project", true, 36.0).key("create-project").on_press(create)
    };
    let foot = row()
        .w_full()
        .pt(12.0)
        .px(24.0)
        .pb(16.0)
        .gap(8.0)
        .items_center()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(project_model_picker(s, p, form))
        .child(el().grow(1.0))
        .child(button(p, "Cancel", false, 36.0).key("new-project-cancel").on_press(projects::discard))
        .child(submit);
    elevate(col().w(560.0).radius(tokens::RADIUS_WINDOW).fill(p.sheet.c()), p.e2)
        .child(head)
        .child(body)
        .child(foot)
        // Files dropped anywhere on the dialog go to its Files box.
        .on_drop_files(|s: &mut State, paths: &[std::path::PathBuf], _: &mut Tx| add_files(s, paths))
        .on_drop_hover(|s: &mut State, over, _| {
            if let Some(form) = projects::form(s) {
                form.over = over;
            }
        })
}

fn close(s: &mut State) {
    s.layer = None;
}

/// Drafts for a new project's first message, which the person reads and sends (`startersOf`).
fn starters(project: &Project) -> Vec<(&'static Icon, &'static str, String)> {
    let name = &project.name;
    let mut ways = Vec::new();
    if let Some(first) = project.repositories.first() {
        let text = format!(
            "Read through {}. Tell me how it is organized, what looks unfinished, and what you would do first.",
            first.slug
        );
        ways.push((&icons::SEARCH, "Look through the code", text));
    } else {
        let text = "I have an idea that I want to think through with you: ".to_owned();
        ways.push((&icons::CHAT, "Talk through an idea", text));
    }
    if let Some(repo) = project.repositories.iter().find(|repo| crate::repos::on_github(repo)) {
        let text =
            format!("Look at the open issues and pull requests of {}, and suggest which to pick up first.", repo.slug);
        ways.push((&icons::PULL_REQUEST, "Pick up open work", text));
    }
    let plan = format!("Help me plan {name}. Ask me what you need to know, then propose the first threads.");
    ways.push((&icons::OVERVIEW, "Make a plan", plan));
    ways
}

/// The first screen of a project's chat: a greeting, and a few ways to begin (`projectStart`).
pub fn start(s: &State, p: &Palette, project: &Project) -> El {
    let person = s.data.person.as_deref().and_then(super::home::first_name);
    let hi = person.map_or_else(|| "Hi".to_owned(), |name| format!("Hi {name}"));
    let text = format!("{hi}, {} is ready. Say what to work on, or begin with one of these.", project.name);
    let way = |glyph, text: &str| {
        let base = row().h(36.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c());
        elevate(base, p.control)
            .hover_fill(p.sunken.c())
            .child(icon(glyph, 15.0, p.ink.c()))
            .child(label(text, sans(13.0, 16.0, 500.0), p.ink.c()))
            .key(s.at(&format!("start-{text}")))
    };
    let ways = starters(project).into_iter().map(|(glyph, name, text)| {
        way(glyph, name).on_press(move |s: &mut State, tx: &mut Tx| {
            s.set_draft(text.clone());
            tx.focus(s.at("composer"), false);
        })
    });
    // Project settings has both.
    let settings = |glyph, text: &str| link(way(glyph, text), Route::ProjectSettings(project.id.clone()));
    let repository = project.repositories.is_empty().then(|| settings(&icons::PLUS, "Add a repository"));
    let instructions = project.instructions.trim().is_empty().then(|| settings(&icons::PEN, "Add instructions"));
    col()
        .w_full()
        .pt(8.0)
        .gap(14.0)
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink.c()).wraps())
        .child(row().w_full().flex_wrap().gap(8.0).children(ways).children(repository).children(instructions))
}
