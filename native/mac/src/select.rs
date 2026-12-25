//! The menu of a select field (`Dropdown.ts`), drawn in the app in place of the system's popup: a
//! check on the current choice, and one light for the pointer and the keys. `ui/select.rs` draws it.

use rune::{Key, KeyEvent, Tx};

use crate::app::State;
use crate::beside::on_side;

/// What the menu lists.
#[derive(Default)]
pub struct Options {
    /// The id and the name of each row.
    pub items: Vec<(String, String)>,
    /// The id of the current one. One that is not in the list has no check.
    pub selected: String,
}

impl Options {
    pub fn new<I: Into<String>, N: Into<String>>(
        items: impl IntoIterator<Item = (I, N)>,
        selected: impl Into<String>,
    ) -> Self {
        let items = items.into_iter().map(|(id, name)| (id.into(), name.into())).collect();
        Self { items, selected: selected.into() }
    }

    fn current(&self) -> Option<usize> {
        self.items.iter().position(|(id, _)| *id == self.selected)
    }
}

type Pick = Box<dyn FnOnce(&mut State, &str)>;

/// The open menu.
pub struct Menu {
    /// The key of the field it opens on.
    pub anchor: String,
    pub options: Options,
    /// The row that is lit.
    pub mark: Option<usize>,
    /// The side of the app that it belongs to (`beside.rs`).
    right: bool,
    pick: Pick,
}

/// Opens the menu on the field `anchor`, or closes it when it is open there.
pub fn open(
    s: &mut State,
    tx: &mut Tx,
    anchor: impl Into<String>,
    options: Options,
    pick: impl FnOnce(&mut State, &str) + 'static,
) {
    let anchor = anchor.into();
    if s.select.take().is_some_and(|menu| menu.anchor == anchor) {
        return;
    }
    (s.model_menu, s.thread_menu) = (None, None);
    let mark = options.current();
    if let Some(at) = mark {
        tx.scroll_into_view(row_key(at));
    }
    s.select = Some(Menu { anchor, options, mark, right: s.right, pick: Box::new(pick) });
}

/// A press on a row, or Return. The current choice again changes nothing.
pub fn pick(s: &mut State, at: usize) {
    let Some(Menu { options, right, pick, .. }) = s.select.take() else { return };
    let Some((id, _)) = options.items.get(at) else { return };
    if *id != options.selected {
        on_side(s, right, |s| pick(s, id));
    }
}

/// The key of a row, for the scroll to it.
pub fn row_key(at: usize) -> String {
    format!("select-row-{at}")
}

/// The keys while the menu is open: it takes them all, apart from those of the app's commands.
pub fn key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = &mut s.select else { return false };
    let count = menu.options.items.len();
    let next = match &ev.key {
        Key::Command(_) => {
            s.select = None;
            return false;
        }
        Key::Escape => {
            s.select = None;
            return true;
        }
        Key::Enter => {
            if let Some(at) = menu.mark {
                pick(s, at);
            }
            return true;
        }
        Key::Down => menu.mark.map_or(0, |at| (at + 1).min(count.saturating_sub(1))),
        Key::Up => menu.mark.map_or(count.saturating_sub(1), |at| at.saturating_sub(1)),
        Key::Home => 0,
        Key::End => count.saturating_sub(1),
        // A letter goes to the next name that starts with it.
        Key::Text(text) => {
            let (start, letter) = (menu.mark.map_or(0, |at| at + 1), text.to_lowercase());
            let starts = |at: &usize| menu.options.items[*at].1.to_lowercase().starts_with(&letter);
            match (0..count).map(|step| (start + step) % count).find(starts) {
                Some(at) => at,
                None => return true,
            }
        }
        _ => return true,
    };
    menu.mark = Some(next);
    tx.scroll_into_view(row_key(next));
    true
}

#[cfg(test)]
mod tests {
    use super::{Menu, Options, pick};
    use crate::app::State;

    fn opened(selected: &str) -> State {
        let options = Options::new([("a", "First"), ("b", "Second")], selected);
        let pick = Box::new(|s: &mut State, id: &str| s.set_draft(id.to_owned()));
        let menu = Menu { anchor: "field".into(), options, mark: None, right: false, pick };
        State { select: Some(menu), ..State::default() }
    }

    #[test]
    fn only_a_new_choice_is_picked() {
        let mut s = opened("a");
        pick(&mut s, 1);
        assert_eq!((s.draft.text.as_str(), s.select.is_none()), ("b", true));

        let mut s = opened("a");
        pick(&mut s, 0);
        assert_eq!((s.draft.text.as_str(), s.select.is_none()), ("", true));
    }
}
