//! Settings > Account > Models (`Models.ts`): the one list of models that every picker offers,
//! in the owner's order. Each change saves the whole list.

use rune::{El, col, el, row, text_input};

use super::parts::{
    button, icon_button, label, link, list_box, page_head, quiet_button, segmented, setting_head, settings_page,
};
use super::settings::logo;
use crate::app::{Route, State, model_name};
use crate::generated::contract::{ClaudeChats, Provider};
use crate::generated::icons;
use crate::generated::tokens::Palette;
use crate::models::{self, FRONT, Listed};
use crate::theme::{mono, sans};

/// Most search results shown at once; typing narrows them.
const RESULT_LIMIT: usize = 60;

/// `.model-row .logo-tile`: the provider's logo on a small white tile.
fn small_logo(provider: Provider) -> El {
    el().size(28.0, 28.0)
        .center()
        .radius(7.0)
        .fill(rune::Color::srgb(0xffffff))
        .border(1.0, rune::Color::srgb(0x000000).alpha(0.08))
        .child(rune::icon(logo(provider), 16.0))
}

/// `.set-row` with a logo and a name; the caller adds what goes at the right.
fn line(p: &Palette, provider: Provider, name: &str) -> El {
    row()
        .w_full()
        .h(52.0)
        .pl(16.0)
        .pr(12.0)
        .gap(12.0)
        .items_center()
        .child(small_logo(provider))
        .child(label(name, sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).truncate())
}

fn model_row(s: &State, p: &Palette, list: &[Listed], index: usize) -> Option<El> {
    let item = &list[index];
    let run = item.runs.iter().find(|run| models::connected(s, run.provider)).or(item.runs.first())?;
    let name = model_name(&run.model);
    let mover = |glyph, word: &str, to: Option<&Listed>| {
        let control = icon_button(p, glyph).key(format!("{word}-{}", item.key));
        match to {
            Some(to) => {
                let (key, to) = (item.key.clone(), to.key.clone());
                control.help(format!("Move {name} {word}")).on_press(move |s: &mut State| models::move_to(s, &key, &to))
            }
            None => control.opacity(0.35),
        }
    };
    let before = index.checked_sub(1).and_then(|at| list.get(at));
    let key = item.key.clone();
    let limit = models::limit_of(s, item).map(|text| label(text, sans(13.0, 19.5, 400.0), p.ink3.c()));
    let controls = row()
        .gap(2.0)
        .child(mover(&icons::CHEVRON_UP, "up", before))
        .child(mover(&icons::CHEVRON_DOWN, "down", list.get(index + 1)))
        .child(
            icon_button(p, &icons::CLOSE)
                .key(format!("remove-{key}"))
                .help(format!("Remove {name}"))
                .on_press(move |s: &mut State| models::remove(s, &key)),
        );
    Some(line(p, run.provider, &name).children(limit).child(controls))
}

/// Add model: one search over the lists of all connected providers.
fn search(s: &State, p: &Palette, draft: &rune::TextEdit) -> El {
    let found = models::search(s);
    let first = found.results.first().cloned();
    let field = text_input(draft, sans(14.0, 21.0, 400.0))
        .key("model-draft")
        .label("Search models")
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(38.0)
        .py(8.0)
        .px(12.0)
        .radius(10.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .placeholder("Search all your providers, or type a model id", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| s.models.adding.get_or_insert_with(|| rune::TextEdit::new("")))
        .on_submit(move |s: &mut State, _| {
            if let Some(item) = &first {
                models::add(s, item);
            }
        });
    let done = button(p, "Done", false, 36.0).key("models-done").on_press(|s: &mut State| s.models.adding = None);
    let refresh = quiet_button(p, if s.models.reading > 0 { "Refreshing" } else { "Refresh" })
        .key("models-refresh")
        .on_press(|s: &mut State| models::read_lists(s, true));
    let count = found.results.len();
    let status =
        if count > RESULT_LIMIT { format!("Showing {RESULT_LIMIT} of {count}. Type to narrow.") } else { found.status };
    let rows: Vec<El> = found
        .results
        .into_iter()
        .take(RESULT_LIMIT)
        .filter_map(|item| {
            let run = item.runs.first()?;
            Some(
                line(p, run.provider, &model_name(&run.model))
                    .child(label(run.model.clone(), mono(12.5, 18.75, 400.0), p.ink3.c()))
                    .child(
                        button(p, "Add", false, 32.0)
                            .key(format!("add-{}", item.key))
                            .on_press(move |s: &mut State| models::add(s, &item)),
                    ),
            )
        })
        .collect();
    let results = (!rows.is_empty()).then(|| {
        col()
            .key("model-results")
            .w_full()
            .max_h(320.0)
            .scroll(rune::ScrollSpec { stick_bottom: false })
            .child(list_box(p, rows))
    });
    col()
        .w_full()
        .gap(8.0)
        .child(row().w_full().gap(8.0).items_center().child(field).child(done))
        .child(
            row()
                .w_full()
                .gap(12.0)
                .items_center()
                .child(label(status, sans(12.5, 18.75, 400.0), p.ink3.c()).wrap().grow(1.0).min_w(0.0))
                .child(refresh),
        )
        .children(results)
}

/// Only shown with both Claude sign-ins: the one place where the difference costs money.
fn claude_chats(s: &State, p: &Palette) -> Option<El> {
    let both = models::connected(s, Provider::ClaudeSubscription) && models::connected(s, Provider::AnthropicKey);
    let settings = s.data.model_settings.as_ref().filter(|_| both)?;
    let chats = settings.claude_chats.flatten().unwrap_or(ClaudeChats::Key);
    let sub = match chats {
        ClaudeChats::Key => "Chats answer faster and use API credits. Threads that work on code use your subscription.",
        ClaudeChats::Subscription => {
            "Claude always uses your subscription, with no API credits. Chats take longer to start."
        }
    };
    let choices = [(ClaudeChats::Key, "API key"), (ClaudeChats::Subscription, "Subscription")];
    Some(row().w_full().gap(12.0).items_center().child(setting_head(p, "Claude in chats", sub)).child(segmented(
        p,
        &choices,
        chats,
        models::pick_claude_chats,
    )))
}

pub fn view(s: &State, p: &Palette) -> El {
    let quiet = |text: &str| label(text, sans(13.5, 20.25, 400.0), p.ink3.c());
    let loaded = s.data.model_settings.is_some();
    let none = s.data.credentials.is_empty();
    let add = (loaded && !none && s.models.adding.is_none())
        .then(|| button(p, "Add model", false, 36.0).key("add-model").on_press(models::open_search));
    let mut children = vec![page_head(p, "Models", "Your list, in the order that every model menu shows it.", add)];
    if let Some(notice) = &s.models.notice {
        children.push(label(notice, sans(14.0, 21.0, 400.0), p.danger.c()));
    }
    if let Some(draft) = &s.models.adding {
        children.push(search(s, p, draft));
    }
    let list = models::visible(s);
    if !loaded {
        children.push(quiet(if s.data.loaded { "Could not load your models." } else { "Loading your models" }));
    } else if none {
        children.push(row().child(link(button(p, "Connect a provider", false, 36.0), Route::Settings)));
    } else if list.is_empty() {
        children.push(quiet("Your list is empty. Add a model to use one."));
    } else {
        let mut rows: Vec<El> = Vec::new();
        for index in 0..list.len() {
            if index == FRONT {
                rows.push(row().w_full().pt(14.0).px(16.0).pb(6.0).child(label(
                    "Under More models",
                    sans(12.0, 18.0, 500.0),
                    p.ink3.c(),
                )));
            }
            rows.extend(model_row(s, p, &list, index));
        }
        children.push(list_box(p, rows));
    }
    children.extend(claude_chats(s, p));
    col()
        .key("models-page")
        .w_full()
        .h_full()
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(settings_page(children))
}
