//! What stands over the app for a moment: search, the list of keys, and the
//! menu actions of a chat (`Search.ts`, `Sidebar.ts`).

use rune::{PopupItem, PopupMenu, TextEdit, Tx};

use crate::app::{FormSave, Route, State, Update, report, thread_on_show};
use crate::beside::{go, on_side};
use crate::generated::contract::{
    DeleteProject, DeleteProjectPayload, Entry, ListAllThreads, Project, ProjectHue, ProjectIcon, ProjectKind,
    SuggestNext, SuggestNextPayload, ThreadKind, ThreadState, ThreadStatus, ThreadStatusGroup, ThreadSummary,
    UpdateProject, UpdateProjectPayload,
};
use crate::ui::threads::group_state;

#[derive(Debug, Clone, PartialEq)]
pub enum Layer {
    /// The words typed, and the row the arrows went to with those words. New words start at
    /// the first row again.
    Search {
        query: Box<TextEdit>,
        marked: (String, usize),
    },
    NewProject(Box<crate::projects::Form>),
    /// A chat to delete, by id and name.
    Delete(String, String),
    /// The menu of the person who uses the app, at the foot of the sidebar: everything that belongs
    /// to them and not to one project. `leaving` is the deployment (`Deployment::id`) that asks
    /// for a yes before this Mac signs out of it.
    User {
        leaving: Option<Option<String>>,
    },
    /// The icon and color of a project, by id.
    Look(String),
    /// A folder on this Mac that waits for the person's yes.
    Folder(Box<crate::folders::Chosen>),
    /// A file of a message.
    File(Box<crate::preview::Preview>),
}

/// The mark in front of a result.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mark {
    Thread(ThreadState, bool),
    Chat,
    Gear,
    Key,
    Plus,
    Pen,
}

/// Where a result goes.
#[derive(Debug, Clone, PartialEq)]
pub enum To {
    Page(Route),
    /// The New project dialog.
    NewProject,
    /// A chat, with these words in its message box.
    Ask(Route, String),
}

pub struct Found {
    pub label: String,
    pub meta: String,
    pub mark: Mark,
    pub to: To,
}

impl Found {
    pub fn asks(&self) -> bool {
        matches!(self.to, To::Ask(..))
    }
}

const RESULT_LIMIT: usize = 12;

/// Threads leave room for the projects and pages that match too.
const THREAD_LIMIT: usize = 8;

/// Where a found thread stands. The project chat has the facts of its own threads. Elsewhere the list
/// of all threads says it, and an older deployment does not: then the thread itself is all there is.
fn status(s: &State, thread: &ThreadSummary) -> ThreadStatus {
    let listed = || s.data.all_threads.iter().flatten().find(|one| one.id == thread.id)?.status.clone();
    let own = matches!(&s.route, Route::Project(id) if *id == thread.project_id);
    (!own).then(listed).flatten().unwrap_or_else(|| crate::ui::threads::status(s, thread))
}

/// Until the lists are there, nobody knows that nothing matches (`isSearching`).
pub fn searching(s: &State) -> bool {
    !s.data.loaded || s.data.projects_read.is_none() || s.data.all_threads.is_none()
}

/// What to do with the words when they are no name of anything: ask them (`asksOf`).
fn asks(s: &State, words: &str) -> Vec<Found> {
    // While more can come, Return must not take the words away from a result that is on its way.
    if words.is_empty() || searching(s) {
        return Vec::new();
    }
    let ask = Found {
        label: format!("Ask Farstep: {words}"),
        meta: "New chat".into(),
        mark: Mark::Pen,
        to: To::Ask(Route::Home, words.to_owned()),
    };
    let project = s.data.project.as_ref().filter(|project| !is_chat(project)).map(|project| Found {
        label: format!("Ask in the {} project: {words}", project.name),
        meta: "Project chat".into(),
        mark: Mark::Chat,
        to: To::Ask(Route::Project(project.id.clone()), words.to_owned()),
    });
    std::iter::once(ask).chain(project).collect()
}

/// What has the words in its name, and last the rows that ask them, so that Return opens what was
/// found (`resultsOf`).
pub fn results(s: &State, query: &str) -> Vec<Found> {
    let words = query.trim();
    let asks = asks(s, words);
    let mut results = named(s, &words.to_lowercase());
    results.truncate(RESULT_LIMIT - asks.len());
    results.extend(asks);
    results
}

/// Threads, then this project's pages, then chats and projects that match (`namedOf`). `query` is
/// in small letters.
fn named(s: &State, query: &str) -> Vec<Found> {
    let is_chat = |kind: &Option<Option<ProjectKind>>| *kind == Some(Some(ProjectKind::Conversation));
    let current = s.data.project.as_ref();
    let here = current.map(|project| project.id.as_str());
    let is_worker = |thread: &&ThreadSummary| thread.kind == ThreadKind::Worker;
    // With no words yet: the threads of the open project. Then those of all, its own first.
    let mut threads: Vec<_> = s.data.threads.iter().filter(is_worker).collect();
    threads.sort_by(|a, b| b.updated_at.0.total_cmp(&a.updated_at.0));
    if !query.is_empty() {
        let is_elsewhere = |thread: &&ThreadSummary| Some(thread.project_id.as_str()) != here;
        let mut others: Vec<_> = s.data.all_threads.iter().flatten().filter(is_worker).filter(is_elsewhere).collect();
        others.sort_by(|a, b| b.updated_at.0.total_cmp(&a.updated_at.0));
        threads.extend(others);
    }
    let threads = threads.into_iter().filter(|thread| thread.title.to_lowercase().contains(query));
    let threads = threads.take(THREAD_LIMIT).map(|thread| {
        let ThreadStatus { group, text } = status(s, thread);
        let mut projects = s.data.projects.iter().filter(|project| Some(project.id.as_str()) != here);
        let elsewhere = projects.find(|project| project.id == thread.project_id);
        Found {
            label: thread.title.clone(),
            meta: elsewhere.map_or_else(|| text.clone(), |project| format!("{} · {text}", project.name)),
            mark: Mark::Thread(group_state(group), group == ThreadStatusGroup::Waiting && thread.reauth_url.is_some()),
            to: To::Page(Route::Thread(thread.project_id.clone(), thread.id.clone())),
        }
    });
    let pages = current.filter(|project| !is_chat(&project.kind)).map(|project| {
        let page = |label: String, mark, route: fn(String) -> Route| Found {
            label,
            meta: "Page".into(),
            mark,
            to: To::Page(route(project.id.clone())),
        };
        [
            page(format!("{} chat", project.name), Mark::Chat, Route::Project),
            page("Project settings".into(), Mark::Gear, Route::ProjectSettings),
        ]
    });
    let projects = s.data.projects.iter().filter(|project| Some(project.id.as_str()) != here).map(|project| Found {
        label: project.name.clone(),
        meta: if is_chat(&project.kind) { "Chat" } else { "Project" }.into(),
        mark: Mark::Chat,
        to: To::Page(Route::Project(project.id.clone())),
    });
    let credentials =
        Found { label: "Model accounts".into(), meta: "Settings".into(), mark: Mark::Key, to: To::Page(Route::Models) };
    let new_project =
        Found { label: "New project".into(), meta: "Action".into(), mark: Mark::Plus, to: To::NewProject };
    threads
        .chain(pages.into_iter().flatten())
        .chain(projects)
        .chain([credentials, new_project])
        .filter(|found| found.label.to_lowercase().contains(query))
        .collect()
}

pub fn open_search(s: &mut State, tx: &mut Tx) {
    s.layer = Some(Layer::Search { query: Box::default(), marked: Default::default() });
    tx.focus("search", false);
    // A deployment from before this call finds the threads of the open project, as it did.
    report(s, "", |client| Ok(Some(Update::AllThreads(client.call::<ListAllThreads>(&()).ok()))));
}

/// The row that Return opens.
pub fn marked(query: &TextEdit, marked: &(String, usize)) -> usize {
    if query.text == marked.0 { marked.1 } else { 0 }
}

/// Moves the mark in the results.
pub fn step(s: &mut State, down: bool) {
    let Some(Layer::Search { query, .. }) = &s.layer else { return };
    let last = results(s, &query.text).len().saturating_sub(1);
    if let Some(Layer::Search { query, marked: mark }) = &mut s.layer {
        let at = marked(query, mark);
        *mark = (query.text.clone(), if down { (at + 1).min(last) } else { at.saturating_sub(1) });
    }
}

/// Opens a result.
pub fn open_found(s: &mut State, tx: &mut Tx, to: To) {
    match to {
        To::Page(route) => go(s, route),
        To::NewProject => crate::projects::open(s, tx),
        To::Ask(route, words) => ask(s, tx, route, &words),
    }
}

/// Puts the words in the message box of `route`. The person sends them: a half-typed search must
/// not start paid work.
fn ask(s: &mut State, tx: &mut Tx, route: Route, words: &str) {
    go(s, route);
    // A thread that has the whole page would hide the box.
    if s.beside.is_some() && s.side(false).whole.get() {
        crate::beside::close(s);
    }
    on_side(s, false, |s| {
        s.panel_full = false;
        crate::drafts::add(s, words);
    });
    tx.focus("composer", false);
}

/// Opens the marked result.
pub fn pick(s: &mut State, tx: &mut Tx) {
    let Some(Layer::Search { query, marked: mark }) = &s.layer else { return };
    if let Some(found) = results(s, &query.text).into_iter().nth(marked(query, mark)) {
        open_found(s, tx, found.to);
    }
}

/// The answer that a next message follows: the last entry of a thread that rests.
fn rests_after(s: &State) -> Option<String> {
    let thread = s.data.thread.as_ref().filter(|thread| crate::reviews::takes_messages(thread))?;
    let idle = thread.state == ThreadState::Idle && s.answer.is_none();
    match s.data.entries.last() {
        Some(Entry::Assistant { id, .. }) if idle && s.draft.text.is_empty() => Some(id.clone()),
        _ => None,
    }
}

/// Asks once for each answer what the person could say next (`SuggestNext`).
pub fn suggest(s: &mut State) {
    let Some(after) = rests_after(s).filter(|_| s.suggests) else { return };
    let Some(thread_id) = thread_on_show(s) else { return };
    if s.suggestion.as_ref().is_some_and(|(known, _)| *known == after) {
        return;
    }
    s.suggestion = Some((after.clone(), None));
    let payload = SuggestNextPayload { thread_id, after: after.clone() };
    report(s, "", move |client| {
        Ok(Some(Update::Suggested(after, client.call::<SuggestNext>(&payload).ok().flatten())))
    });
}

/// The suggested message, while the box is empty and the answer it follows is the last word.
pub fn suggested(s: &State) -> Option<&str> {
    let (after, text) = s.suggestion.as_ref()?;
    text.as_deref().filter(|_| s.staged.is_empty() && rests_after(s).as_ref() == Some(after))
}

pub fn take_suggestion(s: &mut State, tx: &mut Tx) -> bool {
    let Some(text) = suggested(s).map(str::to_owned) else { return false };
    s.set_draft(text);
    tx.focus(s.at("composer"), false);
    true
}

/// The menu of a project or chat in the sidebar. A chat can be deleted here; a project has more to
/// lose, so its settings do that.
pub fn row_menu(tx: &mut Tx, anchor: &str, project: &Project) {
    let (id, name, pinned) = (project.id.clone(), project.name.clone(), is_pinned(project));
    let menu = PopupMenu::new()
        .item(PopupItem::new("pin", if pinned { "Unpin" } else { "Pin" }))
        .item(PopupItem::new("rename", "Rename"));
    let menu = if is_chat(project) { menu } else { menu.item(PopupItem::new("look", "Icon and color")) };
    let menu = menu.separator().item(if is_chat(project) {
        PopupItem::new("delete", "Delete").destructive(true)
    } else {
        PopupItem::new("settings", "Project settings")
    });
    tx.popup_menu(menu, anchor, move |s: &mut State, picked, tx| match picked {
        Some("pin") => pin(s, id, !pinned),
        Some("rename") => {
            s.chat_name = Some((id, TextEdit::new(name)));
            tx.focus("chat-name", false);
        }
        Some("look") => s.layer = Some(Layer::Look(id)),
        Some("settings") => go(s, Route::ProjectSettings(id)),
        Some("delete") => s.layer = Some(Layer::Delete(id, name)),
        _ => {}
    });
}

/// Add a deployment, in the menu of the person: its form on Account.
pub fn add_deployment(s: &mut State, tx: &mut Tx) {
    s.layer = None;
    go(s, Route::Account);
    if s.account.form != Some(crate::account::Form::Deployment) {
        crate::account::toggle(s, crate::account::Form::Deployment);
    }
    tx.focus("deployment-address", false);
}

/// Signs out of the deployment `id`, in the menu of the person. The menu stays while it still
/// lists others.
pub fn leave_deployment(s: &mut State, id: Option<String>) {
    s.layer = None;
    // After the last one the page says that the Mac is signed out, and how to sign in again.
    crate::deployments::sign_out(s, id);
    if s.deployments.len() > 1 {
        s.layer = Some(Layer::User { leaving: None });
    }
}

pub fn is_chat(project: &Project) -> bool {
    project.kind == Some(Some(ProjectKind::Conversation))
}

/// Whether the icon of a new project can still come (`awaitsIcon`).
pub fn awaits_icon(project: &Project) -> bool {
    project.icon.flatten().is_none() && !is_chat(project) && crate::app::now_ms() - project.created_at.0 < 20_000.0
}

/// Projects start pinned and chats do not; the owner's choice goes first (`isPinned`).
pub fn is_pinned(project: &Project) -> bool {
    project.pinned.flatten().unwrap_or(!is_chat(project))
}

/// Moves a project or chat to Pinned, or back to Recents.
pub fn pin(s: &mut State, id: String, pinned: bool) {
    let Some(project) = s.data.projects.iter_mut().find(|project| project.id == id) else { return };
    project.pinned = Some(Some(pinned));
    let payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: None,
        github_comments: None,
        thread_limit: None,
        project_id: id,
        name: None,
        instructions: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: Some(Some(pinned)),
        icon: None,
        hue: None,
    };
    report(s, "Could not save the pin. Try again.", move |client| {
        client.call::<UpdateProject>(&payload).map(|_| None).map_err(|_| ())
    });
}

/// Shows a project's new icon at once, and saves it.
pub fn pick_icon(s: &mut State, id: &str, icon: ProjectIcon) {
    save_look(s, id, Some(icon), None);
}

/// Shows a project's new color at once, and saves it.
pub fn pick_hue(s: &mut State, id: &str, hue: ProjectHue) {
    save_look(s, id, None, Some(hue));
}

fn save_look(s: &mut State, id: &str, icon: Option<ProjectIcon>, hue: Option<ProjectHue>) {
    let (icon, hue) = (icon.map(Some), hue.map(Some));
    let on_show = s.data.projects.iter_mut().chain(&mut s.data.project).filter(|project| project.id == id);
    for project in on_show {
        project.icon = icon.or(project.icon);
        project.hue = hue.or(project.hue);
    }
    crate::window::tell_page(s);
    let payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: None,
        github_comments: None,
        thread_limit: None,
        project_id: id.to_owned(),
        name: None,
        instructions: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: None,
        icon,
        hue,
    };
    report(s, "Could not save the icon and color. Try again.", move |client| {
        client.call::<UpdateProject>(&payload).map(|_| None).map_err(|_| ())
    });
}

/// Whether a project can message others at all (`hasMessages`).
pub fn has_messages(project: &Project) -> bool {
    !is_chat(project) && !matches!(project.sharing, Some(Some(_)))
}

/// Whether a comment on GitHub can start work in a project (`hasGitHubComments`).
pub fn has_github_comments(project: &Project) -> bool {
    has_messages(project) && project.repositories.iter().any(crate::repos::on_github)
}

/// A switch of the project's General page that is saved at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    /// Messages between this project and others.
    Messages,
    /// Work that everyone with write access starts with a comment on GitHub.
    GitHubComments,
}

impl Switch {
    pub fn is_on(self, project: &Project) -> bool {
        match self {
            Self::Messages => project.project_messages.flatten() != Some(false),
            Self::GitHubComments => project.github_comments.flatten() == Some(true),
        }
    }
}

fn show_switch(s: &mut State, id: &str, switch: Switch, on: bool) {
    let on_show = s.data.projects.iter_mut().chain(&mut s.data.project).filter(|project| project.id == id);
    for project in on_show {
        match switch {
            Switch::Messages => project.project_messages = Some(Some(on)),
            Switch::GitHubComments => project.github_comments = Some(Some(on)),
        }
    }
}

/// Turns a switch of the open project on or off, and saves it.
pub fn flip(s: &mut State, switch: Switch) {
    let Some(project) = &s.data.project else { return };
    let (id, on) = (project.id.clone(), !switch.is_on(project));
    show_switch(s, &id, switch, on);
    let payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: (switch == Switch::Messages).then_some(Some(on)),
        github_comments: (switch == Switch::GitHubComments).then_some(Some(on)),
        thread_limit: None,
        project_id: id.clone(),
        name: None,
        instructions: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: None,
        icon: None,
        hue: None,
    };
    report(s, "", move |client| {
        Ok(client.call::<UpdateProject>(&payload).is_err().then_some(Update::SwitchRefused(id, switch, !on)))
    });
}

/// The switch was not saved, so it goes back and the page says so.
pub fn switch_refused(s: &mut State, id: &str, switch: Switch, was: bool) {
    show_switch(s, id, switch, was);
    s.form_save = FormSave::Failed;
}

/// Saves a chat's new name; an empty one changes nothing.
pub fn rename_chat(s: &mut State) {
    let Some((id, name)) = s.chat_name.take() else { return };
    let name = name.text.trim().to_owned();
    let Some(chat) = s.data.projects.iter_mut().find(|chat| chat.id == id && !name.is_empty()) else { return };
    chat.name.clone_from(&name);
    let payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: None,
        github_comments: None,
        thread_limit: None,
        project_id: id,
        name: Some(Some(name)),
        instructions: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: None,
        icon: None,
        hue: None,
    };
    report(s, "Could not save the name. Try again.", move |client| {
        client.call::<UpdateProject>(&payload).map(|_| None).map_err(|_| ())
    });
}

pub fn delete_chat(s: &mut State) {
    let Some(Layer::Delete(id, _)) = s.layer.take() else { return };
    let payload = DeleteProjectPayload { project_id: id.clone() };
    report(s, "Could not delete the chat. Try again.", move |client| {
        client.call::<DeleteProject>(&payload).map(|()| Some(Update::ChatDeleted(id))).map_err(|_| ())
    });
}

/// The chat is gone: so is its row, and its page if that is on show.
pub fn chat_deleted(s: &mut State, id: &str) {
    s.data.projects.retain(|chat| chat.id != id);
    if s.route == Route::Project(id.to_owned()) {
        go(s, Route::Home);
    }
}

/// The routes of the sidebar's rows, in the order they stand, for the next and previous chat.
pub fn neighbor(s: &State, by: isize) -> Option<Route> {
    let rows = crate::ui::sidebar::rows(s);
    let at = rows.iter().position(|route| route.project_id() == s.route.project_id());
    let next = at.map_or(Some(0), |at| at.checked_add_signed(by))?;
    rows.into_iter().nth(next)
}
