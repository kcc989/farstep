//! The sidebar (`Sidebar.ts`): brand, navigation, threads or settings, account.

use rune::{Color, El, Icon, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{glyph_box, icon, label, link, state_glyph};
use crate::app::{Route, State, ago};
use crate::generated::contract::{Project, ProjectKind, ThreadKind, ThreadState, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{chat_menu, open_search, rename_chat};
use crate::theme::{UI, sans};

const ROW_H: f32 = 34.0;
const RECENT_LIMIT: usize = 8;
const CHAT_LIMIT: usize = 30;

/// `app` is the side in use, which holds the drafts, the open rename field and the update; `s` is
/// the page. With `room`, a thread can open beside it.
pub fn view(app: &State, s: &State, p: &Palette, room: bool) -> El {
    let projects: Vec<_> =
        s.data.projects.iter().filter(|project| project.kind != Some(Some(ProjectKind::Conversation))).collect();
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
    let current = s.data.project.as_ref().filter(|_| s.route.project_id().is_some() || in_settings);

    let (nav, scroll) = if in_settings {
        settings(s, p, current.is_some())
    } else if let Some(project) = current.filter(|_| crate::app::conversation_on_show(s).is_none()) {
        project_mode(app, s, p, room, &project.id, &project.name)
    } else {
        home_mode(
            app,
            s,
            p,
            &projects.iter().map(|project| (project.id.clone(), project.name.clone())).collect::<Vec<_>>(),
        )
    };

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

/// `.side-brand`: the project switcher and the collapse button.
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
        .child(label("Farstep", sans(17.0, 17.0, 600.0).tracking(-0.17), p.ink.c()).grow(1.0))
        .child(icon(&icons::UPDOWN_W2, 14.0, p.side_ink3.c()));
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

fn thread_row(app: &State, s: &State, p: &Palette, thread: &ThreadSummary, selected: bool) -> El {
    let sign_in = thread.state == ThreadState::WaitingOnYou && thread.reauth_url.is_some();
    let open = Route::Thread(thread.project_id.clone(), thread.id.clone());
    let trailing = if crate::drafts::waits(app, &open) {
        meta("Draft", p.side_ink3.c())
    } else if sign_in {
        meta("Sign in", p.signal.c())
    } else {
        meta(&ago(thread.updated_at.0, s.now), p.side_ink3.c())
    };
    side_row(p, Some(state_glyph(thread.state, sign_in, p, p.side_ink2.c())), &thread.title, selected, Some(trailing))
}

fn search_row(p: &Palette) -> El {
    nav_row(p, &icons::SEARCH, "Search", false, Some("⌘K")).key("side-search").on_press(open_search)
}

fn is_chat(project: &Project) -> bool {
    project.kind == Some(Some(ProjectKind::Conversation))
}

/// The newest chats.
fn chats(s: &State) -> Vec<&Project> {
    let mut chats: Vec<_> = s.data.projects.iter().filter(|project| is_chat(project)).collect();
    chats.sort_by(|a, b| b.created_at.0.total_cmp(&a.created_at.0));
    chats.truncate(CHAT_LIMIT);
    chats
}

fn workers(s: &State) -> impl Iterator<Item = &ThreadSummary> {
    s.data.threads.iter().filter(|thread| thread.kind == ThreadKind::Worker)
}

fn needs_you(s: &State) -> Vec<&ThreadSummary> {
    workers(s).filter(|thread| thread.state == ThreadState::WaitingOnYou).collect()
}

fn recent(s: &State) -> Vec<&ThreadSummary> {
    let mut recent: Vec<_> = workers(s)
        .filter(|thread| !matches!(thread.state, ThreadState::WaitingOnYou | ThreadState::Resolved))
        .collect();
    recent.sort_by(|a, b| b.updated_at.0.total_cmp(&a.updated_at.0));
    recent.truncate(RECENT_LIMIT);
    recent
}

/// Where the chat and thread rows go, in the order they stand.
pub fn rows(s: &State) -> Vec<Route> {
    match s.data.project.as_ref().filter(|project| s.route.project_id().is_some() && !is_chat(project)) {
        Some(project) => {
            let threads = needs_you(s).into_iter().chain(recent(s));
            let threads = threads.map(|thread| Route::Thread(project.id.clone(), thread.id.clone()));
            std::iter::once(Route::Project(project.id.clone())).chain(threads).collect()
        }
        None => {
            let projects = s.data.projects.iter().filter(|project| !is_chat(project));
            projects.chain(chats(s)).map(|project| Route::Project(project.id.clone())).collect()
        }
    }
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

/// One chat: its name, and on hover a menu to rename or delete it.
fn chat_row(app: &State, s: &State, p: &Palette, chat: &Project) -> El {
    if let Some((_, name)) = app.chat_name.as_ref().filter(|(id, _)| *id == chat.id) {
        return text_input(name, UI)
            .key("chat-name")
            .label("Chat name")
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
    let open = Route::Project(chat.id.clone());
    let draft = crate::drafts::waits(app, &open).then(|| meta("Draft", p.side_ink3.c()));
    let anchor = format!("chat-menu-{}", chat.id);
    let (id, name) = (chat.id.clone(), chat.name.clone());
    let selected = s.route == open;
    let more = row_button(p, &icons::MORE, selected, "Rename or delete")
        .key(anchor.clone())
        .on_press(move |_: &mut State, tx: &mut Tx| chat_menu(tx, &anchor, id.clone(), name.clone()));
    let line = link(side_row(p, None, &chat.name, selected, draft), open);
    col().w_full().key(format!("chat-{}", chat.id)).hover_group().child(line).child(more)
}

fn home_mode(app: &State, s: &State, p: &Palette, projects: &[(String, String)]) -> (Vec<El>, Vec<El>) {
    let nav = vec![
        link(nav_row(p, &icons::PEN, "New chat", s.route == Route::Home, Some("⌘N")), Route::Home),
        search_row(p),
        link(nav_row(p, &icons::OVERVIEW, "Projects", s.route == Route::Projects, None), Route::Projects),
        link(nav_row(p, &icons::SLIDERS, "Settings", false, None), Route::Settings),
    ];
    let rows = projects
        .iter()
        .map(|(id, name)| link(nav_row(p, &icons::CHAT, name, false, None), Route::Project(id.clone())))
        .collect();
    let recents = chats(s).into_iter().map(|chat| chat_row(app, s, p, chat)).collect();
    let scroll = [group(p, "Projects", rows), group(p, "Recents", recents)].into_iter().flatten().collect();
    (nav, scroll)
}

fn project_mode(app: &State, s: &State, p: &Palette, room: bool, id: &str, name: &str) -> (Vec<El>, Vec<El>) {
    let project = || Route::Project(id.to_owned());
    let (needs_you, recent) = (needs_you(s), recent(s));
    let unread = s
        .data
        .threads
        .iter()
        .filter(|thread| matches!(thread.state, ThreadState::WaitingOnYou | ThreadState::ReadyForReview))
        .count();
    let selected_thread = match &s.route {
        Route::Thread(_, id) => Some(id.as_str()),
        _ => None,
    };

    let count = (unread > 0).then(|| {
        row()
            .gap(6.0)
            .items_center()
            .child(el().size(6.0, 6.0).radius(999.0).fill(p.signal.c()))
            .child(meta(&unread.to_string(), p.side_ink2.c()))
    });
    let notifications = link(
        side_row(
            p,
            Some(icon(&icons::BELL, 17.0, p.side_ink2.c())),
            "Notifications",
            matches!(s.route, Route::Notifications(_)),
            count,
        ),
        Route::Notifications(id.to_owned()),
    );
    let nav = vec![
        link(nav_row(p, &icons::PEN, "New thread", false, Some("⌘N")), project()),
        search_row(p),
        link(
            nav_row(p, &icons::OVERVIEW, "Overview", matches!(s.route, Route::Overview(_)), None),
            Route::Overview(id.to_owned()),
        ),
        notifications,
        link(
            nav_row(p, &icons::BOOK, "Context", matches!(s.route, Route::Context(_)), None),
            Route::Context(id.to_owned()),
        ),
        link(nav_row(p, &icons::SLIDERS, "Settings", false, None), Route::Settings),
    ];

    let rows = |threads: &[&ThreadSummary]| -> Vec<El> {
        threads
            .iter()
            .map(|thread| {
                let selected = selected_thread == Some(thread.id.as_str());
                let row = thread_row(app, s, p, thread, selected);
                let line = link(row, Route::Thread(id.to_owned(), thread.id.clone()));
                let (project_id, thread_id) = (id.to_owned(), thread.id.clone());
                let open = move |s: &mut State| crate::beside::open(s, project_id.clone(), thread_id.clone());
                let key = format!("beside-{}", thread.id);
                // The page cannot stand beside itself, and only a chat has room for a thread.
                let fits = room && !selected && matches!(s.route, Route::Thread(..) | Route::Project(_));
                let button = fits.then(|| row_button(p, &icons::COLUMNS, false, "Open beside").key(key).on_press(open));
                col().w_full().key(format!("thread-{}", thread.id)).hover_group().child(line).children(button)
            })
            .collect()
    };
    let mut scroll = vec![link(nav_row(p, &icons::CHAT, name, matches!(s.route, Route::Project(_)), None), project())];
    scroll.extend(group(p, "Needs you", rows(&needs_you)));
    scroll.extend(group(p, "Recent", rows(&recent)));
    let all =
        row().h(ROW_H).mt(10.0).px(10.0).items_center().radius(tokens::RADIUS_BUTTON).hover_fill(p.side_hover.c());
    scroll.push(link(
        all.child(label("All threads in Overview", sans(13.0, 19.5, 400.0), p.side_ink3.c())),
        Route::Overview(id.to_owned()),
    ));
    (nav, scroll)
}

fn settings(s: &State, p: &Palette, has_project: bool) -> (Vec<El>, Vec<El>) {
    let back = s.data.project.as_ref().map(|project| Route::Project(project.id.clone())).unwrap_or(Route::Home);
    let nav = vec![link(nav_row(p, &icons::BACK, "Back to threads", false, None), back)];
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
    scroll.extend(group(
        p,
        "Account",
        vec![
            link(plain("Credentials", s.route == Route::Settings, None), Route::Settings),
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

/// A newer build is unpacked and its prompt was put off: say so, with Restart (Mac only, builds from CI).
fn update_row(s: &State, p: &Palette) -> Option<El> {
    if crate::update::prompt(s).is_some() {
        return None;
    }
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
