//! The sidebar (`Sidebar.ts`): top row, navigation, pinned and recent projects and chats, account.

use rune::{Color, El, Icon, ScrollSpec, Tx, col, el, row, text_input};

use super::look::project_icon;
use super::parts::{dot, icon, label, link, state_glyph};
use crate::app::{Route, State};
use crate::generated::contract::{Credential, CredentialStatus, Project, ThreadState, UpdateState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{Layer, is_chat, is_pinned, open_search, rename_chat, row_menu};
use crate::theme::{UI, sans};
use crate::trail::{self, Way};
use crate::version::Older;

const ROW_H: f32 = 34.0;
const RECENT_LIMIT: usize = 30;
const RENEW_WITHIN_MS: f64 = 30.0 * 86_400_000.0;

/// The height of the top row, the same as a chat's header beside it.
pub const TOP_ROW: f32 = tokens::BAR_HEIGHT;

/// `app` is the side in use, which holds the drafts, the open rename field and the update; `s` is
/// the page. `lead`: where the window's own buttons end.
pub fn view(app: &State, s: &State, p: &Palette, lead: f32) -> El {
    col()
        .w(crate::sizes::sidebar(app))
        .h_full()
        .fill(p.side.c())
        .child(
            row()
                .w_full()
                .h(TOP_ROW)
                .pl(lead)
                .pr(12.0)
                .items_center()
                .justify_between()
                .window_drag()
                .child(toggle(p, "Hide sidebar"))
                .child(arrows(app, p)),
        )
        .child(col().px(12.0).gap(1.0).children(navigation(s, p)))
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .pt(2.0)
                .px(12.0)
                .pb(12.0)
                .key("sidebar-scroll")
                .scroll(ScrollSpec { stick_bottom: false })
                .children(lists(app, s, p)),
        )
        .children(version_row(app, p))
        .child(account(app, s, p))
}

/// The width of `controls`.
pub const CONTROLS: f32 = 36.0 + 2.0 * ARROW;
/// The narrowest sidebar has just room for two of them past the window's own buttons.
const ARROW: f32 = 34.0;

/// What stays when the sidebar is hidden: the button that shows it, in its place, and the arrows.
pub fn controls(s: &State, p: &Palette) -> El {
    row().h(36.0).items_center().child(toggle(p, "Show sidebar")).child(arrows(s, p))
}

/// Back and forward, at the far end of the sidebar's top row.
fn arrows(s: &State, p: &Palette) -> El {
    row().child(arrow(s, p, &icons::BACK, "Back", Way::Back)).child(arrow(
        s,
        p,
        &icons::FORWARD,
        "Forward",
        Way::Forward,
    ))
}

/// Dim when there is no place to go to that way.
fn arrow(s: &State, p: &Palette, glyph: &'static Icon, help: &'static str, way: Way) -> El {
    let button = el()
        .size(ARROW, 36.0)
        .radius(tokens::RADIUS_CONTROL)
        .center()
        .child(icon(glyph, 17.0, p.side_ink3.c()))
        .help(help)
        .label(help)
        .key(if way == Way::Back { "go-back" } else { "go-forward" });
    if trail::can_go(s, way) {
        button.hover_fill(p.side_hover.c()).on_press(move |s: &mut State| trail::go(s, way))
    } else {
        button.opacity(0.45)
    }
}

/// The button that hides the sidebar, or shows it again.
fn toggle(p: &Palette, help: &'static str) -> El {
    el().size(36.0, 36.0)
        .radius(tokens::RADIUS_CONTROL)
        .center()
        .hover_fill(p.side_hover.c())
        .child(icon(&icons::PANEL, 17.0, p.side_ink3.c()))
        .help(help)
        .label(help)
        .key("toggle-sidebar")
        .on_press(|s: &mut State| s.sidebar_hidden = !s.sidebar_hidden)
}

/// `.side-row`: 34px, an optional 18px icon, a label, and trailing text.
fn side_row(p: &Palette, glyph: Option<El>, text: &str, selected: bool, trailing: Option<El>) -> El {
    let mut r = row().h(ROW_H).px(10.0).gap(11.0).items_center().radius(tokens::RADIUS_BUTTON);
    r = if selected { r.fill(p.side_selected.c()) } else { r.hover_fill(p.side_hover.c()) };
    if let Some(glyph) = glyph {
        r = r.child(el().size(18.0, 18.0).center().child(glyph));
    }
    r = r.child(label(text, UI, p.ink.c()).grow(1.0).shrink().truncate());
    if let Some(trailing) = trailing {
        r = r.child(trailing);
    }
    r
}

fn nav_row(p: &Palette, glyph: &'static Icon, text: &str, selected: bool, hint: Option<&str>) -> El {
    let hint = hint.map(|hint| label(hint, sans(13.0, 19.5, 400.0), p.side_ink3.c()));
    // Over the row and not in it, so that a narrow sidebar has room for the label.
    let hint = hint.map(|hint| hint.group_opacity(0.0, 1.0).pin(None, Some(7.25), Some(10.0), None));
    side_row(p, Some(icon(glyph, 18.0, p.ink.c())), text, selected, hint).hover_group()
}

fn meta(text: &str, color: Color) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), color)
}

/// `.side-group`: a 12.5px label over rows, 22px below what comes before.
fn group(p: &Palette, title: &str, rows: Vec<El>) -> Option<El> {
    if rows.is_empty() {
        return None;
    }
    Some(
        col()
            .mt(22.0)
            .child(el().px(10.0).pb(6.0).child(label(
                title,
                sans(tokens::TYPE_META, 18.75, 400.0).tracking(0.125),
                p.side_ink3.c(),
            )))
            .children(rows),
    )
}

fn search_row(p: &Palette) -> El {
    nav_row(p, &icons::SEARCH, "Search", false, Some("⌘K")).key("side-search").on_press(open_search)
}

fn newest_first(projects: &mut [&Project], at: impl Fn(&Project) -> f64) {
    projects.sort_by(|a, b| at(b).total_cmp(&at(a)));
}

fn pinned(s: &State) -> Vec<&Project> {
    let mut pinned: Vec<_> = s.data.projects.iter().filter(|project| is_pinned(project)).collect();
    newest_first(&mut pinned, |project| project.created_at.0);
    pinned
}

/// The newest work first. The page on show keeps its row, however old it is.
fn recents(s: &State) -> Vec<&Project> {
    let mut recents: Vec<_> = s.data.projects.iter().filter(|project| !is_pinned(project)).collect();
    newest_first(&mut recents, |project| project.active_at.flatten().unwrap_or(project.created_at).0);
    let here = s.route.project_id();
    let shown = recents.into_iter().enumerate();
    shown
        .filter(|(index, project)| *index < RECENT_LIMIT || Some(project.id.as_str()) == here)
        .map(|(_, project)| project)
        .collect()
}

/// Where the rows go, in the order they stand.
pub fn rows(s: &State) -> Vec<Route> {
    pinned(s).into_iter().chain(recents(s)).map(|project| Route::Project(project.id.clone())).collect()
}

/// A credential that stopped, or that the owner must renew within 30 days.
fn needs_renewal(credential: &Credential, now: f64) -> bool {
    matches!(credential.status, CredentialStatus::Failed | CredentialStatus::Expiring)
        || credential.expires_at.is_some_and(|at| at.0 - now < RENEW_WITHIN_MS)
}

pub fn renewals(s: &State) -> usize {
    s.data.credentials.iter().filter(|credential| needs_renewal(credential, s.now)).count()
}

/// `.side-more`: a small button at the end of a row, shown while the row is hovered.
fn row_button(p: &Palette, glyph: &'static Icon, selected: bool, help: &str) -> El {
    el().size(26.0, 26.0)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .fill(if selected { p.side_selected.c() } else { p.side_hover.c() })
        .child(icon(glyph, 15.0, p.side_ink2.c()))
        .help(help)
        .group_opacity(0.0, 1.0)
        .pin(None, Some(4.0), Some(6.0), None)
}

/// What a project or chat does now: it needs the owner, works, or has work to review.
fn row_mark(p: &Palette, project: &Project) -> Option<El> {
    match project.state.flatten()? {
        ThreadState::WaitingOnYou => Some(el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())),
        ThreadState::Working | ThreadState::Landing => {
            Some(state_glyph(ThreadState::Working, false, p, p.side_ink3.c()))
        }
        ThreadState::ReadyForReview => Some(state_glyph(ThreadState::ReadyForReview, false, p, p.side_ink3.c())),
        ThreadState::Idle | ThreadState::Resolved => None,
    }
}

/// One project or chat: its name, what it does now, and on hover a menu. A project's row stays
/// selected on every page of that project.
fn project_row(app: &State, s: &State, p: &Palette, project: &Project) -> El {
    if let Some((_, name)) = app.chat_name.as_ref().filter(|(id, _)| *id == project.id) {
        return text_input(name, UI)
            .key("chat-name")
            .label(if is_chat(project) { "Chat name" } else { "Project name" })
            .w_full()
            .h(ROW_H)
            .py(6.0)
            .px(10.0)
            .radius(tokens::RADIUS_BUTTON)
            .fill(p.raised.c())
            .border(1.0, p.line.c())
            .color(p.ink.c())
            .on_edit(State::chat_name_text)
            .on_submit(|s: &mut State, _| rename_chat(s));
    }
    let open = Route::Project(project.id.clone());
    let selected = s.route.project_id() == Some(project.id.as_str());
    let draft = crate::drafts::waits(app, &open).then(|| meta("Draft", p.side_ink3.c()));
    // The chat on show is read a moment after its answer comes. A project has its threads for this.
    let unread = is_chat(project)
        && !selected
        && crate::inbox::unread(s).iter().any(|one| one.thread_id == project.orchestrator_id);
    let mark = row_mark(p, project).or_else(|| unread.then(|| dot(p.signal.c()).help("Unread")));
    let trailing =
        (draft.is_some() || mark.is_some()).then(|| row().gap(8.0).items_center().children(draft).children(mark));
    // A chat is its name alone: the same mark on every row says nothing.
    let glyph = (!is_chat(project)).then(|| project_icon(p, project, 18.0));
    let anchor = format!("row-menu-{}", project.id);
    let of = project.clone();
    let more = row_button(p, &icons::MORE, selected, "More")
        .key(anchor.clone())
        .on_press(move |_: &mut State, tx: &mut Tx| row_menu(tx, &anchor, &of));
    let line = side_row(p, glyph, &project.name, selected, trailing);
    col().w_full().key(format!("row-{}", project.id)).hover_group().child(link(line, open)).child(more)
}

/// The number of things that need the person; nothing for none.
pub fn waiting_count(p: &Palette, count: usize) -> Option<El> {
    (count > 0).then(|| {
        row().h(18.0).min_w(18.0).px(5.0).center().radius(tokens::RADIUS_PILL).fill(p.notice.c()).child(label(
            count.to_string(),
            sans(tokens::TYPE_MICRO, 18.0, 600.0),
            p.on_notice.c(),
        ))
    })
}

/// What needs the person or is there to read, of all projects: the one blue mark in the navigation (`.side-count`).
/// An older deployment has no inbox, and then no row.
fn inbox_row(s: &State, p: &Palette) -> Option<El> {
    s.inbox.now.as_ref()?;
    let count = crate::inbox::count(s);
    let line = side_row(
        p,
        Some(icon(&icons::INBOX, 18.0, p.ink.c())),
        "Inbox",
        s.route == Route::Inbox,
        waiting_count(p, count),
    );
    Some(link(line, Route::Inbox).key("side-inbox"))
}

fn navigation(s: &State, p: &Palette) -> Vec<El> {
    let projects = nav_row(p, &icons::PROJECTS, "Projects", s.route == Route::Projects, None);
    let plugins = nav_row(p, &icons::PLUG, "Plugins", matches!(s.route, Route::Plugins(None, _)), None);
    [
        Some(link(nav_row(p, &icons::PEN, "New chat", s.route == Route::Home, Some("⌘N")), Route::Home)),
        Some(search_row(p)),
        inbox_row(s, p),
        Some(link(projects, Route::Projects)),
        Some(link(plugins, Route::Plugins(None, crate::plugins::Part::Connections)).key("side-plugins")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn lists(app: &State, s: &State, p: &Palette) -> Vec<El> {
    let rows = |projects: Vec<&Project>| projects.into_iter().map(|project| project_row(app, s, p, project)).collect();
    [group(p, "Pinned", rows(pinned(s))), group(p, "Recents", rows(recents(s)))].into_iter().flatten().collect()
}

/// `UpdateLine` in `DeploymentUpdate.ts`: the one line for an update of the deployment, of this
/// app, or of both. General says which, and has the button.
fn version_row(app: &State, p: &Palette) -> Option<El> {
    let known = crate::version::here();
    let run = known.update.as_ref().and_then(|update| update.run.as_ref()).map(|run| run.state);
    let ready = crate::update::ready(app).is_some();
    // The next version can be out minutes after an update. It waits on General.
    let newer =
        known.update.as_ref().is_some_and(|update| !update.changes.is_empty() && update.calm.flatten() != Some(true));
    let text = match run {
        Some(UpdateState::Approve) => "Approve the update",
        Some(UpdateState::Working) => "Updating Farstep",
        Some(UpdateState::Failed) => "The update did not finish",
        _ if crate::update::away(app) && ready => "Install Farstep",
        _ if newer || (ready && !crate::update::calm()) => "Update Farstep",
        _ if known.older == Some(Older::App) => "This app is older",
        _ if known.older == Some(Older::Deployment) => "The deployment is older",
        _ => return None,
    };
    let line = nav_row(p, &icons::DOWNLOAD, text, false, None).key("version");
    Some(el().w_full().pt(8.0).px(12.0).child(link(line, Route::General)))
}

/// `.side-account`: avatar and name, which open the menu of the person who uses the app.
fn account(app: &State, s: &State, p: &Palette) -> El {
    let name = s.data.person.as_deref().map(str::trim).filter(|name| !name.is_empty()).unwrap_or("Owner");
    let first: String = name.chars().take(1).flat_map(char::to_uppercase).collect();
    let avatar = el().size(28.0, 28.0).radius(tokens::RADIUS_PILL).fill(p.avatar.c()).center().child(label(
        first,
        sans(tokens::TYPE_META, 18.75, 600.0),
        p.ink.c(),
    ));
    let mark = if renewals(s) > 0 || s.data.pending_memory > 0 {
        el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())
    } else {
        icon(&icons::UPDOWN, 14.0, p.side_ink3.c())
    };
    // Which deployment this is, when there are more.
    let here = (app.deployments.len() > 1).then(crate::config::here);
    let place = here.as_ref().map(crate::config::Deployment::label);
    let menu = row()
        .key("user-menu")
        .grow(1.0)
        .min_w(0.0)
        .py(6.0)
        .px(10.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .hover_fill(p.side_hover.c())
        .child(avatar)
        .child(col().grow(1.0).min_w(0.0).child(label(name, UI, p.ink.c()).truncate()).children(
            place.map(|place| label(place, sans(tokens::TYPE_META, 16.0, 400.0), p.side_ink3.c()).truncate()),
        ))
        .child(mark)
        .on_press(|s: &mut State| s.layer = Some(Layer::User { leaving: None }));
    row().pt(8.0).px(12.0).pb(12.0).gap(8.0).items_center().child(menu)
}
