//! The messages on show, with what the app looks for in all of them on each poll. A chat can have
//! thousands, and most polls bring nothing new.

use std::collections::BTreeMap;
use std::ops::{Deref, DerefMut};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::card::Card;
use crate::generated::contract::Entry;

/// A list of entries. Each change of it through `DerefMut` drops the facts, so they are never old.
#[derive(Debug, Default, Clone)]
pub struct Entries {
    list: Vec<Entry>,
    stamp: u64,
    facts: OnceLock<Facts>,
}

/// What is found in the entries once, and kept until they change.
#[derive(Debug, Default, Clone)]
pub struct Facts {
    /// The cards on show: the id of each one's block, the card as the agent's tool read it, when,
    /// and the input of that call.
    pub cards: Vec<(String, Card, f64, String)>,
    /// The MCP Apps, by app id.
    pub apps: Vec<String>,
    /// The newest card of a page.
    pub artifact: Option<String>,
    /// How many comments on documents the agents answered.
    pub answers: usize,
    /// The newest change to how agents work, by its scope.
    pub edits: BTreeMap<String, String>,
}

impl Entries {
    pub fn facts(&self) -> &Facts {
        self.facts.get_or_init(|| crate::ui::facts_of(&self.list))
    }

    /// Another number after each change that the facts can depend on. No two lists have the same,
    /// but for a copy and the empty one.
    pub fn stamp(&self) -> u64 {
        self.stamp
    }

    /// The list, to write more of the answer in progress: no fact is about that text, and it comes
    /// many times a second.
    pub fn for_draft(&mut self) -> &mut Vec<Entry> {
        &mut self.list
    }
}

impl From<Vec<Entry>> for Entries {
    fn from(list: Vec<Entry>) -> Self {
        let mut all = Self::default();
        *all = list;
        all
    }
}

impl Deref for Entries {
    type Target = Vec<Entry>;

    fn deref(&self) -> &Vec<Entry> {
        &self.list
    }
}

impl DerefMut for Entries {
    fn deref_mut(&mut self) -> &mut Vec<Entry> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        self.stamp = NEXT.fetch_add(1, Ordering::Relaxed);
        self.facts.take();
        &mut self.list
    }
}

#[cfg(test)]
mod tests {
    use super::Entries;

    #[test]
    fn a_change_drops_what_was_found() {
        let app = |id: &str| {
            serde_json::from_value(serde_json::json!({
                "_tag": "McpApp", "id": id, "at": 1, "appId": id, "callId": id, "server": "s", "tool": "t",
            }))
            .unwrap()
        };
        let mut all = Entries::from(vec![app("1")]);
        let before = all.stamp();
        assert_eq!(all.facts().apps, ["1"]);
        all.push(app("2"));
        assert_eq!(all.facts().apps, ["1", "2"]);
        assert_ne!(all.stamp(), before);
    }
}
