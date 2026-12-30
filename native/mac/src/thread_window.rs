//! A thread in a window of its own ("Open in new window"). It has a whole `State`, as each side of
//! the main window has (`beside.rs`), and no sidebar. The main window keeps what belongs to the app:
//! the deployments, the updates and the file with the drafts.

use std::cell::RefCell;

use rune::{AppSpec, Tx, Waker, WindowHandle, WindowSpec};

use crate::app::{Route, State, navigate, poll as poll_app, thread_on_show};
use crate::{drafts, transcripts, ui};

thread_local! {
    /// The windows by the thread that they were opened for.
    static OPEN: RefCell<Vec<(String, WindowHandle)>> = const { RefCell::new(Vec::new()) };
}

/// Opens the thread in a new window, or brings the one it has to the front.
pub fn open(s: &State, project_id: String, thread_id: String) {
    OPEN.with_borrow_mut(|open| {
        open.retain(|(_, window)| !window.is_closed());
        if let Some((_, window)) = open.iter().find(|(id, _)| *id == thread_id) {
            window.focus();
            return;
        }
        let title = s.data.threads.iter().find(|thread| thread.id == thread_id).map(|thread| thread.title.clone());
        let (appearance, all_steps, suggests) = (s.appearance, s.all_steps, s.suggests);
        let route = Route::Thread(project_id, thread_id.clone());
        let state = move || State {
            alone: Some(route),
            sidebar_hidden: true,
            appearance,
            all_steps,
            suggests,
            ..State::default()
        };
        let mut spec = AppSpec {
            setup: Some(setup),
            poll: Some(poll),
            ..AppSpec::new("Farstep", (900.0, 820.0), State::default, ui::view)
        };
        if let Some(title) = title {
            spec.title = title.into();
        }
        let app = crate::with_look(spec).init(state).on_quit(|s: &mut State, _| {
            drafts::share(s);
            drafts::save_shared();
            transcripts::keep_all(s);
        });
        open.push((thread_id.clone(), rune::open_window(WindowSpec::from_app(format!("thread-{thread_id}"), app))));
    });
}

fn setup(s: &mut State, waker: Waker) {
    s.live.wake_with(waker);
    drafts::restore(s);
    if let Some(route) = s.alone.clone() {
        navigate(s, route);
    }
}

fn poll(s: &mut State, clock: f64, tx: &mut Tx) -> bool {
    drafts::share(s);
    let changed = poll_app(s, clock, tx);
    // The Window menu names each window. The first title is not enough: the Inbox opens threads of
    // projects that are not loaded, and a thread can get a new name.
    if let Some(title) = title(s) {
        tx.set_title(title);
    }
    changed
}

/// The name of the thread on show; `None` until it is known.
fn title(s: &State) -> Option<&str> {
    let id = thread_on_show(s)?;
    let known = s.data.thread.iter().chain(&s.data.threads);
    known.into_iter().find(|thread| thread.id == id).map(|thread| thread.title.as_str())
}

/// Closes the window of a thread that is no more.
pub fn close(thread_id: &str) {
    OPEN.with_borrow(|open| open.iter().filter(|(id, _)| id == thread_id).for_each(|(_, window)| window.close()));
}

/// Closes them all: their threads belong to a deployment that is no longer in use.
pub fn close_all() {
    OPEN.with_borrow_mut(|open| open.drain(..).for_each(|(_, window)| window.close()));
}

pub fn any() -> bool {
    OPEN.with_borrow(|open| open.iter().any(|(_, window)| !window.is_closed()))
}

#[cfg(test)]
mod temporary {
    use super::*;
    #[test]
    fn follows_a_rename() {
        let mut s = State { route: Route::Thread("p".into(), "t".into()), ..State::default() };
        assert_eq!(title(&s), None);
        s.data.thread = serde_json::from_str(r#"{"id":"t","projectId":"p","kind":"worker","title":"x","state":"Idle","updatedAt":1}"#).ok();
        assert!(s.data.thread.is_some(), "the sample does not decode");
        let mut app = rune::Runtime::new(s, |_: &State, _: &mut rune::Cx<State>| rune::el(), (300.0, 300.0), rune::Env::new(true, 1.0));
        for name in ["Old", "New"] {
            app.update(|s, tx| {
                s.data.thread.as_mut().unwrap().title = name.into();
                poll(s, 0.0, tx);
            });
            assert_eq!(app.window_title(), Some(name));
        }
    }
}
