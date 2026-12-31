//! A line from Farstep, or the card of an error (`noticeLine` and `faultCard` in `ThreadPage.ts`).

use super::parts::Words as _;
use rune::{El, col, row};

use super::merging::waits_while;
use super::parts::{button, icon, label};
use super::steps::{chevron, code, toggle};
use crate::app::{State, go_on_in_copy, try_again};
use crate::generated::contract::{AgentEditRef, Entry, Fault};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::model_menu::{Place, is_open, other_models, toggle as toggle_models};
use crate::theme::sans;

/// What a Notice entry says, and how many times in a row Farstep said it.
#[derive(Clone, Copy)]
pub struct Notice<'a> {
    pub text: &'a str,
    pub edit: Option<&'a AgentEditRef>,
    pub fault: Option<&'a Fault>,
    pub times: usize,
}

impl<'a> Notice<'a> {
    /// Counts `text` in when it only repeats this notice (`saysAgain`).
    pub fn repeats(&mut self, text: &str, edit: Option<&AgentEditRef>, fault: Option<&Fault>) -> bool {
        let detail = |fault: Option<&'_ Fault>| fault.and_then(|fault| fault.detail.clone());
        let same = self.text == text && self.edit.is_none() && edit.is_none() && detail(self.fault) == detail(fault);
        self.times += usize::from(same);
        same
    }
}

/// The turn fails again here, but not in a copy of the chat.
fn copies(fault: &Fault) -> bool {
    fault.copy == Some(true)
}

/// Whether the chat ends with an error that it can go on from (`endsWithFault`).
pub fn ends_with_fault(entries: &[Entry]) -> bool {
    let last = entries.iter().rev().find(|entry| !matches!(entry, Entry::StateChanged { .. }));
    matches!(last, Some(Entry::Notice { fault: Some(fault), .. }) if fault.retry || copies(fault))
}

/// `id` keys the row. `last`: nothing came after it and the thread does not work, so a failed
/// turn can run again.
pub fn view(s: &State, p: &Palette, id: &str, notice: Notice<'_>, last: bool) -> El {
    if let Some(edit) = notice.edit {
        return super::edits::card(s, p, edit, notice.text);
    }
    let times = if notice.times > 1 { format!(" · {} times", notice.times) } else { String::new() };
    let Some(fault) = notice.fault else {
        let style = sans(tokens::TYPE_META, tokens::TYPE_META * 1.5, 400.0);
        let text = if notice.times > 1 { notice.text.trim_end_matches('.') } else { notice.text };
        return label(format!("{text}{times}"), style, p.ink3.c()).wraps().w_full().selectable(true);
    };
    let hint = sans(14.0, 21.0, 400.0);
    let said = match fault.resets_at {
        Some(at) => format!("It resets at {}. {}", super::merging::clock_of(at.0), fault.hint),
        None => fault.hint.clone(),
    };
    let key = format!("fault-{id}");
    let open = s.step_open(&key);
    let details = fault.detail.as_ref().map(|detail| {
        let head = row()
            .pt(6.0)
            .gap(4.0)
            .items_center()
            .child(label("Details", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
            .child(chevron(p, open))
            .key(key.clone())
            .on_press(toggle(key.clone()));
        col().w_full().items_start().child(head).children(open.then(|| col().w_full().pt(8.0).child(code(p, detail))))
    });
    let again = if !last {
        None
    } else if copies(fault) {
        let copy = button(p, if s.copying_chat { "Making a copy" } else { "Go on in a copy" }, false, 32.0);
        Some(waits_while(s.copying_chat, copy).key(format!("copy-{id}")).on_press(go_on_in_copy))
    } else {
        fault.retry.then(|| super::failed::again_button(p, format!("again-{id}"), try_again))
    };
    let offers = again.is_some() && fault.other_model == Some(true) && !other_models(s).is_empty();
    // With one button it stands at the right of the words, with two they stand under them.
    let (under, beside) = if offers { (again, None) } else { (None, again) };
    let actions = under.map(|again| {
        let other = button(p, "Continue with another model", false, 32.0)
            .gap(6.0)
            .child(icon(&icons::CHEVRON_DOWN_W22, 12.0, p.ink.c()))
            .key(s.at("fault-model"))
            .expanded(is_open(s, Place::Fault))
            .on_press(|s: &mut State| toggle_models(s, Place::Fault));
        row().pt(12.0).gap(8.0).child(other).child(again)
    });
    let body = col()
        .child(label(format!("{}{times}", fault.title), sans(14.0, 21.0, 500.0), p.ink.c()).wraps().w_full())
        .child(label(said, hint, p.ink2.c()).wraps().w_full().selectable(true))
        .children(details)
        .children(actions);
    super::failed::frame(p, body, beside)
}
