//! The sidebar (`Sidebar.ts`): brand, navigation, pinned and recent projects and chats or settings, account.

use rune::{Color, El, Icon, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{glyph_box, icon, label, link, state_glyph};
use crate::app::{Route, State};
use crate::generated::contract::{Credential, CredentialStatus, Project, ThreadState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{is_chat, is_pinned, open_search, rename_chat, row_menu};
use crate::theme::{UI, sans};

const ROW_H: f32 = 34.0;
const RECENT_LIMIT: usize = 30;
const RENEW_WITHIN_MS: f64 = 30.0 * 86_400_000.0;

/// `app` is the side in use, which holds the drafts, the open rename field and the update; `s` is
/// the page.
pub fn view(app: &State, s: &State, p: &Palette) -> El {
    let in_settings = matches!(
        s.route,
        Route::Settings
            | Route::Memory
            | Route::Device
            | Route::Schedules(_)
            | Route::ProjectSettings(_)
            | Route::Environment(_)
            | Route::Mcp(_)
            | Route::Skills(_)
            | Route::GeneralSkills
            | Route::Controls
            | Route::ProjectControls(_)
            | Route::Models
            | Route::Usage
            | Route::Integrations
            | Route::Preferences
    );
    let (nav, scroll) =
        if in_settings { settings(s, p, s.data.project.is_some()) } else { (navigation(s, p), lists(app, s, p)) };

    col()
        .w(tokens::SIDEBAR_WIDTH)
        .h_full()
        .fill(p.canvas.c())
        .child(brand(p))
        .child(col().px(12.0).gap(1.0).children(nav))
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .pt(8.0)
                .px(12.0)
                .pb(12.0)
                .key("sidebar-scroll")
                .scroll(ScrollSpec { stick_bottom: false })
                .children(scroll),
        )
        .children(update_row(app, p))
        .child(account(p))
}

/// `.side-brand`: the mark, which goes Home, and the collapse button.
fn brand(p: &Palette) -> El {
    let tile = el().size(24.0, 24.0).radius(7.0).fill(p.ink.c()).center().child(icon(&icons::MARK, 24.0, p.canvas.c()));
    let button = row()
        .key("brand")
        .h(40.0)
        .grow(1.0)
        .px(8.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .child(tile)
        .hover_fill(p.side_hover.c())
        .child(label("Farstep", sans(17.0, 17.0, 600.0).tracking(-0.17), p.ink.c()).grow(1.0));
    let collapse =
        el().size(36.0, 36.0).radius(tokens::RADIUS_CONTROL).center().child(icon(&icons::PANEL, 17.0, p.side_ink3.c()));
    row().pt(14.0).px(12.0).pb(10.0).gap(6.0).items_center().child(link(button, Route::Home)).child(collapse)
}

/// `.side-row`: 34px, an optional 17px icon, a label, and trailing text.
fn side_row(p: &Palette, glyph: Option<El>, text: &str, selected: bool, trailing: Option<El>) -> El {
    let style = if selected { sans(14.0, 21.0, 500.0) } else { UI };
    let mut r = row().h(ROW_H).px(10.0).gap(10.0).items_center().radius(tokens::RADIUS_BUTTON);
    r = if selected { r.fill(p.side_selected.c()) } else { r.hover_fill(p.side_hover.c()) };
    if let Some(glyph) = glyph {
        r = r.child(glyph_box(glyph));
    }
    r = r.child(label(text, style, p.ink.c()).grow(1.0).shrink().truncate());
    if let Some(trailing) = trailing {
        r = r.child(trailing);
    }
    r
}

fn nav_row(p: &Palette, glyph: &'static Icon, text: &str, selected: bool, hint: Option<&str>) -> El {
    let hint = hint.map(|hint| label(hint, sans(13.0, 19.5, 400.0), p.side_ink3.c()));
    side_row(p, Some(icon(glyph, 17.0, p.side_ink2.c())), text, selected, hint)
}

fn meta(text: &str, color: Color) -> El {
    label(text, sans(12.5, 18.75, 400.0), color)
}

/// `.side-group`: a 12.5px label over rows, 14px below what comes before.
fn group(p: &Palette, title: &str, rows: Vec<El>) -> Option<El> {
    if rows.is_empty() {
        return None;
    }
    Some(
        col()
            .mt(14.0)
            .child(el().px(10.0).pb(6.0).child(label(title, sans(12.5, 18.75, 500.0), p.side_ink3.c())))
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

fn renewals(s: &State) -> usize {
    s.data.credentials.iter().filter(|credential| needs_renewal(credential, s.now)).count()
}

/// `.side-more`: a small button at the end of a row, shown while the row is hovered.
fn row_button(p: &Palette, glyph: &'static Icon, selected: bool, help: &str) -> El {
    el().size(26.0, 26.0)
        .center()
        .radius(6.0)
        .fill(if selected { p.side_selected.c() } else { p.side_hover.c() })
        .child(icon(glyph, 15.0, p.side_ink2.c()))
        .help(help)
        .group_opacity(0.0, 1.0)
        .pin(Some(4.0), Some(4.0), None, None)
}

/// What a project or chat does now: it needs the owner, works, or has work to review.
fn row_mark(p: &Palette, project: &Project) -> Option<El> {
    match project.state.flatten()? {
        ThreadState::WaitingOnYou => Some(el().size(7.0, 7.0).radius(999.0).fill(p.signal.c())),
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
    let mark = row_mark(p, project);
    let trailing =
        (draft.is_some() || mark.is_some()).then(|| row().gap(8.0).items_center().children(draft).children(mark));
    let glyph = if is_chat(project) { &icons::CHAT } else { &icons::FOLDER };
    let anchor = format!("row-menu-{}", project.id);
    let of = project.clone();
    let more = row_button(p, &icons::MORE, selected, "More")
        .key(anchor.clone())
        .on_press(move |_: &mut State, tx: &mut Tx| row_menu(tx, &anchor, &of));
    let line = side_row(p, Some(icon(glyph, 17.0, p.side_ink2.c())), &project.name, selected, trailing);
    col().w_full().key(format!("row-{}", project.id)).hover_group().child(link(line, open)).child(more)
}

fn navigation(s: &State, p: &Palette) -> Vec<El> {
    let renewals = renewals(s);
    let count = (renewals > 0).then(|| {
        row()
            .gap(6.0)
            .items_center()
            .child(el().size(6.0, 6.0).radius(999.0).fill(p.signal.c()))
            .child(meta(&renewals.to_string(), p.side_ink2.c()))
    });
    let project = s.data.project.as_ref().filter(|project| s.route.project_id().is_some() && !is_chat(project));
    let to_settings = project.map_or(Route::Settings, |project| Route::ProjectSettings(project.id.clone()));
    vec![
        link(nav_row(p, &icons::PEN, "New chat", s.route == Route::Home, Some("⌘N")), Route::Home),
        search_row(p),
        link(nav_row(p, &icons::OVERVIEW, "Projects", s.route == Route::Projects, None), Route::Projects),
        link(side_row(p, Some(icon(&icons::SLIDERS, 17.0, p.side_ink2.c())), "Settings", false, count), to_settings),
    ]
}

fn lists(app: &State, s: &State, p: &Palette) -> Vec<El> {
    let rows = |projects: Vec<&Project>| projects.into_iter().map(|project| project_row(app, s, p, project)).collect();
    [group(p, "Pinned", rows(pinned(s))), group(p, "Recents", rows(recents(s)))].into_iter().flatten().collect()
}

fn settings(s: &State, p: &Palette, has_project: bool) -> (Vec<El>, Vec<El>) {
    let back = s.data.project.as_ref().map(|project| Route::Project(project.id.clone())).unwrap_or(Route::Home);
    let nav = vec![link(nav_row(p, &icons::BACK, "Back to app", false, None), back)];
    let plain = |text: &str, selected: bool, trailing: Option<El>| side_row(p, None, text, selected, trailing);
    let mut scroll = Vec::new();
    if has_project && let Some(project) = &s.data.project {
        let id = project.id.clone();
        scroll.extend(group(
            p,
            "Project",
            vec![
                link(
                    plain("General", matches!(s.route, Route::ProjectSettings(_)), None),
                    Route::ProjectSettings(id.clone()),
                ),
                link(
                    plain("Environment", matches!(s.route, Route::Environment(_)), None),
                    Route::Environment(id.clone()),
                ),
                link(plain("MCP connections", matches!(s.route, Route::Mcp(_)), None), Route::Mcp(id.clone())),
                link(plain("Skills and plugins", matches!(s.route, Route::Skills(_)), None), Route::Skills(id.clone())),
                link(
                    plain("Agent controls", matches!(s.route, Route::ProjectControls(_)), None),
                    Route::ProjectControls(id.clone()),
                ),
                link(plain("Scheduled tasks", matches!(s.route, Route::Schedules(_)), None), Route::Schedules(id)),
            ],
        ));
    }
    let pending =
        (s.data.pending_memory > 0).then(|| meta(&format!("{} to review", s.data.pending_memory), p.signal.c()));
    let renewals = renewals(s);
    let renew = (renewals > 0).then(|| meta(&format!("{renewals} to renew"), p.signal.c()));
    scroll.extend(group(
        p,
        "Account",
        vec![
            link(plain("Credentials", s.route == Route::Settings, renew), Route::Settings),
            link(plain("Models", s.route == Route::Models, None), Route::Models),
            link(plain("Preferences", s.route == Route::Preferences, None), Route::Preferences),
            link(plain("Memory", s.route == Route::Memory, pending), Route::Memory),
            link(plain("Agent controls", s.route == Route::Controls, None), Route::Controls),
            link(plain("Skills and plugins", s.route == Route::GeneralSkills, None), Route::GeneralSkills),
            link(plain("Integrations", s.route == Route::Integrations, None), Route::Integrations),
            link(plain("Usage", s.route == Route::Usage, None), Route::Usage),
            link(plain("This device", s.route == Route::Device, None), Route::Device),
        ],
    ));
    (nav, scroll)
}

/// A newer build is unpacked: say so, with Restart (Mac only, builds from CI).
fn update_row(s: &State, p: &Palette) -> Option<El> {
    let ready = s.update.lock().ok()?.ready.clone()?;
    Some(
        row()
            .key("update-ready")
            .mx(12.0)
            .mt(8.0)
            .py(8.0)
            .pl(10.0)
            .pr(8.0)
            .gap(8.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.raised.c())
            .border(1.0, p.line.c())
            .child(label(format!("Build {} is ready", ready.build), sans(13.0, 19.5, 500.0), p.ink.c()).grow(1.0))
            .child(
                row()
                    .h(28.0)
                    .px(10.0)
                    .center()
                    .radius(tokens::RADIUS_CONTROL)
                    .fill(p.ink.c())
                    .child(label("Restart", sans(12.5, 16.0, 500.0), p.on_ink.c()))
                    .key("update-restart")
                    .on_press(crate::update::restart_now),
            ),
    )
}

/// `.side-account`: avatar, name and plan.
fn account(p: &Palette) -> El {
    row()
        .pt(12.0)
        .px(22.0)
        .pb(18.0)
        .gap(10.0)
        .items_center()
        .child(el().size(28.0, 28.0).radius(999.0).fill(p.avatar.c()).center().child(label(
            "O",
            sans(12.5, 18.75, 600.0),
            p.ink.c(),
        )))
        .child(label("Owner", sans(14.0, 21.0, 500.0), p.ink.c()).grow(1.0))
        .child(label("Personal", sans(13.0, 19.5, 400.0), p.side_ink3.c()))
}
