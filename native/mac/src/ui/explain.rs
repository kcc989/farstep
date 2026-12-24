//! Pages that explain a change (`Explain.ts`): their line on the change's card and in the review
//! pane, and their setting.

use rune::{El, Tx, col, el, row};

use super::controls::switch;
use super::general::select_box;
use super::parts::{icon, label, link, model_options_or, quiet_button, setting_head, spinner};
use crate::app::{Route, State, model_name};
use crate::explain::{self, Stand, Target};
use crate::generated::contract::{Explanation, ModelChoice, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

const SMALL_MODEL: &str = "A small model of the threads' account";

fn note(text: &str, danger: bool, p: &Palette) -> El {
    label(text, sans(tokens::TYPE_META, 18.125, 400.0), if danger { p.danger.c() } else { p.ink2.c() }).wrap()
}

/// `.explanation`: the page of one change, or the button that asks for it.
fn line(s: &State, p: &Palette, thread: &ThreadSummary, target: &Target, place: &str) -> Option<El> {
    let item: Option<&Explanation> =
        s.data.explanations.iter().find(|item| target.repository.as_deref().is_none_or(|own| own == item.repository));
    let repository = target.repository.as_deref();
    let stand = explain::stand(item, target.head.as_deref(), s.now);
    let page = item.and_then(|item| item.page.as_ref());
    if page.is_none() && !target.open {
        return None;
    }
    let small = sans(tokens::TYPE_META, 18.75, 500.0);
    let words = if page.is_some() { "Open the explanation" } else { "Explanation" };
    let words = repository.map_or_else(|| words.to_owned(), |name| format!("{words}: {name}"));
    let key = format!("{place}-{}", repository.unwrap_or_default());
    let name = row().child(label(words, small, p.ink2.c()).truncate());
    let name = match item {
        Some(item) => link(name, Route::Thread(thread.project_id.clone(), item.guide_id.clone()))
            .key(format!("explanation-{key}"))
            .help("Open the page, and ask about the change"),
        None => name,
    };
    let runs = |text: &str| Some(label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
    let ask = |text: &str| {
        target.open.then(|| {
            let (thread_id, repository) = (thread.id.clone(), target.repository.clone());
            let ask = quiet_button(p, text)
                .h(28.0)
                .mr(-12.0)
                .key(format!("explain-{key}"))
                .help("An agent reads the newest commit and makes a page that explains it");
            if s.explain.busy {
                ask.opacity(0.45)
            } else {
                ask.on_press(move |s: &mut State| explain::ask(s, thread_id.clone(), repository.clone()))
            }
        })
    };
    let side = match &stand {
        Stand::Running(false) => runs("Making the page"),
        Stand::Running(true) => runs("Making a new page"),
        Stand::Ready => None,
        Stand::None => ask("Explain this change"),
        Stand::Old(_) => ask("Update"),
        Stand::Failed(_) => ask("Try again"),
    };
    let glyph = match stand {
        Stand::Running(_) => spinner(13.0, p, p.ink2.c()),
        _ => icon(&icons::ARTIFACT, 13.0, p.ink2.c()),
    };
    let says = match stand {
        Stand::Old(commit) => Some(format!("The page is about the older commit {commit}.")),
        Stand::Failed(problem) => Some(problem),
        _ => None,
    };
    let head = row()
        .w_full()
        .gap(6.0)
        .items_center()
        .child(glyph)
        .child(name.shrink().min_w(0.0))
        .child(el().grow(1.0))
        .children(side);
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

/// `lines` as a part of the change's card.
pub fn on_card(s: &State, p: &Palette, thread: &ThreadSummary) -> Option<El> {
    let lines = lines(s, p, thread, None, "card")?;
    Some(el().w_full().pt(10.0).border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout().child(lines))
}

/// `ExplainSetting`.
pub fn setting(s: &State, p: &Palette) -> Option<El> {
    let now = s.data.explain_settings.as_ref()?;
    let model = now.model.as_ref().map_or_else(|| SMALL_MODEL.to_owned(), |choice| model_name(&choice.model));
    let head = row()
        .w_full()
        .gap(16.0)
        .items_center()
        .child(
            setting_head(
                p,
                "Explain large changes",
                "When a thread finishes a change of 500 lines or more in at least 4 files, an agent makes an \
                 interactive page that explains it. You can ask for a page of any change on its card.",
            )
            .flex_basis(0.0),
        )
        .child(switch(p, now.auto).key("explain-on").help("Explain large changes").on_press(explain::toggle));
    let pick = row()
        .w_full()
        .gap(10.0)
        .items_center()
        .child(label("Model", sans(13.0, 19.5, 400.0), p.ink2.c()))
        .child(el().w(340.0).child(select_box(p, &model).key("explain-model").on_press(pick_model)));
    let notice = s.explain.notice.as_ref().map(|text| note(text, true, p));
    Some(col().w_full().gap(12.0).child(head).child(pick).children(notice))
}

fn pick_model(s: &mut State, tx: &mut Tx) {
    let own = s.data.explain_settings.as_ref().and_then(|now| now.model.clone());
    crate::select::open(
        s,
        tx,
        "explain-model",
        model_options_or(s, own.as_ref(), SMALL_MODEL),
        |s: &mut State, picked| {
            let model = picked
                .split_once('|')
                .map(|(credential_id, model)| ModelChoice { credential_id: credential_id.into(), model: model.into() });
            explain::set_model(s, model);
        },
    );
}
