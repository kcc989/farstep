//! When a text on show that depends on the clock says something else. The lists are read again and
//! again, mostly with no news, and then the window is drawn again only for such a text.

use std::cell::Cell;

use crate::app::State;

thread_local! {
    static NEXT: Cell<f64> = const { Cell::new(f64::INFINITY) };
}

/// The longest time without a new picture, in milliseconds, for what does not call `until`.
const LONGEST: f64 = 60_000.0;

/// What is drawn now is right until `at`, in milliseconds since the epoch.
pub fn until(at: f64) {
    NEXT.set(NEXT.get().min(at));
}

/// Around a build of the whole window.
pub fn watch<T>(s: &State, build: impl FnOnce() -> T) -> T {
    NEXT.set(f64::INFINITY);
    let built = build();
    s.right_until.set(NEXT.get());
    built
}

/// Whether what is on show can say something old at `now`.
pub fn is_old(s: &State, now: f64) -> bool {
    now >= s.right_until.get() || now - s.now >= LONGEST
}
