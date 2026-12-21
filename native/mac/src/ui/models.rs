//! Settings > Account > Models (`Models.ts`): which models the composer and project pickers
//! offer, per provider. Each change saves the whole list.

use rune::{El, col, el, row, text_input};

use super::controls::switch;
use super::parts::{button, label, list_box, page_head, settings_page};
use super::settings::logo_tile;
use crate::app::{State, known_models, model_name, provider_name, save_model_settings, suggested_models};
use crate::generated::contract::{ModelEntry, ModelSettings, Provider};
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// `Provider.literals`, the order the page lists them in.
const PROVIDERS: [Provider; 5] = [
    Provider::ClaudeSubscription,
    Provider::AntigravitySubscription,
    Provider::CodexSubscription,
    Provider::OpenrouterKey,
    Provider::AnthropicKey,
];

fn same(provider: Provider, model: &str) -> impl Fn(&ModelEntry) -> bool + '_ {
    move |entry| entry.provider == provider && entry.model == model
}

fn current(s: &State) -> ModelSettings {
    s.data.model_settings.clone().unwrap_or(ModelSettings { added: Vec::new(), hidden: Vec::new(), favorites: None })
}

/// A model that leaves the picker leaves the favorites too.
fn drop_favorite(settings: &mut ModelSettings, provider: Provider, model: &str) {
    if let Some(Some(favorites)) = settings.favorites.as_mut() {
        favorites.retain(|entry| !same(provider, model)(entry));
    }
}

fn toggle(s: &mut State, provider: Provider, model: &str, on: bool) {
    let mut settings = current(s);
    settings.hidden.retain(|entry| !same(provider, model)(entry));
    if !on {
        drop_favorite(&mut settings, provider, model);
        settings.hidden.push(ModelEntry { provider, model: model.to_owned() });
    }
    save_model_settings(s, settings);
}

fn remove(s: &mut State, provider: Provider, model: &str) {
    let mut settings = current(s);
    settings.added.retain(|entry| !same(provider, model)(entry));
    settings.hidden.retain(|entry| !same(provider, model)(entry));
    drop_favorite(&mut settings, provider, model);
    save_model_settings(s, settings);
}

/// Adds the typed model id; a known model that was off comes back on.
fn add(s: &mut State) {
    let Some((provider, draft)) = s.models_adding.take() else { return };
    let model = draft.text.trim().to_owned();
    if model.is_empty() {
        return;
    }
    let mut settings = current(s);
    if !known_models(Some(&settings), provider).contains(&model) {
        settings.added.push(ModelEntry { provider, model: model.clone() });
    }
    settings.hidden.retain(|entry| !same(provider, &model)(entry));
    save_model_settings(s, settings);
}

fn section(s: &State, p: &Palette, provider: Provider) -> El {
    let settings = s.data.model_settings.as_ref();
    let models = known_models(settings, provider);
    let hidden = |model: &str| settings.is_some_and(|s| s.hidden.iter().any(same(provider, model)));
    let shown = models.iter().filter(|model| !hidden(model)).count();
    let busy = settings.is_none();

    let title = row().gap(12.0).items_center().child(logo_tile(provider)).child(
        col().child(label(provider_name(provider), sans(14.0, 21.0, 600.0), p.ink.c())).child(
            label(format!("{shown} of {} in the picker", models.len()), sans(12.5, 18.75, 400.0), p.ink3.c()).mt(3.0),
        ),
    );
    let head = row().w_full().gap(12.0).items_end().child(title).child(el().grow(1.0)).child(
        button(p, "Add model", false, 36.0).key(format!("add-model-{}", provider_name(provider))).on_press(
            move |s: &mut State| {
                if s.data.model_settings.is_some() {
                    s.models_adding = Some((provider, rune::TextEdit::new("")));
                    s.models_notice = None;
                }
            },
        ),
    );

    let mut block = col().w_full().gap(12.0).child(head);
    if let Some((_, draft)) = s.models_adding.as_ref().filter(|(adding, _)| *adding == provider) {
        let placeholder = suggested_models(provider).first().copied().unwrap_or("model-id");
        block = block.child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    text_input(draft, mono(13.0, 19.5, 400.0))
                        .key("model-draft")
                        .label("Model id")
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .h(38.0)
                        .px(12.0)
                        .radius(10.0)
                        .fill(p.sunken.c())
                        .border(1.0, p.line.c())
                        .placeholder(placeholder, p.ink3.c())
                        .color(p.ink.c())
                        .on_edit(|s: &mut State| {
                            &mut s.models_adding.get_or_insert((provider_none(), rune::TextEdit::new(""))).1
                        })
                        .on_submit(|s: &mut State, _| add(s)),
                )
                .child(
                    row()
                        .h(36.0)
                        .px(14.0)
                        .center()
                        .radius(tokens::RADIUS_BUTTON)
                        .hover_fill(p.sunken.c())
                        .child(label("Cancel", sans(13.0, 16.0, 500.0), p.ink2.c()))
                        .key("model-cancel")
                        .on_press(|s: &mut State| s.models_adding = None),
                )
                .child(button(p, "Add", true, 36.0).key("model-add").on_press(add)),
        );
    }

    let rows = models.into_iter().map(|name| {
        let on = !hidden(&name);
        let custom = !suggested_models(provider).contains(&name.as_str());
        let (toggled, removed) = (name.clone(), name.clone());
        let mut line = row()
            .w_full()
            .h(52.0)
            .pl(16.0)
            .pr(12.0)
            .gap(12.0)
            .items_center()
            .child(label(model_name(&name), sans(14.0, 21.0, 400.0), p.ink.c()).grow(1.0).truncate())
            .child(label(name.clone(), mono(12.5, 18.75, 400.0), p.ink3.c()));
        if custom {
            line = line.child(
                row()
                    .h(32.0)
                    .px(12.0)
                    .center()
                    .radius(tokens::RADIUS_CONTROL)
                    .hover_fill(p.sunken.c())
                    .child(label("Remove", sans(13.0, 16.0, 500.0), p.ink2.c()))
                    .key(format!("remove-{name}"))
                    .on_press(move |s: &mut State| remove(s, provider, &removed)),
            );
        }
        let toggle_switch = switch(p, on).key(format!("model-{name}"));
        line.child(if busy {
            toggle_switch
        } else {
            toggle_switch.on_press(move |s: &mut State| toggle(s, provider, &toggled, !on))
        })
    });
    block.child(list_box(p, rows))
}

/// The provider an edit lands on when the field is gone: never used, the field only shows open.
fn provider_none() -> Provider {
    Provider::ClaudeSubscription
}

pub fn view(s: &State, p: &Palette) -> El {
    let mut children = vec![page_head(
        p,
        "Models",
        "Choose which models the composer and project pickers offer. Add any model id the provider accepts.",
        None,
    )];
    if let Some(notice) = &s.models_notice {
        children.push(label(notice, sans(14.0, 21.0, 400.0), p.danger.c()));
    }
    children.extend(PROVIDERS.iter().map(|provider| section(s, p, *provider)));
    col()
        .key("models-page")
        .w_full()
        .h_full()
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(settings_page(children))
}
