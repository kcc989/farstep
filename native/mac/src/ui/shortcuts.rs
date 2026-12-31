//! Settings > Keyboard shortcuts (`Keys.ts`): the list of every key.

use rune::{El, row};

use super::flat::{page, section};
use super::parts::label;
use crate::generated::tokens::Palette;
use crate::theme::sans;

/// What the keys do, as `KEY_GROUPS` lists them.
const KEY_GROUPS: [(&str, &[(&str, &str)]); 2] = [
    (
        "Anywhere",
        &[
            ("⌘K", "Search"),
            ("⌘F", "Find text on the screen"),
            ("⌘G  ⇧⌘G", "Next or previous match"),
            ("⌘N", "New chat"),
            ("⌥↑  ⌥↓", "Previous or next chat or project"),
            ("⌘,", "Settings"),
            ("⌘/", "This list"),
            ("Esc", "Close what is on top, or stop the agent"),
        ],
    ),
    (
        "Chat",
        &[
            ("Return", "Send. An agent at work reads it after its current step"),
            ("⇧Return", "New line"),
            ("↑", "Edit the last message, in an empty box"),
            ("/", "Skills and commands"),
            ("!", "Run a command in the thread's workspace"),
            ("@", "Files, threads and connections"),
            ("⌘.", "Model"),
            ("⌘\\", "Review changes"),
            ("⌘;", "Side chat: ask about the work, and add nothing to it"),
            ("⌘'", "More or less detail of the agent's work"),
            ("Tab", "Use the suggested message, in an empty box"),
            ("1  2  3", "Pick an answer on a card that asks you"),
        ],
    ),
];

pub fn view(p: &Palette) -> El {
    page(
        "shortcuts-page",
        KEY_GROUPS.iter().map(|(title, keys)| {
            let works = |key: &str| crate::side_chat::ON || key != "⌘;";
            let rows = keys.iter().filter(move |(key, _)| works(key)).map(|(key, does)| {
                row()
                    .w_full()
                    .min_h(32.0)
                    .gap(16.0)
                    .items_center()
                    .child(label(*does, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0))
                    .child(label(*key, sans(13.0, 19.5, 500.0), p.ink3.c()))
            });
            section(p, title, None, rows)
        }),
    )
}
