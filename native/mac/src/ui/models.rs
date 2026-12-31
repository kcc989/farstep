//! Settings > Models (`Models.ts`): the accounts, and the one list of models that every picker offers,
//! in the owner's order. Each change saves the whole list.

use super::parts::Words as _;
use rune::{El, col, el, row, text_input};

use super::accounts::logo;
use super::flat::{bad, line, note, page, rows, section, segments, soft_button};
use super::parts::{icon_button, label, quiet_button};
use crate::app::{State, model_name, provider_name};
use crate::generated::contract::{ClaudeChats, Credential, CredentialStatus, Provider};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::models::{self, FRONT, Listed};
use crate::theme::{mono, sans};

/// Most search results shown at once; typing narrows them.
const RESULT_LIMIT: usize = 60;

/// `.model-row .logo-tile`: the provider's logo on a small white tile.
fn small_logo(provider: Provider) -> El {
    el().size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .fill(rune::Color::srgb(0xffffff))
        .border(1.0, rune::Color::srgb(0x000000).alpha(0.08))
        .child(rune::icon(logo(provider), 16.0))
}

/// `.set-row` with a logo and a name; the caller adds what goes at the right.
fn model_line(p: &Palette, provider: Provider, name: &str) -> El {
    row()
        .w_full()
        .h(52.0)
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
    Some(model_line(p, run.provider, &name).children(limit).child(controls))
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
        .radius(tokens::RADIUS_BUTTON)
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
    let done = soft_button(p, "Done").key("models-done").on_press(|s: &mut State| s.models.adding = None);
    let refresh = quiet_button(p, if s.models.reading > 0 { "Refreshing" } else { "Refresh" })
        .key("models-refresh")
        .on_press(|s: &mut State| models::read_lists(s, true));
    let count = found.results.len();
    let status =
        if count > RESULT_LIMIT { format!("Showing {RESULT_LIMIT} of {count}. Type to narrow.") } else { found.status };
    let found: Vec<El> = found
        .results
        .into_iter()
        .take(RESULT_LIMIT)
        .filter_map(|item| {
            let run = item.runs.first()?;
            Some(
                model_line(p, run.provider, &model_name(&run.model))
                    .child(label(run.model.clone(), mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()))
                    .child(
                        soft_button(p, "Add")
                            .key(format!("add-{}", item.key))
                            .on_press(move |s: &mut State| models::add(s, &item)),
                    ),
            )
        })
        .collect();
    let results = (!found.is_empty()).then(|| {
        col()
            .key("model-results")
            .w_full()
            .max_h(320.0)
            .scroll(rune::ScrollSpec { stick_bottom: false })
            .child(rows(p, found))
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
                .child(label(status, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps().grow(1.0).min_w(0.0))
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
    let pick = segments(p, &choices, Some(chats), models::pick_claude_chats);
    Some(section(p, "Claude in chats", None, [line(p, None, "Runs on", sub, [pick])]))
}

/// The sign-ins that take over when a plan is used up. With one sign-in there is nothing to choose.
fn fallbacks(s: &State, p: &Palette) -> Option<El> {
    let all = &s.data.credentials;
    s.data.model_settings.as_ref().filter(|_| all.len() > 1)?;
    let order = models::fallbacks(s);
    let name_of = |item: &Credential| {
        let name = provider_name(item.provider);
        let several = all.iter().filter(|other| other.provider == item.provider).count() > 1;
        if several { format!("{name}, {}", item.label) } else { name.to_owned() }
    };
    let shown = |item: &Credential| {
        let is_key = matches!(item.provider, Provider::AnthropicKey | Provider::OpenrouterKey);
        let meta = match item.status {
            CredentialStatus::Failed => Some("Needs a new sign-in"),
            _ => is_key.then_some("Costs API credits"),
        };
        model_line(p, item.provider, &name_of(item))
            .children(meta.map(|text| label(text, sans(13.0, 19.5, 400.0), p.ink3.c())))
    };
    let mover = |glyph, word: &str, index: usize, to: Option<usize>| {
        let control = icon_button(p, glyph).key(format!("fallback-{word}-{}", order[index].id));
        match to.filter(|to| *to < order.len()) {
            Some(to) => control
                .help(format!("Move {} {word}", name_of(order[index])))
                .on_press(move |s: &mut State| models::change_fallbacks(s, |ids| ids.swap(index, to))),
            None => control.opacity(0.35),
        }
    };
    let used = order.iter().enumerate().map(|(index, item)| {
        let id = item.id.clone();
        let controls = row()
            .gap(2.0)
            .child(mover(&icons::CHEVRON_UP, "up", index, index.checked_sub(1)))
            .child(mover(&icons::CHEVRON_DOWN, "down", index, Some(index + 1)))
            .child(
                icon_button(p, &icons::CLOSE)
                    .key(format!("fallback-remove-{id}"))
                    .help(format!("Do not use {} at a usage limit", name_of(item)))
                    .on_press(move |s: &mut State| models::change_fallbacks(s, |ids| ids.retain(|other| *other != id))),
            );
        shown(item).child(controls)
    });
    let others = all.iter().filter(|item| !order.iter().any(|used| used.id == item.id)).map(|item| {
        let id = item.id.clone();
        shown(item).child(
            soft_button(p, "Add")
                .key(format!("fallback-add-{id}"))
                .help(format!("Use {} at a usage limit", name_of(item)))
                .on_press(move |s: &mut State| models::change_fallbacks(s, |ids| ids.push(id.clone()))),
        )
    });
    let said = if order.is_empty() {
        "Work waits until the limit resets. Add a sign-in to go on with it at once."
    } else {
        "Work goes on with the first of these that is not used up, and comes back when the limit resets. It keeps the same model if it can."
    };
    let lines = rows(p, used.chain(others));
    Some(section(p, "At a usage limit", None, [note(p, said), lines]))
}

fn model_list(s: &State, p: &Palette) -> El {
    let loaded = s.data.model_settings.is_some();
    let none = s.data.credentials.is_empty();
    let add = (loaded && !none && s.models.adding.is_none())
        .then(|| soft_button(p, "Add model").key("add-model").on_press(models::open_search));
    let mut children = Vec::new();
    if let Some(notice) = &s.models.notice {
        children.push(bad(p, notice));
    }
    if let Some(draft) = &s.models.adding {
        children.push(search(s, p, draft).pb(14.0));
    }
    let list = models::visible(s);
    if !loaded {
        children.push(if s.data.loaded {
            super::failed::load(p, "Your models did not load")
        } else {
            note(p, "Loading your models")
        });
    } else if none {
        children.push(note(p, "Connect an account first. Its models show here."));
    } else if list.is_empty() {
        children.push(note(p, "Your list is empty. Add a model to use one."));
    } else {
        let (front, more) = (0..list.len()).partition::<Vec<_>, _>(|index| *index < FRONT);
        let shown = |part: Vec<usize>| rows(p, part.into_iter().filter_map(|index| model_row(s, p, &list, index)));
        children.push(shown(front));
        if !more.is_empty() {
            children.push(note(p, "Under More models").pt(14.0));
            children.push(shown(more));
        }
    }
    section(p, "Model list", add, children)
}

pub fn view(s: &State, p: &Palette) -> El {
    let first = [super::accounts::accounts(s, p), model_list(s, p)];
    page(
        "models-page",
        first.into_iter().chain(claude_chats(s, p)).chain(fallbacks(s, p)).chain([super::controls::thinking(s, p)]),
    )
}
