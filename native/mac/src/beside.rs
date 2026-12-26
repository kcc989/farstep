//! Two chats side by side: the page on the left and a second thread on the right.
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
    std::mem::swap(&mut s.first, &mut other.first);
    std::mem::swap(&mut s.new_chat_model, &mut other.new_chat_model);
    std::mem::swap(&mut s.connect, &mut other.connect);
    std::mem::swap(&mut s.browser_sign_in, &mut other.browser_sign_in);
    std::mem::swap(&mut s.deployments, &mut other.deployments);
    std::mem::swap(&mut s.parked, &mut other.parked);
    std::mem::swap(&mut s.update, &mut other.update);
    std::mem::swap(&mut s.layer, &mut other.layer);
    std::mem::swap(&mut s.chat_name, &mut other.chat_name);
    std::mem::swap(&mut s.model_menu, &mut other.model_menu);
    std::mem::swap(&mut s.menu, &mut other.menu);
    std::mem::swap(&mut s.select, &mut other.select);
    std::mem::swap(&mut s.thread_menu, &mut other.thread_menu);
    std::mem::swap(&mut s.alone, &mut other.alone);
    (s.appearance, s.pointer, s.behind) = (other.appearance, other.pointer, other.behind);
    (s.all_steps, s.suggests) = (other.all_steps, other.suggests);
    (s.sidebar_hidden, s.widths) = (other.sidebar_hidden, other.widths);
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

/// The side the keys go to: the one whose message box has the focus, else the one in use.
pub fn keys_side(s: &State) -> bool {
    let other = s.beside.as_ref().is_some_and(|other| other.draft.focused) && !s.draft.focused;
    s.right != other
}

/// Puts the page in use, for something over the app that belongs to it.
pub fn to_page(s: &mut State) {
    s.pointer = false;
    turn(s, false);
}

/// Opens `route` on the page: links and the sidebar change the left side only.
pub fn go(s: &mut State, route: Route) {
    // A page in full screen would hide where the person goes.
    crate::page::leave_full(s);
    on_side(s, false, |s| navigate(s, route));
}

/// Shows a thread beside the page (`OpenedBeside`).
pub fn open(s: &mut State, project_id: String, thread_id: String) {
    on_side(s, false, |s| {
        // The thread takes the panel's place, beside the chat.
        s.panel_full = false;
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

/// Goes from a thread to one that belongs to it, or back, on the thread's own side: the chat beside
/// it stays.
pub fn step(s: &mut State, right: bool, project_id: String, thread_id: String) {
    let route = Route::Thread(project_id, thread_id);
    if right && s.side(false).route == route {
        // The page shows it already.
        close(s);
    } else {
        on_side(s, right, |s| navigate(s, route));
    }
}

/// `step`, with one of the thread's changes open beside its chat.
pub fn step_to_changes(s: &mut State, right: bool, project_id: String, thread_id: String, place: Place) {
    step(s, right, project_id, thread_id.clone());
    let right = right && s.beside.is_some();
    on_side(s, right, |s| {
        s.changes_of = Some((thread_id, place));
        crate::review::open_asked(s);
    });
}

/// `step` to the chat of a reviewer, at one of its runs.
pub fn step_to_run(s: &mut State, right: bool, project_id: String, thread_id: String, run: RunAt) {
    step(s, right, project_id, thread_id);
    let right = right && s.beside.is_some();
    on_side(s, right, |s| {
        crate::review::close(s);
        crate::page::close(s);
        s.pulls = false;
        s.run = Some(run);
    });
}

/// A press on a thread in the project chat: it opens in the panel, or as the page with no room.
pub fn open_thread(s: &mut State, room: bool, project_id: String, thread_id: String) {
    if room {
        open(s, project_id, thread_id);
    } else {
        go(s, Route::Thread(project_id, thread_id));
    }
}

/// `open_thread`, with the thread's changes open beside its chat.
pub fn open_changes(s: &mut State, room: bool, project_id: String, thread_id: String) {
    open_thread(s, room, project_id, thread_id.clone());
    on_side(s, room, |s| {
        s.changes_of = Some((thread_id, Place::default()));
        crate::review::open_asked(s);
    });
}

/// Shows the thread on the right side as the whole page.
pub fn expand(s: &mut State) {
    let route = s.side(true).route.clone();
    close(s);
    navigate(s, route);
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
        crate::transcripts::keep(&other);
        crate::drafts::put_away(s, &mut other);
    }
}

/// Whether a thread can stay beside the page `route`: the inbox, which is of all projects, or
/// another chat of the thread's own project (`besideFits`).
fn fits(route: &Route, thread: &Route) -> bool {
    match route {
        Route::Inbox => true,
        Route::Thread(..) | Route::Project(_) => route.project_id() == thread.project_id() && route != thread,
        _ => false,
    }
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
        let thread = |project: &str, id: &str| Route::Thread(project.into(), id.into());
        let open = thread("a", "1");
        assert!([Route::Inbox, Route::Project("a".into()), thread("a", "2")].iter().all(|page| fits(page, &open)));
        let others = [Route::Home, Route::Project("b".into()), thread("b", "2"), open.clone()];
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
