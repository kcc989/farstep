//! Rows of a chat that are built once and kept (`rune::memo`). A chat can have thousands of messages,
//! and each key press, each new word and each second builds the window again.
//!
//! A row's version has all that the row draws and all that its buttons were made with. To check that
//! none is missing, run a flow with `RUNE_VERIFY_MEMO=panic`: it builds each kept row again too, and
//! ends at the first one that differs.

use std::fmt::{Debug, Write};
use std::hash::{Hash, Hasher};

use super::look;
use crate::app::State;
use crate::generated::tokens::{self, Palette};

/// A value of the contract in a version, by all of its fields: they have no `Hash`.
pub struct Seen<T>(pub T);

impl<T: Debug> Hash for Seen<T> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        struct To<'a, H>(&'a mut H);
        impl<H: Hasher> Write for To<'_, H> {
            fn write_str(&mut self, text: &str) -> std::fmt::Result {
                self.0.write(text.as_bytes());
                Ok(())
            }
        }
        // Writing to a hasher does not fail.
        let _ = write!(To(state), "{:?}", self.0);
        state.write_u8(0xff);
    }
}

/// The version of a row, from all that `parts` hashes.
pub fn hash_of(parts: impl FnOnce(&mut dyn Hasher)) -> u64 {
    let mut state = std::hash::DefaultHasher::new();
    parts(&mut state);
    state.finish()
}

/// What any row can draw beside its own message, as one number for all rows of a build.
pub fn look(s: &State, p: &Palette) -> u64 {
    hash_of(|mut state| {
        (p.canvas == tokens::DARK.canvas, s.right, s.all_steps, s.copied_id()).hash(&mut state);
        // Whose reactions are the person's own, where links go, and the color of their messages.
        (&s.data.person_id, Seen(&s.route), Seen(look::bubble(s, p))).hash(&mut state);
        // The clock times of the messages, when the Mac goes to another time zone.
        super::parts::clock_time(0.0).hash(&mut state);
    })
}

/// How many site icons are here: a row that shows one draws again when more come.
pub fn icons(s: &State) -> (usize, usize) {
    let ready = s.favicons.values().filter(|image| image.is_ready() && image.error().is_none());
    (s.favicons.len(), ready.count())
}
