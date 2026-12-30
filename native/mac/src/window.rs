//! Settings: one window over the page, with a route for each of its sections. A project's
//! (`SettingsWindow.ts`) or the account's (`AccountSettings.ts`).
//!
//! The window is a `State` of its own. The page under it is kept whole in `State::under`, so its
//! chat goes on and nothing on it is lost when the window closes.

use std::sync::atomic::Ordering;

use crate::app::{Route, State, navigate, save_preferences};
use crate::beside::trade;

/// Puts the window's state in use and keeps the page under it.
fn open(s: &mut State, route: &Route) {
    let mut other = State { route: route.clone(), ..State::default() };
    other.data.projects = s.data.projects.clone();
    other.data.credentials = s.data.credentials.clone();
    other.data.me = s.data.me.clone();
    other.data.person = s.data.person.clone();
    if s.route.project_id() == route.project_id() {
        // What the page knows of the project shows until the window's own data comes.
        other.data.project = s.data.project.clone();
        other.data.threads = s.data.threads.clone();
    }
    other.live.follow(&s.live);
    std::mem::swap(s, &mut other);
    trade(s, &mut other);
    s.under = Some(Box::new(other));
}

/// Puts the page in use again. Returns whether it shows old data.
fn leave(s: &mut State) -> bool {
    crate::forms::follow(s);
    let Some(mut window) = s.under.take() else { return false };
    std::mem::swap(s, &mut *window);
    trade(s, &mut window);
    // The window's loader stops at its next event.
    window.live.generation.fetch_add(1, Ordering::SeqCst);
    window.page_is_old
}

/// Before the app goes to `route`: opens the window for settings, or closes it.
pub fn make_way(s: &mut State, route: &Route) {
    if !route.is_window() {
        leave(s);
    } else if s.under.is_none() {
        open(s, route);
    }
}

/// Opens Settings: on Models when a sign-in needs the person, else on General.
pub fn open_settings(s: &mut State) {
    let renew = crate::ui::sidebar::renewals(s) > 0;
    crate::beside::go(s, if renew { Route::Models } else { Route::General });
}

pub fn close(s: &mut State) {
    if s.route == Route::Preferences {
        save_preferences(s);
    }
    let old = leave(s);
    crate::forms::save(s);
    if old {
        navigate(s, s.route.clone());
    }
}

/// Runs `act` on the page under the window, if one is open.
pub fn on_page(s: &mut State, act: impl FnOnce(&mut State) -> bool) -> bool {
    let Some(mut other) = s.under.take() else { return false };
    std::mem::swap(s, &mut *other);
    trade(s, &mut other);
    let done = act(s);
    std::mem::swap(s, &mut *other);
    trade(s, &mut other);
    s.under = Some(other);
    done
}

/// The window read the projects again: the page and its sidebar show them too.
pub fn tell_page(s: &mut State) {
    let Some(page) = &mut s.under else { return };
    page.data.projects = s.data.projects.clone();
    page.data.credentials = s.data.credentials.clone();
    page.data.pending_memory = s.data.pending_memory;
    page.data.person = s.data.person.clone();
    page.data.me = s.data.me.clone();
    if s.data.project.is_some() && page.route.project_id() == s.route.project_id() {
        page.data.project = s.data.project.clone();
    }
}

#[cfg(test)]
mod tests {
    use super::{leave, make_way, on_page};
    use crate::app::{Route, State};
    use crate::plugins::Part;

    #[test]
    fn the_page_stays_whole_under_the_window() {
        let mut s = State { route: Route::Project("p".into()), ..State::default() };
        s.set_draft("half a thought".into());
        make_way(&mut s, &Route::Environment("p".into()));
        assert_eq!((s.route.clone(), s.draft.text.as_str()), (Route::Environment("p".into()), ""));

        // Another section stays in the same window.
        make_way(&mut s, &Route::ProjectMemory("p".into()));
        make_way(&mut s, &Route::Plugins(Some("p".into()), Part::Skills));
        assert!(s.under.as_ref().is_some_and(|page| page.under.is_none()));
        on_page(&mut s, |page| {
            assert_eq!(page.draft.text, "half a thought");
            true
        });

        assert!(!leave(&mut s));
        assert_eq!((s.route.clone(), s.draft.text.as_str()), (Route::Project("p".into()), "half a thought"));
        assert!(s.under.is_none());
    }
}
