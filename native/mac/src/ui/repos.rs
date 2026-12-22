//! The list to choose a GitHub repository from, and the menu of its branches (`Repositories.ts`).

use rune::{El, Key, PopupMenu, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{button, icon, label, link, spinner, underlined};
use crate::app::{Route, State, ago};
use crate::generated::contract::{GitHubRepositories, GitHubRepository, GitHubStatus, Repository};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::repos::{self, Lookup, Picker, Start, find, is_taken, pick, pick_marked, set_branch};
use crate::theme::sans;

const NOTE: rune::tok::TextStyle = sans(13.0, 19.5, 400.0);

/// `.icon-button.ctx-small`: a 28px square around a small icon.
pub fn small_button(p: &Palette, glyph: &'static rune::Icon, size: f32) -> El {
    el().size(28.0, 28.0).center().radius(tokens::RADIUS_CONTROL).hover_fill(p.sunken.c()).child(icon(
        glyph,
        size,
        p.ink3.c(),
    ))
}

/// Opens `url` in the browser when the element is pressed.
fn opens(element: El, url: String) -> El {
    element.on_press(move |_: &mut State, tx: &mut Tx| {
        let _ = tx.open_url_redacted(&url);
    })
}

/// `.repo-link` to a page on GitHub: underlined, with the external mark.
fn outside(p: &Palette, text: &str, url: String) -> El {
    let line = row().gap(4.0).items_center().child(underlined(text, NOTE, p.ink2.c())).child(icon(
        &icons::EXTERNAL,
        12.0,
        p.ink2.c(),
    ));
    opens(line.key(format!("open-{url}")), url)
}

/// `.button-primary` to a page on GitHub.
fn outside_button(p: &Palette, text: &str, url: String) -> El {
    let body = row().h(36.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.ink.c());
    let body = body.child(label(text, sans(13.0, 16.0, 500.0), p.on_ink.c())).child(icon(
        &icons::EXTERNAL,
        14.0,
        p.on_ink.c(),
    ));
    opens(body.key("repo-connect"), url)
}

/// `.repo-note`.
fn note(text: impl Into<String>, color: rune::Color) -> El {
    el().w_full().py(10.0).px(14.0).child(label(text, NOTE, color).wrap())
}

/// What stands in place of the list until the App is made and installed (`connect`).
fn connect(p: &Palette, status: &GitHubStatus, start: &Start) -> El {
    let (text, action) = match (&status.app, start) {
        (_, Start::NotAdmin) => ("GitHub is not connected yet. An admin connects it in Settings > Integrations.", None),
        (Some(app), _) => (
            "One step is left: install the App and choose the repositories agents may use. They show up here.",
            Some(outside_button(
                p,
                "Choose repositories on GitHub",
                format!("https://github.com/apps/{}/installations/new", app.slug),
            )),
        ),
        (None, Start::Failed) => {
            ("The connection to GitHub could not be started. Try it in Settings > Integrations.", None)
        }
        (None, _) => {
            let connect = match start {
                Start::Ready(url) => outside_button(p, "Connect GitHub", url.clone()),
                _ => row()
                    .h(36.0)
                    .px(14.0)
                    .gap(6.0)
                    .center()
                    .radius(tokens::RADIUS_BUTTON)
                    .fill(p.ink.c())
                    .opacity(0.45)
                    .child(spinner(14.0, p, p.on_ink.c()))
                    .child(label("Connect GitHub", sans(13.0, 16.0, 500.0), p.on_ink.c())),
            };
            (
                "Connect GitHub to choose from your repositories. GitHub asks you to confirm an App, then which \
                 repositories it may use. They show up here.",
                Some(connect),
            )
        }
    };
    let settings = (status.app.is_none() && *start != Start::NotAdmin).then(|| {
        let text = if *start == Start::Failed { "Open Integrations" } else { "Use an organization" };
        link(underlined(text, NOTE, p.ink2.c()).key("repo-integrations"), Route::Integrations)
    });
    col()
        .w_full()
        .padding(14.0)
        .gap(12.0)
        .child(label(text, NOTE, p.ink2.c()).wrap())
        .child(row().gap(14.0).items_center().children(action).children(settings))
}

/// One line of the list, marked when Return picks it.
fn line(p: &Palette, selected: bool) -> El {
    let line = row().w_full().min_h(38.0).py(5.0).px(9.0).gap(10.0).items_center().radius(tokens::RADIUS_CONTROL);
    if selected { line.fill(p.sunken.c()) } else { line.hover_fill(p.sunken.c()) }
}

/// `.repo-row`: who it belongs to, its name, what it is and when someone last pushed.
fn repo_row(p: &Palette, repo: &GitHubRepository, selected: bool, added: bool, sub: Option<&str>, now: f64) -> El {
    let (owner, name) = repo.slug.split_once('/').unwrap_or(("", &repo.slug));
    let style = sans(14.0, 21.0, 400.0);
    let small = sans(12.0, 18.0, 400.0);
    let title = row()
        .w_full()
        .child(label(format!("{owner}/"), style, p.ink3.c()))
        .child(label(name, style, p.ink.c()).shrink().min_w(0.0).truncate());
    let sub = sub.map(|sub| label(sub, small, p.ink3.c()).truncate());
    let meta = if added { "Added".to_owned() } else { repo.pushed_at.map(|at| ago(at.0, now)).unwrap_or_default() };
    let body = line(p, selected)
        .child(icon(if repo.private { &icons::LOCK } else { &icons::BOOK }, 15.0, p.ink3.c()))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(title).children(sub))
        .child(label(meta, small, p.ink3.c()))
        .key(format!("repo-{}", repo.slug));
    if added {
        return body.opacity(0.55);
    }
    let (slug, branch) = (repo.slug.clone(), repo.default_branch.clone());
    body.on_press(move |s: &mut State| pick(s, slug.clone(), branch.clone()))
}

/// What a lookup by name says when it has no repository to show (`notFound`).
fn not_found(p: &Palette, slug: &str, status: Option<&GitHubStatus>) -> El {
    let owner = slug.split('/').next().unwrap_or_default();
    let install =
        status.and_then(|status| status.installations.iter().find(|item| item.account.eq_ignore_ascii_case(owner)));
    let act = match install {
        Some(install) => outside(p, "Change access", install.manage_url.clone()),
        None => {
            let slug = slug.to_owned();
            underlined("Add it anyway", NOTE, p.ink2.c())
                .key("repo-anyway")
                .on_press(move |s: &mut State| pick(s, slug.clone(), "main".into()))
        }
    };
    let text = format!("Farstep cannot see {slug} on GitHub. Check the name, or its access.");
    col().w_full().py(10.0).px(14.0).gap(4.0).items_start().child(label(text, NOTE, p.ink2.c()).wrap()).child(act)
}

fn search(p: &Palette, picker: &Picker) -> El {
    let hint = if picker.connected() { "Search repositories" } else { "owner/name of a public repository" };
    let input = text_input(&picker.query, sans(14.0, 21.0, 400.0))
        .key("repo-query")
        .label("Search repositories, or paste a GitHub address")
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .on_edit(repos::query)
        .on_key_preview(|s: &mut State, ev, _| {
            let moves = matches!(ev.key, Key::Up | Key::Down);
            if let Some(picker) = repos::picker(s).filter(|_| moves) {
                picker.step(ev.key == Key::Down);
            }
            moves
        })
        .on_submit(|s: &mut State, _| pick_marked(s));
    row()
        .w_full()
        .h(41.0)
        .pl(12.0)
        .pr(6.0)
        .gap(8.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(icon(&icons::SEARCH, 15.0, p.ink3.c()))
        .child(input)
        .child(small_button(p, &icons::CLOSE, 14.0).key("repo-close").on_press(repos::close))
}

/// `.repo-picker`: search the repositories the App may use, or find one by name.
pub fn repo_picker(p: &Palette, picker: &Picker, taken: &[Repository], now: f64) -> El {
    let status = picker.github.as_ref().and_then(|status| status.as_ref().ok());
    let connected = picker.connected();
    let rows = picker.rows();
    let typed = !picker.query.text.is_empty();
    let found = match picker.lookup() {
        Some((_, Lookup::Said(Some(found)))) if !found.connected => Some(found.repository.slug.as_str()),
        _ => None,
    };

    let mut body = col().w_full().radius(12.0).fill(p.sheet.c()).border(1.0, p.line.c()).child(search(p, picker));
    match (&picker.github, status) {
        (None, _) => body = body.child(note("Loading", p.ink2.c())),
        (_, None) => body = body.child(note("The GitHub connection could not be read.", p.ink2.c())),
        (_, Some(status)) if !connected && !typed => body = body.child(connect(p, status, &picker.start)),
        _ => {}
    }
    let loading = connected && picker.repos.is_none();
    if loading {
        body = body.child(note("Loading your repositories", p.ink2.c()));
    }
    if matches!(picker.repos, Some(Err(()))) {
        body = body.child(note("Your repositories could not be loaded.", p.danger.c()));
    }
    if rows.count() > 0 {
        let lines = rows.repos.iter().enumerate().map(|(at, repo)| {
            let read_only = found == Some(repo.slug.as_str());
            let sub = if read_only {
                Some("Agents can read it. To push, install the App on it.")
            } else {
                repo.description.as_deref()
            };
            repo_row(p, repo, at == rows.index, is_taken(taken, &repo.slug), sub, now)
        });
        let unknown = rows.unknown.clone().map(|slug| {
            line(p, rows.index == rows.repos.len())
                .child(icon(&icons::SEARCH, 15.0, p.ink3.c()))
                .child(label(format!("Find {slug} on GitHub"), sans(14.0, 21.0, 400.0), p.ink.c()).truncate())
                .key("repo-find")
                .on_press(move |s: &mut State| find(s, slug.clone()))
        });
        let list = col()
            .key("repo-list")
            .w_full()
            .max_h(262.0)
            .padding(5.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .children(lines)
            .children(unknown);
        body = body.child(list);
    }
    match picker.lookup() {
        Some((_, Lookup::Looking)) => body = body.child(note("Looking on GitHub", p.ink2.c())),
        Some((_, Lookup::Failed(reason))) => body = body.child(note(reason, p.danger.c())),
        Some((slug, Lookup::Said(None))) => body = body.child(not_found(p, slug, status)),
        _ => {}
    }
    if connected && !loading && rows.count() == 0 && picker.lookup().is_none() {
        let text = if typed {
            "Nothing matches. Type owner/name to look on all of GitHub."
        } else {
            "The App may not use any repository yet."
        };
        body = body.child(note(text, p.ink2.c()));
    }
    if let Some(Ok(GitHubRepositories { truncated, failed, .. })) = &picker.repos {
        if !failed.is_empty() {
            body = body.child(note(format!("GitHub did not answer for {}.", failed.join(", ")), p.ink2.c()));
        }
        if !truncated.is_empty() {
            let text = format!("{} has more repositories. Type owner/name to find one.", truncated.join(", "));
            body = body.child(note(text, p.ink2.c()));
        }
    }
    if let Some(status) = status.filter(|_| connected) {
        let foot = row()
            .w_full()
            .flex_wrap()
            .py(9.0)
            .px(14.0)
            .gap(10.0)
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .child(label("Is one missing?", NOTE, p.ink3.c()))
            .children(
                status
                    .installations
                    .iter()
                    .map(|item| outside(p, &format!("Change access for {}", item.account), item.manage_url.clone())),
            );
        body = body.child(foot);
    }
    body
}

/// `.branch-select`: the branch that threads start from, chosen from those the repository has.
pub fn branch_select(p: &Palette, repo: &Repository) -> El {
    let anchor = format!("branch-{}", repo.slug);
    let (slug, branch, at) = (repo.slug.clone(), repo.default_branch.clone(), anchor.clone());
    row()
        .key(anchor)
        .h(28.0)
        .max_w(150.0)
        .pl(10.0)
        .pr(7.0)
        .gap(5.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .help("Threads branch from here")
        .child(label(&repo.default_branch, sans(13.0, 19.5, 400.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(icon(&icons::UPDOWN, 14.0, p.ink3.c()))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            let mut names = s.branches.get(&slug).cloned().unwrap_or_default();
            // GitHub lists at most 300, and the chosen one is always a choice.
            if !names.contains(&branch) {
                names.insert(0, branch.clone());
            }
            let slug = slug.clone();
            let items = names.into_iter().map(|name| (name.clone(), name));
            tx.popup_menu(PopupMenu::picker(items, &branch), at.as_str(), move |s: &mut State, picked, _| {
                if let Some(branch) = picked {
                    set_branch(s, &slug, branch);
                }
            });
        })
}

/// The button that opens the list.
pub fn add_button(p: &Palette) -> El {
    button(p, "Add repository", false, 36.0).key("add-repository").on_press(repos::open)
}
