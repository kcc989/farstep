//! Two chats side by side: the chat of a project on the left and one of its threads on the right.
//!
//! Each side is a whole `State` with its own loader, so the two never share an answer. The app
//! holds the side that is in use and keeps the other in `State::beside`; `turn` trades them.
//! The side in use is the one under the pointer, so a press lands on what it was made for.
//! The keys go to the side whose message box has the focus, and `on_side` runs them there.

use std::sync::atomic::Ordering;

use crate::app::{Route, State, navigate};
use crate::layer::Layer;
use crate::review::Place;
use crate::reviews::RunAt;

/// The narrowest window with room for two.
pub const ROOM: f32 = 1100.0;

/// After two states changed places: gives back to `s` what belongs to the app and not to a page.
pub fn trade(s: &mut State, other: &mut State) {
    std::mem::swap(&mut s.drafts, &mut other.drafts);
    std::mem::swap(&mut s.forms, &mut other.forms);
    std::mem::swap(&mut s.first, &mut other.first);
    std::mem::swap(&mut s.new_chat_model, &mut other.new_chat_model);
    std::mem::swap(&mut s.new_chat_effort, &mut other.new_chat_effort);
    std::mem::swap(&mut s.connect, &mut other.connect);
    std::mem::swap(&mut s.browser_sign_in, &mut other.browser_sign_in);
    std::mem::swap(&mut s.deployments, &mut other.deployments);
    std::mem::swap(&mut s.parked, &mut other.parked);
    std::mem::swap(&mut s.update, &mut other.update);
    std::mem::swap(&mut s.layer, &mut other.layer);
    std::mem::swap(&mut s.viewer, &mut other.viewer);
    std::mem::swap(&mut s.chat_name, &mut other.chat_name);
    std::mem::swap(&mut s.model_menu, &mut other.model_menu);
    std::mem::swap(&mut s.menu, &mut other.menu);
    std::mem::swap(&mut s.select, &mut other.select);
    std::mem::swap(&mut s.thread_menu, &mut other.thread_menu);
    std::mem::swap(&mut s.alone, &mut other.alone);
    std::mem::swap(&mut s.spot, &mut other.spot);
    std::mem::swap(&mut s.trail, &mut other.trail);
    std::mem::swap(&mut s.right_until, &mut other.right_until);
    std::mem::swap(&mut s.data.all_threads, &mut other.data.all_threads);
    (s.appearance, s.pointer, s.behind) = (other.appearance, other.pointer, other.behind);
    (s.all_steps, s.suggests) = (other.all_steps, other.suggests);
    (s.sidebar_hidden, s.widths) = (other.sidebar_hidden, other.widths);
}

/// What one side shows.
#[derive(Debug, Clone, PartialEq)]
struct View {
    route: Route,
    page: Option<String>,
    review: bool,
    pulls: bool,
    attempts: bool,
    inspector: bool,
    browser: bool,
    side_chat: bool,
    issues: bool,
    workflows: bool,
    context: bool,
    panel_hidden: bool,
    panel_full: bool,
}

/// What the page and the thread beside it show.
#[derive(Debug, Clone, PartialEq)]
pub struct Spot(View, Option<View>);

impl Spot {
    fn of(s: &State) -> Self {
        let view = |s: &State| View {
            route: s.route.clone(),
            page: s.page.open.clone(),
            review: s.review.is_some(),
            pulls: s.pulls,
            attempts: s.attempts.on,
            inspector: s.inspector.open,
            browser: s.browser.is_some(),
            side_chat: s.side_chat.is_some(),
            issues: s.issues.open,
            workflows: s.workflows.open,
            context: s.context.open,
            panel_hidden: s.panel_hidden,
            panel_full: s.panel_full,
        };
        let (page, beside) = sides(s);
        Self(view(page), beside.map(view))
    }
}

/// The page and the thread beside it, whichever is in use. A window over the page changes nothing of them.
pub fn sides(s: &State) -> (&State, Option<&State>) {
    let s = s.under.as_deref().unwrap_or(s);
    match s.beside.as_deref() {
        Some(other) if s.right => (other, Some(s)),
        other => (s, other),
    }
}

/// Each frame: a new place shows at once. Else Rune moves and fades all that the two places have
/// different, for most of a second after each press.
pub fn arrive(s: &mut State, tx: &mut rune::Tx) {
    let spot = Some(Spot::of(s));
    if s.spot != spot {
        if s.spot.is_some() {
            tx.instant();
        }
        s.spot = spot;
    }
}

/// Puts the side `right` in use. With one chat on show this does nothing.
fn turn(s: &mut State, right: bool) {
    if s.right == right {
        return;
    }
    let Some(mut other) = s.beside.take() else { return };
    std::mem::swap(s, &mut *other);
    trade(s, &mut other);
    s.beside = Some(other);
}

/// Runs `act` on one side, then puts the side that was in use back.
pub fn on_side<T>(s: &mut State, right: bool, act: impl FnOnce(&mut State) -> T) -> T {
    let was = s.right;
    turn(s, right);
    let done = act(s);
    turn(s, was);
    done
}

/// The pointer is over a side now.
pub fn point(s: &mut State, right: bool) {
    s.pointer = right;
    follow(s);
}

/// Puts the side under the pointer in use, unless something of the other side is open over the app.
pub fn follow(s: &mut State) {
    let menu =
        s.model_menu.is_some() || s.select.is_some() || s.thread_menu.is_some() || crate::menu::on_show(s).is_some();
    if s.layer.is_none() && !menu && s.share.is_none() && !s.tools_open && !s.usage_open {
        turn(s, s.pointer);
    }
}

/// Files from another app are dragged over the window, or no more.
pub fn files_near(s: &mut State, near: bool) {
    // Under a dialog no message box takes them. A menu lets them through.
    let dialog = s.share.is_some() || !matches!(s.layer, None | Some(Layer::User { .. }));
    let near = near && !dialog;
    (s.files_near, s.files_over) = (near, false);
    if let Some(other) = s.beside.as_deref_mut() {
        (other.files_near, other.files_over) = (near, false);
    }
}

/// The side the keys go to: the one whose message box or Find has the focus, else the one in use. The page
/// gets none while the thread has its place.
pub fn keys_side(s: &State) -> bool {
    let page = if s.right { s.beside.as_deref().unwrap_or(s) } else { s };
    if s.beside.is_some() && page.whole.get() {
        return true;
    }
    let types = |s: &State| s.draft.focused || s.find.as_ref().is_some_and(|find| find.field.focused);
    let other = s.beside.as_ref().is_some_and(|other| types(other)) && !types(s);
    s.right != other
}

/// Puts the page in use, for something over the app that belongs to it.
pub fn to_page(s: &mut State) {
    s.pointer = false;
    turn(s, false);
}

/// Opens `route`: links and the sidebar change the page, and a thread opens beside its project's chat.
pub fn go(s: &mut State, route: Route) {
    // A page in full screen would hide where the person goes.
    crate::page::leave_full(s);
    match route {
        // A window of its own has the thread alone.
        Route::Thread(project_id, thread_id) if s.alone.is_none() => open(s, project_id, thread_id),
        route => on_side(s, false, |s| navigate(s, route)),
    }
}

/// Shows a thread the one way there is, wherever it was opened: in the side panel of its project's
/// chat. With no room for two, or in full screen, the panel has the whole page (`State::whole`).
pub fn open(s: &mut State, project_id: String, thread_id: String) {
    on_side(s, false, |s| {
        let page = Route::Project(project_id.clone());
        if s.route != page {
            navigate(s, page);
            s.panel_full = false;
        }
        // The project's own chat, or a conversation, is the page itself.
        if is_own_chat(s, &thread_id) {
            close(s);
            return;
        }
        if s.beside.is_none() {
            let mut other = State { right: true, ..State::default() };
            // What the page knows of the project shows until the thread's own data comes.
            other.route = Route::Project(project_id.clone());
            other.data.project = s.data.project.clone();
            other.data.projects = s.data.projects.clone();
            other.data.threads = s.data.threads.clone();
            other.live.follow(&s.live);
            s.beside = Some(Box::new(other));
        }
        on_side(s, true, |s| navigate(s, Route::Thread(project_id, thread_id)));
    });
}

fn is_own_chat(s: &State, thread_id: &str) -> bool {
    s.data.projects.iter().any(|project| project.orchestrator_id == thread_id)
}

/// A link that started the app can open a project's own chat beside itself, before the projects are
/// known. Closes it once they are.
pub fn close_own_chat(s: &mut State) {
    let page = s.side(false);
    let own = match page.beside.as_deref() {
        Some(State { route: Route::Thread(_, thread_id), .. }) => is_own_chat(page, thread_id),
        _ => false,
    };
    if own {
        close(s);
    }
}

/// Goes from a thread to one that belongs to it, or back, on the thread's own side: the chat beside
/// it stays.
pub fn step(s: &mut State, right: bool, project_id: String, thread_id: String) {
    on_side(s, right, |s| navigate(s, Route::Thread(project_id, thread_id)));
}

/// `step`, with one of the thread's changes open beside its chat.
pub fn step_to_changes(s: &mut State, right: bool, project_id: String, thread_id: String, place: Place) {
    step(s, right, project_id, thread_id.clone());
    on_side(s, right, |s| {
        s.changes_of = Some((thread_id, place));
        crate::review::open_asked(s);
    });
}

/// `step` to the chat of a reviewer, at one of its runs.
pub fn step_to_run(s: &mut State, right: bool, project_id: String, thread_id: String, run: RunAt) {
    step(s, right, project_id, thread_id);
    on_side(s, right, |s| {
        crate::review::close(s);
        crate::page::close(s);
        s.pulls = false;
        s.attempts.on = false;
        s.inspector.open = false;
        s.run = Some(run);
    });
}

/// `open`, with the thread's changes open beside its chat.
pub fn open_changes(s: &mut State, project_id: String, thread_id: String) {
    open(s, project_id, thread_id.clone());
    on_side(s, true, |s| {
        s.changes_of = Some((thread_id, Place::default()));
        crate::review::open_asked(s);
    });
}

/// `open`, with the attempts at the thread's task in place of its chat.
pub fn open_attempts(s: &mut State, project_id: String, thread_id: String) {
    open(s, project_id, thread_id);
    on_side(s, true, crate::ui::show_attempts);
}

/// Closes the right side; what is typed there stays with its thread.
pub fn close(s: &mut State) {
    turn(s, false);
    s.pointer = false;
    s.model_menu = None;
    s.select = None;
    s.thread_menu = None;
    if let Some(mut other) = s.beside.take() {
        // Its loader and its stream stop at their next event.
        other.live.generation.fetch_add(1, Ordering::SeqCst);
        crate::place::leave(&mut other);
        crate::transcripts::keep(&other);
        crate::drafts::put_away(s, &mut other);
        crate::sending::leave(&mut other, crate::config::read().here.id);
    }
}

/// Whether a thread can stay beside the page `route`: the chat of its own project.
fn fits(route: &Route, thread: &Route) -> bool {
    matches!(route, Route::Project(_)) && route.project_id() == thread.project_id()
}

/// The page goes to `route`: a second thread that does not belong there closes.
pub fn page_goes(s: &mut State, route: &Route) {
    if !s.right && s.beside.as_ref().is_some_and(|other| !fits(route, &other.route)) {
        close(s);
    }
}

impl State {
    /// One side's state, also when the other is in use.
    pub fn side(&mut self, right: bool) -> &mut State {
        if self.right != right && self.beside.is_some() {
            return self.beside.as_deref_mut().expect("the other side is there");
        }
        self
    }

    /// The name of a control of this side: both sides have the same controls.
    pub fn at(&self, key: &str) -> String {
        if self.right { format!("{key}-right") } else { key.to_owned() }
    }
}

#[cfg(test)]
mod tests {
    use super::{fits, on_side, turn};
    use crate::app::{Route, State};

    #[test]
    fn a_thread_stays_beside_its_own_project_only() {
        let open = Route::Thread("a".into(), "1".into());
        assert!(fits(&Route::Project("a".into()), &open));
        let others = [Route::Home, Route::Inbox, Route::Project("b".into()), open.clone()];
        assert!(!others.iter().any(|page| fits(page, &open)));
    }

    #[test]
    fn a_turn_keeps_what_belongs_to_the_app() {
        let mut s = State { all_steps: true, ..State::default() };
        s.set_draft("left".into());
        let mut other = State { right: true, route: Route::Usage, ..State::default() };
        other.set_draft("right".into());
        s.beside = Some(Box::new(other));

        turn(&mut s, true);
        assert_eq!((s.draft.text.as_str(), s.all_steps, s.right), ("right", true, true));
        assert_eq!(s.side(false).draft.text, "left");
        on_side(&mut s, false, |s| s.set_draft("new".into()));
        assert_eq!(s.draft.text, "right");
        assert_eq!(s.side(false).draft.text, "new");
    }
}
