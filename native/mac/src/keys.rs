//! What the keys do outside the controls that have the focus (`Shortcuts.ts`). The list that
//! the person sees is in `ui/shortcuts.rs`.

use rune::{Key, KeyEvent, Tx};

use crate::app::{Route, State, Voice, cancel_voice, flip_detail, stop_thread, thread_on_show};
use crate::beside::{go, keys_side, on_side};
use crate::generated::contract::ThreadState;
use crate::layer::{Layer, neighbor, open_search, take_suggestion};
use crate::model_menu::{self, Place};
use crate::thread_menu;
use crate::ui::thread::start_edit;

/// Home, for a new chat.
pub fn new_chat(s: &mut State, tx: &mut Tx) {
    if on_side(s, false, |s| s.route != Route::Home) {
        go(s, Route::Home);
    }
    // The page has the new chat, also when the keys were on the right side.
    tx.focus("composer", false);
}

/// Closes what is on top, else stops the agent.
fn escape(s: &mut State, tx: &mut Tx) -> bool {
    crate::forms::follow(s);
    if crate::repos::picker(s).is_some() {
        crate::repos::close(s);
        tx.blur();
        return true;
    }
    if s.layer.take().is_some()
        || s.chat_name.take().is_some()
        || s.own_answer.take().is_some_and(|(_, text)| !text.text.is_empty())
        || s.editing.take().is_some()
        || s.renaming.take().is_some()
        || s.thread_name.take().is_some()
        || s.share.take().is_some()
        || s.review.as_mut().is_some_and(|pane| pane.editing.take().is_some())
        || s.browser.as_mut().is_some_and(|pane| pane.open.take().is_some())
    {
        // The field that had the keys is gone.
        tx.blur();
        return true;
    }
    if s.integrations.open.take().is_some() {
        tx.blur();
        return true;
    }
    if crate::find::close(s, tx) {
        return true;
    }
    if s.under.is_some() {
        crate::window::close(s);
        tx.blur();
        return true;
    }
    if !matches!(s.voice, Voice::Idle) {
        cancel_voice(s);
        return true;
    }
    if crate::slash::close(s, tx) {
        return true;
    }
    if s.tools_open || s.usage_open {
        (s.tools_open, s.usage_open) = (false, false);
        return true;
    }
    // The field for a link in a document closes first.
    let linking = s.page.frame.as_ref().and_then(|frame| frame.document.edit.as_ref()?.link.as_ref()).is_some();
    if !linking && crate::page::leave_full(s) {
        return true;
    }
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let stops = working && thread_on_show(s).is_some();
    if stops {
        stop_thread(s);
    }
    stops
}

/// The keys that work also while the person types, on the side that has them.
pub fn first(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    crate::menu::key(s, ev, tx)
        || crate::select::key(s, ev, tx)
        || model_menu::key(s, ev, tx)
        || thread_menu::key(s, ev, tx)
        || on_side(s, keys_side(s), |s| first_here(s, ev, tx))
}

fn first_here(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let chat = thread_on_show(s).is_some() && s.layer.is_none();
    match &ev.key {
        Key::Escape => return escape(s, tx),
        Key::Command('k') => match s.layer {
            Some(Layer::Search { .. }) => s.layer = None,
            _ => open_search(s, tx),
        },
        // The menu of the person names these two keys. The settings belong to the main window.
        Key::Command(',') if s.alone.is_none() && matches!(s.layer, None | Some(Layer::User { .. })) => {
            s.layer = None;
            crate::window::open_settings(s);
        }
        Key::Command('/') if s.alone.is_none() && matches!(s.layer, None | Some(Layer::User { .. })) => {
            s.layer = None;
            if s.route == Route::Shortcuts { crate::window::close(s) } else { go(s, Route::Shortcuts) }
        }
        Key::Down if matches!(s.layer, Some(Layer::User { .. })) => tx.focus_next_in("layer", true),
        Key::Up if matches!(s.layer, Some(Layer::User { .. })) => tx.focus_previous_in("layer", true),
        Key::Command('n') if s.layer.is_none() => new_chat(s, tx),
        Key::Command('o') if ev.mods.shift && s.layer.is_none() => new_chat(s, tx),
        // With a thread beside a project's chat, the side chat is about that thread.
        Key::Command(';') if crate::side_chat::ON && s.layer.is_none() => {
            on_side(s, s.beside.is_some(), |s| crate::side_chat::toggle(s, tx));
        }
        Key::Command('f') if s.layer.is_none() && s.share.is_none() => crate::find::open(s, tx),
        Key::Command('g') if s.layer.is_none() && s.share.is_none() => crate::find::step(s, tx, ev.mods.shift),
        Key::Command('\'') if chat => flip_detail(s),
        Key::Command('\\') if chat => crate::review::toggle(s),
        Key::Command('.') if chat && !ev.mods.shift => model_menu::toggle(s, Place::Chat),
        Key::Up | Key::Down if ev.mods.alt && s.layer.is_none() => {
            let by = if ev.key == Key::Up { -1 } else { 1 };
            if let Some(route) = on_side(s, false, |s| neighbor(s, by)) {
                go(s, route);
            }
        }
        _ => return false,
    }
    true
}

/// The keys of the message box: those of its open list, else Tab and the up arrow in an
/// empty box.
pub fn in_box(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if crate::slash::key(s, ev, tx) {
        return true;
    }
    if !s.draft.text.is_empty() || ev.mods != rune::Mods::NONE {
        return false;
    }
    match ev.key {
        Key::Tab => take_suggestion(s, tx),
        Key::Up => start_edit(s, tx),
        _ => false,
    }
}

/// A number picks a row of the card that waits, when no text field has the focus.
pub fn rest(s: &mut State, ev: &KeyEvent, _: &mut Tx) -> bool {
    let Key::Text(text) = &ev.key else { return false };
    s.layer.is_none() && thread_on_show(s).is_some() && crate::ui::ask::key(s, text)
}
