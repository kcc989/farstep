//! The places that the person went through, for the back and forward buttons over the sidebar.
//!
//! Nothing has to tell the trail where the app goes: each frame, `note` looks at what is on show.
//! Settings are a window over a place and no place of their own.

use crate::app::{Route, State, navigate};
use crate::beside::{self, on_side};

const LIMIT: usize = 100;

/// The page, and the thread beside it.
#[derive(Debug, Clone, PartialEq)]
struct Place {
    page: Route,
    beside: Option<Route>,
}

impl Place {
    fn of(s: &State) -> Self {
        let (page, beside) = beside::sides(s);
        Self { page: page.route.clone(), beside: beside.map(|side| side.route.clone()) }
    }
}

#[derive(Debug, Default)]
pub struct Trail {
    places: Vec<Place>,
    /// The place on show.
    at: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Way {
    Back,
    Forward,
}

/// Each frame: a new place goes after the one before, and ends the way forward.
pub fn note(s: &mut State) {
    let now = Place::of(s);
    let trail = &mut s.trail;
    if trail.places.get(trail.at) == Some(&now) {
        return;
    }
    trail.places.truncate(trail.at + 1);
    trail.places.push(now);
    if trail.places.len() > LIMIT {
        trail.places.remove(0);
    }
    trail.at = trail.places.len() - 1;
}

/// The nearest place that way which differs from the one on show and is still there.
fn next(s: &State, way: Way) -> Option<usize> {
    let Trail { places, at } = &s.trail;
    let here = places.get(*at)?;
    let projects = &s.data.projects;
    let fits = |index: &usize| {
        let place = &places[*index];
        let known = |id: &str| projects.is_empty() || projects.iter().any(|project| project.id == id);
        place != here && place.page.project_id().is_none_or(known)
    };
    match way {
        Way::Back => (0..*at).rev().find(fits),
        Way::Forward => (at + 1..places.len()).find(fits),
    }
}

pub fn can_go(s: &State, way: Way) -> bool {
    next(s, way).is_some()
}

pub fn go(s: &mut State, way: Way) {
    let Some(at) = next(s, way) else { return };
    let Place { page, beside } = s.trail.places[at].clone();
    // A page in full screen would hide where the person goes.
    crate::page::leave_full(s);
    match beside {
        Some(Route::Thread(project_id, thread_id)) => beside::open(s, project_id, thread_id),
        _ => on_side(s, false, |s| {
            beside::close(s);
            if s.route != page {
                navigate(s, page);
            }
        }),
    }
    // What shows can differ a little from what was asked. It is no new place.
    s.trail.at = at;
    s.trail.places[at] = Place::of(s);
}

/// A deleted thread: its places keep the page that it stood beside.
pub fn forget(s: &mut State, thread_id: &str) {
    for place in &mut s.trail.places {
        if matches!(&place.beside, Some(Route::Thread(_, id)) if id == thread_id) {
            place.beside = None;
        }
    }
}
