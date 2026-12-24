//! What the keys do outside the controls that have the focus (`Shortcuts.ts`). The list that
//! the person sees is in `ui/layer.rs`.

use rune::{Key, KeyEvent, Tx};

use crate::app::{Route, State, Voice, answer_approval, cancel_voice, flip_detail, stop_thread, thread_on_show};
use crate::beside::{go, keys_side, on_side};
use crate::generated::contract::{Entry, EntryApprovalDoneDecision, ThreadState};
use crate::layer::{Layer, neighbor, open_aside, open_search, take_suggestion};
use crate::model_menu::{self, Place};
use crate::ui::thread::{start_deny, start_edit};

/// The oldest question in the thread on show that has no answer yet.
fn open_approval(s: &State) -> Option<String> {
    thread_on_show(s)?;
    let answered = |id: &str| {
        s.data.entries.iter().any(|entry| matches!(entry, Entry::ApprovalDone { approval_id, .. } if approval_id == id))
    };
    s.data.entries.iter().find_map(|entry| match entry {
        Entry::Approval { approval_id, .. } if !answered(approval_id) => Some(approval_id.clone()),
        _ => None,
    })
}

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
    if crate::repos::picker(s).is_some() {
        crate::repos::close(s);
        tx.blur();
        return true;
    }
    if s.layer.take().is_some()
        || s.chat_name.take().is_some()
        || s.denying.take().is_some()
        || s.editing.take().is_some()
        || s.renaming.take().is_some()
        || s.share.take().is_some()
        || s.review.as_mut().is_some_and(|pane| pane.editing.take().is_some())
    {
        // The field that had the keys is gone.
        tx.blur();
        return true;
    }
    if s.integrations.open.take().is_some() {
        tx.blur();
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
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let stops = working && thread_on_show(s).is_some();
    if stops {
        stop_thread(s);
    }
    stops
}

/// The keys that work also while the person types, on the side that has them.
pub fn first(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    crate::select::key(s, ev, tx) || model_menu::key(s, ev, tx) || on_side(s, keys_side(s), |s| first_here(s, ev, tx))
}

fn first_here(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let chat = thread_on_show(s).is_some() && s.layer.is_none();
    match &ev.key {
        Key::Escape => return escape(s, tx),
        Key::Command('k') => match s.layer {
            Some(Layer::Search { .. }) => s.layer = None,
            _ => open_search(s, tx),
        },
        Key::Command('/') => s.layer = if s.layer == Some(Layer::Keys) { None } else { Some(Layer::Keys) },
        // The menu of the person names this key.
        Key::Command(',') if matches!(s.layer, None | Some(Layer::User { .. })) => {
            s.layer = None;
            crate::window::open_settings(s);
        }
        Key::Down if matches!(s.layer, Some(Layer::User { .. })) => tx.focus_next_in("layer", true),
        Key::Up if matches!(s.layer, Some(Layer::User { .. })) => tx.focus_previous_in("layer", true),
        Key::Command('n') if s.layer.is_none() => new_chat(s, tx),
        Key::Command('o') if ev.mods.shift && s.layer.is_none() => new_chat(s, tx),
        Key::Command(';') => match s.layer {
            Some(Layer::Aside { .. }) => s.layer = None,
            _ => open_aside(s, tx),
        },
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

/// 1, 2 and 3 answer the open question, when no text field has the focus.
pub fn rest(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Key::Text(text) = &ev.key else { return false };
    let free = s.denying.is_none() && s.layer.is_none();
    let Some(id) = open_approval(s).filter(|_| free) else { return false };
    // A plan, or a tool that is always asked about, has no "allow in this chat".
    let no_always = s.data.entries.iter().any(|entry| {
        matches!(entry, Entry::Approval { approval_id, tool, .. } if *approval_id == id && !crate::ui::thread::has_always(tool))
    });
    match text.as_str() {
        "2" if no_always => return false,
        "1" => answer_approval(s, &id, EntryApprovalDoneDecision::Once),
        "2" => answer_approval(s, &id, EntryApprovalDoneDecision::Always),
        "3" => start_deny(s, tx, &id),
        _ => return false,
    }
    true
}
