//! The owner's one list of models (`contract/Credential.ts`): each model once, in the owner's
//! order, whichever sign-in runs it. The pickers read it, and Settings > Models changes it.

use rune::TextEdit;

use crate::app::{State, Update, model_name, navigate, provider_name, run_job};
use crate::generated::contract::{
    ClaudeChats, Credential, CredentialStatus, Effort, EmptyPayload, GetModelSettings, ListModelEfforts,
    ListProviderModels, ListProviderModelsPayload, ModelChoice, ModelEfforts, ModelEntry, ModelSettings, Provider,
    ProviderModels, ProviderModelsSource, SaveModelSettings, SaveModelSettingsPayload,
};
use crate::rpc::Client;

/// `Provider.literals`, the order that new models join the list in.
const PROVIDERS: [Provider; 5] = [
    Provider::ClaudeSubscription,
    Provider::AntigravitySubscription,
    Provider::CodexSubscription,
    Provider::OpenrouterKey,
    Provider::AnthropicKey,
];

/// Which provider runs a model that several can: plans already paid for, then keys (`RUN_ORDER`).
const RUN_ORDER: [Provider; 5] = [
    Provider::ClaudeSubscription,
    Provider::CodexSubscription,
    Provider::AntigravitySubscription,
    Provider::AnthropicKey,
    Provider::OpenrouterKey,
];

/// The models a menu shows at once; the rest are under More models (`FRONT_MODELS`).
pub const FRONT: usize = 8;

/// One model of the list, with each provider that runs it and its id there, best first.
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    pub key: String,
    pub runs: Vec<ModelEntry>,
}

/// Settings > Models.
#[derive(Debug, Clone, Default)]
pub struct Page {
    /// The search of Add model, while it is open.
    pub adding: Option<TextEdit>,
    /// Each connected provider's own list, or `None` when it could not be read.
    pub offered: Vec<(Provider, Option<ProviderModels>)>,
    /// Lists that are still being read.
    pub reading: usize,
    /// Why the last change did not save.
    pub notice: Option<String>,
    /// A save is out. Saves go one at a time, each with the whole list, so the last one wins.
    saving: bool,
    unsaved: bool,
}

/// The levels almost every thinking model has (`COMMON_EFFORTS`).
const COMMON_EFFORTS: [Effort; 3] = [Effort::Low, Effort::Medium, Effort::High];

fn is_claude(provider: Provider) -> bool {
    matches!(provider, Provider::ClaudeSubscription | Provider::AnthropicKey)
}

/// The providers that take a provider's model ids: the two Claude ones take the same.
fn twins(provider: Provider) -> Vec<Provider> {
    if is_claude(provider) { vec![Provider::ClaudeSubscription, Provider::AnthropicKey] } else { vec![provider] }
}

/// The same model has the same key with every provider (`modelKey`).
pub fn key_of(model: &str) -> String {
    model.rsplit('/').next().unwrap_or(model).to_lowercase().replace('.', "-")
}

/// The default list, which the server chooses from what the providers offer now.
fn defaults_of(settings: &ModelSettings) -> impl Iterator<Item = &ModelEntry> + Clone {
    settings.defaults.iter().flatten().flatten()
}

/// The levels of a chosen model, also when its sign-in is not known (`levelsFor`).
fn levels_for<'a>(s: &'a State, choice: &ModelChoice) -> Option<&'a ModelEfforts> {
    let credential = s.data.credentials.iter().find(|credential| credential.id == choice.credential_id);
    let same = || s.data.model_efforts.iter().flatten().filter(|item| item.model == choice.model);
    same().find(|item| credential.is_some_and(|credential| credential.provider == item.provider)).or(same().next())
}

/// The level that a model runs at when `wanted` is asked for, and all that it has (`levelOf`).
/// `None`: it has no levels, or they are not known yet.
pub fn level_of(s: &State, choice: &ModelChoice, wanted: Option<Effort>) -> Option<(Effort, Vec<Effort>)> {
    s.data.model_efforts.as_ref()?;
    let known = levels_for(s, choice);
    let efforts = known.map_or_else(|| COMMON_EFFORTS.to_vec(), |known| known.efforts.clone());
    let wanted = wanted.or(known.and_then(|known| known.usual.flatten())).unwrap_or(Effort::Medium);
    let level = efforts.iter().rev().find(|effort| **effort as u8 <= wanted as u8).or(efforts.first()).copied()?;
    Some((level, efforts))
}

/// Reads the owner's changes to the model list, with the default list they change.
pub fn load(client: &Client) -> Option<ModelSettings> {
    let mut settings = client.call::<GetModelSettings>(&EmptyPayload {}).ok()?;
    if settings.defaults.is_none() {
        // A server older than this app sends no defaults, but names them all with their efforts.
        let known = client.call::<ListModelEfforts>(&EmptyPayload {}).ok()?;
        let entries = known.into_iter().map(|item| ModelEntry { provider: item.provider, model: item.model });
        settings.defaults = Some(Some(entries.collect()));
    }
    Some(settings)
}

/// The models of the owner's list that a provider runs (`pickerModels`).
fn shown_by(settings: &ModelSettings, provider: Provider) -> Vec<String> {
    let mut models: Vec<String> = Vec::new();
    for twin in twins(provider) {
        // A model that the owner put in order stays when the provider's defaults move on.
        let own = defaults_of(settings).chain(&settings.added).chain(settings.favorites.iter().flatten().flatten());
        for entry in own.filter(|entry| entry.provider == twin) {
            if !settings.hidden.contains(entry) && !models.contains(&entry.model) {
                models.push(entry.model.clone());
            }
        }
    }
    models
}

/// Entries as models: one per key, in the order they first come (`groupModels`).
fn group(entries: impl IntoIterator<Item = ModelEntry>) -> Vec<Listed> {
    let mut list: Vec<Listed> = Vec::new();
    for entry in entries {
        let key = key_of(&entry.model);
        match list.iter_mut().find(|item| item.key == key) {
            Some(item) if item.runs.contains(&entry) => {}
            Some(item) => item.runs.push(entry),
            None => list.push(Listed { key, runs: vec![entry] }),
        }
    }
    for item in &mut list {
        item.runs.sort_by_key(|run| RUN_ORDER.iter().position(|provider| *provider == run.provider));
    }
    list
}

/// The owner's list: each model once, in their order (`modelList`).
pub fn list_of(settings: &ModelSettings) -> Vec<Listed> {
    let shown: Vec<ModelEntry> = PROVIDERS
        .iter()
        .flat_map(|&provider| shown_by(settings, provider).into_iter().map(move |model| ModelEntry { provider, model }))
        .collect();
    let first = settings.favorites.iter().flatten().flatten().filter(|entry| shown.contains(entry)).cloned();
    group(first.chain(shown.iter().cloned()).collect::<Vec<_>>())
}

/// The settings that make `list` the owner's list (`withList`).
fn with_list(settings: &ModelSettings, list: &[Listed]) -> ModelSettings {
    let entries: Vec<ModelEntry> = list.iter().flat_map(|item| item.runs.clone()).collect();
    // What was taken out before stays out, also while it is not a default.
    let fresh = defaults_of(settings).filter(|entry| !settings.hidden.contains(entry));
    let hidden = settings.hidden.iter().chain(fresh);
    ModelSettings {
        added: entries.iter().filter(|entry| !defaults_of(settings).any(|own| own == *entry)).cloned().collect(),
        hidden: hidden.filter(|entry| !list.iter().any(|item| item.key == key_of(&entry.model))).cloned().collect(),
        favorites: Some(Some(entries)),
        claude_chats: settings.claude_chats,
        defaults: settings.defaults.clone(),
        fallbacks: settings.fallbacks.clone(),
    }
}

/// A model a picker offers (`Offer`).
#[derive(Debug, Clone, PartialEq)]
pub struct Offer {
    pub key: String,
    /// "credentialId|model".
    pub value: String,
    pub model: String,
    /// The account's label, only when two accounts of one provider run the model; else "".
    pub account: String,
}

/// What the pickers offer: each model of the list that a working credential runs (`offersOf`).
pub fn offers(settings: Option<&ModelSettings>, credentials: &[Credential]) -> Vec<Offer> {
    let empty = ModelSettings {
        added: Vec::new(),
        hidden: Vec::new(),
        favorites: None,
        claude_chats: None,
        defaults: None,
        fallbacks: None,
    };
    let working: Vec<&Credential> =
        credentials.iter().filter(|credential| credential.status != CredentialStatus::Failed).collect();
    list_of(settings.unwrap_or(&empty))
        .into_iter()
        .flat_map(|Listed { key, runs }| {
            let run = runs.into_iter().find(|run| working.iter().any(|item| item.provider == run.provider));
            let accounts: Vec<&Credential> = run
                .iter()
                .flat_map(|run| working.iter().filter(|item| item.provider == run.provider).copied())
                .collect();
            let several = accounts.len() > 1;
            let model = run.map(|run| run.model).unwrap_or_default();
            accounts
                .into_iter()
                .map(|item| Offer {
                    key: key.clone(),
                    value: format!("{}|{model}", item.id),
                    model: model.clone(),
                    account: if several { item.label.clone() } else { String::new() },
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The offer that stands for a saved "credentialId|model": the same one, else the same model
/// on another sign-in (`offerFor`).
pub fn offer_for<'a>(offers: &'a [Offer], value: &str) -> Option<&'a Offer> {
    let (_, model) = value.split_once('|')?;
    let key = key_of(model);
    offers.iter().find(|offer| offer.value == value).or_else(|| offers.iter().find(|offer| offer.key == key))
}

pub fn value_of(choice: &ModelChoice) -> String {
    format!("{}|{}", choice.credential_id, choice.model)
}

/* ---------- Settings > Models ---------- */

/// Whether a provider is connected, also when it needs a new sign-in.
pub fn connected(s: &State, provider: Provider) -> bool {
    s.data.credentials.iter().any(|item| item.provider == provider)
}

/// The list's models that a sign-in here runs. The others keep their place in the list.
pub fn visible(s: &State) -> Vec<Listed> {
    let all = s.data.model_settings.as_ref().map(list_of).unwrap_or_default();
    all.into_iter().filter(|item| item.runs.iter().any(|run| connected(s, run.provider))).collect()
}

/// "Claude subscription needs a new sign-in", when no working sign-in runs the model.
pub fn limit_of(s: &State, item: &Listed) -> Option<String> {
    let mut own = s.data.credentials.iter().filter(|item_| item.runs.iter().any(|run| run.provider == item_.provider));
    if own.clone().any(|credential| credential.status != CredentialStatus::Failed) {
        return None;
    }
    own.next().map(|credential| format!("{} needs a new sign-in", provider_name(credential.provider)))
}

/// Changes the list, once it has loaded.
fn change(s: &mut State, edit: impl FnOnce(&mut Vec<Listed>)) {
    let Some(settings) = s.data.model_settings.as_ref() else { return };
    let mut list = list_of(settings);
    edit(&mut list);
    let next = with_list(settings, &list);
    save(s, next);
}

/// Puts one model where another is; the models between them close up.
pub fn move_to(s: &mut State, key: &str, to: &str) {
    change(s, |list| {
        let place = |list: &[Listed], key: &str| list.iter().position(|item| item.key == key);
        if let (Some(from), Some(at)) = (place(list, key), place(list, to)) {
            let item = list.remove(from);
            list.insert(at, item);
        }
    });
}

pub fn remove(s: &mut State, key: &str) {
    change(s, |list| list.retain(|item| item.key != key));
}

pub fn add(s: &mut State, item: &Listed) {
    change(s, |list| {
        if !list.iter().any(|listed| listed.key == item.key) {
            list.push(item.clone());
        }
    });
}

pub fn pick_claude_chats(s: &mut State, chats: ClaudeChats) {
    let Some(settings) = s.data.model_settings.clone() else { return };
    save(s, ModelSettings { claude_chats: Some(Some(chats)), ..settings });
}

/// The sign-ins that take over when a plan is used up, in the owner's order.
pub fn fallbacks(s: &State) -> Vec<&Credential> {
    let saved = s.data.model_settings.iter().flat_map(|settings| settings.fallbacks.iter().flatten().flatten());
    saved.filter_map(|id| s.data.credentials.iter().find(|item| item.id == *id)).collect()
}

/// Changes that order.
pub fn change_fallbacks(s: &mut State, edit: impl FnOnce(&mut Vec<String>)) {
    let mut ids: Vec<String> = fallbacks(s).into_iter().map(|item| item.id.clone()).collect();
    let Some(settings) = s.data.model_settings.clone() else { return };
    edit(&mut ids);
    save(s, ModelSettings { fallbacks: Some(Some(ids)), ..settings });
}

/// Shows the change at once and saves it.
fn save(s: &mut State, settings: ModelSettings) {
    s.models.notice = None;
    s.data.model_settings = Some(settings.clone());
    if s.models.saving {
        s.models.unsaved = true;
        return;
    }
    s.models.saving = true;
    run_job(s, move |client| {
        let saved = client.call::<SaveModelSettings>(&SaveModelSettingsPayload { settings });
        Update::ModelsSaved(saved.err().map(|_| "Could not save.".to_owned()))
    });
}

/// A save came back. Changes made since go out now; else the screen loads what is saved.
pub fn saved(s: &mut State, failed: Option<String>) {
    s.models.saving = false;
    if std::mem::take(&mut s.models.unsaved)
        && let Some(settings) = s.data.model_settings.clone()
    {
        return save(s, settings);
    }
    s.models.notice = failed;
    let route = s.route.clone();
    navigate(s, route);
}

/// Opens Add model, and reads the lists of the connected providers.
pub fn open_search(s: &mut State) {
    s.models.adding = Some(TextEdit::new(""));
    read_lists(s, false);
}

pub fn read_lists(s: &mut State, refresh: bool) {
    if s.models.reading > 0 {
        return;
    }
    for provider in RUN_ORDER.into_iter().filter(|provider| connected(s, *provider)).collect::<Vec<_>>() {
        s.models.reading += 1;
        run_job(s, move |client| {
            let payload = ListProviderModelsPayload { provider, refresh: refresh.then_some(Some(true)) };
            Update::ProviderModels(provider, client.call::<ListProviderModels>(&payload).ok().map(Box::new))
        });
    }
}

pub fn lists_read(s: &mut State, provider: Provider, models: Option<ProviderModels>) {
    s.models.reading = s.models.reading.saturating_sub(1);
    s.models.offered.retain(|(of, _)| *of != provider);
    s.models.offered.push((provider, models));
}

/// What the search shows.
pub struct Found {
    pub results: Vec<Listed>,
    pub status: String,
}

/// The provider an id most likely belongs to (`guessProvider`).
fn guess(model: &str) -> Provider {
    let id = model.to_lowercase();
    if id.contains('/') {
        Provider::OpenrouterKey
    } else if id.starts_with("claude") {
        Provider::ClaudeSubscription
    } else if id.starts_with("gemini") {
        Provider::AntigravitySubscription
    } else if id.starts_with("gpt")
        || id.starts_with("codex")
        || (id.starts_with('o') && id[1..].starts_with(|c: char| c.is_ascii_digit()))
    {
        Provider::CodexSubscription
    } else {
        Provider::OpenrouterKey
    }
}

pub fn search(s: &State) -> Found {
    let draft = s.models.adding.as_ref().map(|edit| edit.text.trim().to_owned()).unwrap_or_default();
    let query = draft.to_lowercase();
    let listed = s.data.model_settings.as_ref().map(list_of).unwrap_or_default();
    let in_list = |key: &str| listed.iter().any(|item| item.key == key);

    let mut entries: Vec<(ModelEntry, bool)> = Vec::new();
    let mut missing: Vec<&str> = Vec::new();
    for provider in RUN_ORDER {
        let Some((_, read)) = s.models.offered.iter().find(|(of, _)| *of == provider) else { continue };
        if read.as_ref().is_none_or(|read| read.source == ProviderModelsSource::Catalog) {
            missing.push(provider_name(provider));
        }
        for model in read.iter().flat_map(|read| &read.models) {
            let hit = [model.id.clone(), model.name.clone().unwrap_or_default(), model_name(&model.id)]
                .iter()
                .any(|text| text.to_lowercase().contains(&query));
            entries.push((ModelEntry { provider, model: model.id.clone() }, hit));
        }
    }
    let hits: std::collections::HashSet<String> =
        entries.iter().filter(|(_, hit)| *hit).map(|(entry, _)| key_of(&entry.model)).collect();
    let mut results = group(entries.into_iter().map(|(entry, _)| entry));
    results.retain(|item| hits.contains(&item.key) && !in_list(&item.key));

    let mut status = if s.models.reading > 0 {
        "Loading models".to_owned()
    } else if !results.is_empty() {
        format!("{} {} to add.", results.len(), if results.len() == 1 { "model" } else { "models" })
    } else if draft.is_empty() {
        "Every model is in your list.".to_owned()
    } else if in_list(&key_of(&draft)) {
        "This model is in your list.".to_owned()
    } else {
        let guessed = guess(&draft);
        let on = twins(guessed).into_iter().find(|provider| connected(s, *provider));
        match on {
            Some(provider) => {
                results = group([ModelEntry { provider, model: draft }]);
                "No provider lists this id. You can still add it.".to_owned()
            }
            None => "No model matches.".to_owned(),
        }
    };
    if !missing.is_empty() {
        status = format!("{status} Could not read the full list of {}.", missing.join(" and "));
    }
    Found { results, status }
}

#[cfg(test)]
mod tests {
    use super::{Provider, key_of, list_of, offer_for, offers, with_list};
    use crate::generated::contract::{Credential, CredentialStatus, ModelEntry, ModelSettings};

    fn entry(provider: Provider, model: &str) -> ModelEntry {
        ModelEntry { provider, model: model.to_owned() }
    }

    fn credential(id: &str, provider: Provider) -> Credential {
        Credential {
            id: id.to_owned(),
            provider,
            label: id.to_owned(),
            status: CredentialStatus::Active,
            expires_at: None,
            created_at: crate::generated::num::Num(0.0),
        }
    }

    /// Changes saved per provider, before there was one list.
    fn older() -> ModelSettings {
        ModelSettings {
            added: vec![
                entry(Provider::ClaudeSubscription, "claude-opus-5-6"),
                entry(Provider::OpenrouterKey, "z-ai/glm-5"),
            ],
            hidden: vec![entry(Provider::AnthropicKey, "claude-haiku-5-5")],
            favorites: Some(Some(vec![entry(Provider::OpenrouterKey, "z-ai/glm-5")])),
            claude_chats: None,
            fallbacks: None,
            defaults: Some(Some(vec![
                entry(Provider::ClaudeSubscription, "claude-opus-5-5"),
                entry(Provider::ClaudeSubscription, "claude-sonnet-5-5"),
                entry(Provider::ClaudeSubscription, "claude-haiku-5-5"),
                entry(Provider::AnthropicKey, "claude-opus-5-5"),
                entry(Provider::AnthropicKey, "claude-sonnet-5-5"),
                entry(Provider::AnthropicKey, "claude-haiku-5-5"),
            ])),
        }
    }

    #[test]
    fn the_list_has_each_model_once_and_survives_a_save() {
        let list = list_of(&older());
        assert_eq!(list[0].key, "glm-5");
        assert_eq!(list.iter().filter(|item| item.key == "claude-sonnet-5-5").count(), 1);
        assert!(list.iter().any(|item| item.key == "claude-haiku-5-5"));

        let mut next: Vec<_> = list.into_iter().filter(|item| item.key != "claude-sonnet-5-5").collect();
        next.reverse();
        assert_eq!(list_of(&with_list(&older(), &next)), next);
    }

    #[test]
    fn a_plan_runs_a_model_before_a_key_does() {
        let both = [credential("key", Provider::AnthropicKey), credential("sub", Provider::ClaudeSubscription)];
        let offers = offers(Some(&older()), &both);
        let opus: Vec<_> = offers.iter().filter(|offer| offer.key == key_of("claude-opus-5.5")).collect();
        assert_eq!(opus.len(), 1);
        assert_eq!(opus[0].value, "sub|claude-opus-5-5");
        assert_eq!(offer_for(&offers, "key|claude-opus-5-5"), Some(opus[0]));
    }
}
