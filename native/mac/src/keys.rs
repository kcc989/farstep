//! What the keys do outside the controls that have the focus (`Shortcuts.ts`).

use rune::{Key, KeyEvent, Tx};

use crate::app::{State, answer_approval, stop_thread, thread_on_show};
use crate::generated::contract::{Entry, EntryApprovalDoneDecision, ThreadState};
use crate::ui::thread::start_deny;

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

/// Esc, also while the person types: closes an open answer or edit, else stops the agent.
pub fn first(s: &mut State, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    if ev.key != Key::Escape || thread_on_show(s).is_none() {
        return false;
    }
    if s.denying.take().is_some() || s.editing.take().is_some() {
        return true;
    }
    if s.tools_open || s.usage_open {
        (s.tools_open, s.usage_open) = (false, false);
        return true;
    }
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    if working {
        stop_thread(s);
    }
    working
}

/// 1, 2 and 3 answer the open question, when no text field has the focus.
pub fn rest(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Key::Text(text) = &ev.key else { return false };
    let Some(id) = open_approval(s).filter(|_| s.denying.is_none()) else { return false };
    match text.as_str() {
        "1" => answer_approval(s, &id, EntryApprovalDoneDecision::Once),
        "2" => answer_approval(s, &id, EntryApprovalDoneDecision::Always),
        "3" => start_deny(s, tx, &id),
        _ => return false,
    }
    true
}
