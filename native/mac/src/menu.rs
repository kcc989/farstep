//! The menus of the app, in place of the system's. Rune hands every pop-up menu to `opened`: those
//! of `Tx::popup_menu`, and its own on a text field, a selection and a link. `ui/menu.rs` draws it,
//! and the answer goes back through `Tx::resolve_popup_menu`, which runs the menu's callback.

use rune::{Key, KeyEvent, PopupEntry, PopupItem, PopupMenu, PopupMenuRequest, Tx};

use crate::app::State;

/// The id of an item that is a text over the rows, such as what a delete does. It is not a row.
pub const WARN: &str = "warn";

/// The open menu. It belongs to the app, not to one of its two sides.
pub struct Menu {
    pub request: PopupMenuRequest,
    /// The id of the row that is lit.
    pub mark: Option<String>,
}

/// A row, and whether a line stands over it.
pub struct Row<'a> {
    pub item: &'a PopupItem,
    pub first: bool,
}

/// Rune asks for a menu.
pub fn opened(s: &mut State, request: PopupMenuRequest, _: &mut Tx) {
    s.menu = Some(Menu { request, mark: None });
}

/// The menu on show. Rune closes one itself when the window loses the focus or its button goes.
pub fn on_show(s: &State) -> Option<&Menu> {
    s.menu.as_ref().filter(|menu| menu.request.is_open())
}

/// The rows of a menu. Those of a submenu stand in the same list, between lines.
pub fn rows(menu: &PopupMenu) -> Vec<Row<'_>> {
    fn add<'a>(menu: &'a PopupMenu, rows: &mut Vec<Row<'a>>, line: &mut bool) {
        for entry in menu.entries() {
            match entry {
                PopupEntry::Item(item) => {
                    let first = std::mem::take(line) && !rows.is_empty();
                    rows.push(Row { item, first });
                }
                PopupEntry::Submenu { menu, enabled: true, .. } => {
                    *line = true;
                    add(menu, rows, line);
                    *line = true;
                }
                PopupEntry::Separator => *line = true,
                _ => {}
            }
        }
    }
    let mut rows = Vec::new();
    add(menu, &mut rows, &mut false);
    rows
}

/// A menu of signs alone, such as the emoji to react with, is one line of them (`.msg-reactions`).
pub fn is_strip(rows: &[Row]) -> bool {
    !rows.iter().any(|row| row.item.title().contains(char::is_alphanumeric))
}

/// The key of a row, for the scroll to it and for the scripts.
pub fn row_key(id: &str) -> String {
    format!("menu-{id}")
}

/// The keys while the menu is open: it takes them all, apart from those of the app's commands.
pub fn key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = s.menu.as_mut().filter(|menu| menu.request.is_open()) else { return false };
    let rows = rows(menu.request.menu());
    let strip = is_strip(&rows);
    let items: Vec<&PopupItem> = rows.iter().map(|row| row.item).filter(|item| item.is_enabled()).collect();
    let count = items.len();
    let at = menu.mark.as_ref().and_then(|id| items.iter().position(|item| item.id() == id));
    let next = match &ev.key {
        Key::Command(_) => {
            tx.resolve_popup_menu(None);
            return false;
        }
        Key::Escape => {
            tx.resolve_popup_menu(None);
            return true;
        }
        Key::Enter => {
            if let Some(at) = at {
                tx.resolve_popup_menu(Some(items[at].id()));
            }
            return true;
        }
        Key::Text(text) if text == " " => {
            if let Some(at) = at {
                tx.resolve_popup_menu(Some(items[at].id()));
            }
            return true;
        }
        _ if count == 0 => return true,
        Key::Down => at.map_or(0, |at| (at + 1) % count),
        Key::Up => at.map_or(count - 1, |at| (at + count - 1) % count),
        Key::Right if strip => at.map_or(0, |at| (at + 1) % count),
        Key::Left if strip => at.map_or(count - 1, |at| (at + count - 1) % count),
        Key::Home => 0,
        Key::End => count - 1,
        // A letter goes to the next row that starts with it.
        Key::Text(text) => {
            let (start, letter) = (at.map_or(0, |at| at + 1), text.to_lowercase());
            let starts = |at: &usize| items[*at].title().to_lowercase().starts_with(&letter);
            match (0..count).map(|step| (start + step) % count).find(starts) {
                Some(at) => at,
                None => return true,
            }
        }
        _ => return true,
    };
    let id = items[next].id().to_owned();
    tx.scroll_into_view(row_key(&id));
    menu.mark = Some(id);
    true
}
