//! Pages that explain a change (`Explain.ts`): their line on the change's card and in the review
//! pane.

use rune::{El, col, el, row};

use super::parts::{icon, label, quiet_button};
use crate::app::State;
use crate::explain::{self, Target};
use crate::generated::contract::{Explanation, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

fn note(text: &str, danger: bool, p: &Palette) -> El {
    label(text, sans(tokens::TYPE_META, 18.125, 400.0), if danger { p.danger.c() } else { p.ink2.c() }).wrap()
}

/// `.explanation`: the page of one change, or the button that asks for it.
fn line(s: &State, p: &Palette, thread: &ThreadSummary, target: &Target, place: &str) -> Option<El> {
    let item: Option<&Explanation> =
        s.data.explanations.iter().find(|item| target.repository.as_deref().is_none_or(|own| own == item.repository));
    let repository = target.repository.as_deref();
    let page = item.and_then(|item| item.page.as_ref());
    if page.is_none() && !(target.open && s.data.loaded) {
        return None;
    }
    let old = page.zip(target.head.as_ref()).filter(|(page, head)| page.head != **head).map(|(page, _)| page);
    let small = sans(tokens::TYPE_META, 18.75, 500.0);
    let words = if page.is_some() { "Open the explanation" } else { "Explanation" };
    let words = repository.map_or_else(|| words.to_owned(), |name| format!("{words}: {name}"));
    let key = format!("{place}-{}", repository.unwrap_or_default());
    let mut name = row().child(label(words, small, p.ink2.c()).truncate());
    if let Some(page) = page {
        let id = page.artifact_id.clone();
        name = name.key(format!("explanation-{key}")).on_press(move |s: &mut State| explain::open(s, id.clone()));
    }
    let ask = (target.open && (page.is_none() || old.is_some())).then(|| {
        let (thread_id, repository) = (thread.id.clone(), target.repository.clone());
        let ask = quiet_button(p, if old.is_some() { "Update" } else { "Explain this change" })
            .h(28.0)
            .mr(-12.0)
            .key(format!("explain-{key}"))
            .help("Ask this thread for an artifact that explains the change");
        if s.explain.busy {
            ask.opacity(0.45)
        } else {
            ask.on_press(move |s: &mut State| explain::ask(s, thread_id.clone(), repository.clone()))
        }
    });
    let says = old.map(|page| {
        let commit: String = page.head.chars().take(7).collect();
        format!("The artifact is about the older commit {commit}.")
    });
    let head = row()
        .w_full()
        .gap(6.0)
        .items_center()
        .child(icon(&icons::ARTIFACT, 13.0, p.ink2.c()))
        .child(name.shrink().min_w(0.0))
        .child(el().grow(1.0))
        .children(ask);
    Some(col().w_full().gap(4.0).child(head).children(says.map(|text| note(&text, false, p))))
}

/// The lines of a thread's changes; with `only`, that of one repository. `place` is part of the
/// keys, as the card and the review pane can both be on show.
pub fn lines(s: &State, p: &Palette, thread: &ThreadSummary, only: Option<&str>, place: &str) -> Option<El> {
    let targets = explain::targets(thread);
    let shown = targets
        .iter()
        .filter(|target| only.is_none() || target.repository.as_deref().is_none_or(|own| Some(own) == only));
    let lines: Vec<El> = shown.filter_map(|target| line(s, p, thread, target, place)).collect();
    if lines.is_empty() {
        return None;
    }
    let notice = s.explain.notice.as_ref().map(|text| note(text, true, p));
    Some(col().w_full().gap(6.0).children(lines).children(notice))
}

/// `lines` as a part of the card of the change to `repository`.
pub fn on_card(s: &State, p: &Palette, thread: &ThreadSummary, repository: &str) -> Option<El> {
    let lines = lines(s, p, thread, Some(repository), "card")?;
    Some(el().w_full().pt(10.0).border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout().child(lines))
}
