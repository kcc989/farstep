//! What a person typed in a form of a window and did not save (`Forms.ts` on the web). A wrong key
//! closes the window, and the text is there when they come back. It goes away with Save, Discard
//! and Cancel.
//!
//! `follow` reads the open form at each poll, so a form needs no code for each way to close it.
//! The text is kept between runs of the app. Secrets and files are kept only while it runs.

use std::collections::BTreeMap;

use rune::TextEdit;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::app::{Role, Route, SkillsEditor, State, customization_scope, project_model};
use crate::environment::Form;
use crate::generated::contract::{Effort, ModelChoice, NetworkAccess, NetworkSecret, Project, Repository};
use crate::layer::Layer;
use crate::memory::Mode;
use crate::secrets::SecretForm;

/// Where the text of the New project dialog is in the file.
const NEW_PROJECT: &str = "new-project";

#[derive(Default)]
pub struct Forms {
    /// JSON by form, as it is in the file.
    kept: BTreeMap<String, String>,
    /// The New project dialog.
    pub project: Option<Box<crate::projects::Form>>,
    /// The secrets of each project's Environment page. Never in the file.
    secrets: BTreeMap<String, Secrets>,
    /// The editor whose text a save sends now. It goes away when the save is done.
    saving: Option<String>,
    /// settings.json as it was read for its editor.
    settings: String,
}

impl Forms {
    /// Whether a restart of the app would lose something.
    pub fn hold(&self) -> bool {
        !self.secrets.is_empty() || self.project.as_ref().is_some_and(|form| !form.files.is_empty())
    }

    fn read<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        serde_json::from_str(self.kept.get(key)?).ok()
    }

    /// `None` drops it.
    fn keep(&mut self, key: String, value: Option<impl Serialize>) {
        match value.and_then(|value| serde_json::to_string(&value).ok()) {
            Some(text) => drop(self.kept.insert(key, text)),
            None => drop(self.kept.remove(&key)),
        }
    }
}

/// A change of something that others change too, such as a list. `from` is what was saved when the
/// person changed it: when that is no longer so, a Save of `to` would undo the work of others.
#[derive(Serialize, Deserialize)]
struct Change<T> {
    from: T,
    to: T,
}

impl<T: PartialEq + Clone> Change<T> {
    fn of(from: &T, to: &T) -> Option<Self> {
        (from != to).then(|| Self { from: from.clone(), to: to.clone() })
    }

    fn still_holds(self, saved: &T) -> Option<T> {
        (self.from == *saved).then_some(self.to)
    }
}

/// The changes from `from` to `to`, on top of the list as it is now: what others added or took away
/// stays so.
pub fn on_top_of(from: &[Repository], to: &[Repository], now: Vec<Repository>) -> Vec<Repository> {
    let has = |list: &[Repository], repo: &Repository| list.iter().any(|item| item.slug == repo.slug);
    let added: Vec<_> = to.iter().filter(|repo| !has(from, repo) && !has(&now, repo)).cloned().collect();
    now.into_iter().filter(|repo| has(to, repo) || !has(from, repo)).chain(added).collect()
}

/// The edits of General. A field that is not here shows what the project has.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct General {
    name: Option<String>,
    instructions: Option<String>,
    repositories: Option<Change<Vec<Repository>>>,
    model: Option<ModelChoice>,
    chat_model: Option<ModelChoice>,
    effort: Option<Effort>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Network {
    access: NetworkAccess,
    package_managers: bool,
    web_pages: bool,
    hosts: Vec<String>,
}

impl Network {
    fn of(form: &Form) -> Self {
        Self {
            access: form.network,
            package_managers: form.package_managers,
            web_pages: form.web_pages,
            hosts: form.hosts.clone(),
        }
    }
}

/// The edits of Environment. No secret is in it.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Environment {
    variables: Option<String>,
    network: Option<Change<Network>>,
    host: String,
}

struct Secrets {
    /// What was saved.
    from: Vec<NetworkSecret>,
    secrets: Vec<NetworkSecret>,
    values: BTreeMap<String, String>,
    editor: Option<SecretForm>,
}

#[derive(Serialize, Deserialize)]
struct NewProject {
    id: String,
    name: String,
    goal: String,
    /// The name of the code, and whether the person typed it.
    code: Option<(String, bool)>,
    repos: Vec<Repository>,
}

/// The page of a project's settings on show, when its fields were filled.
fn page_key(s: &State) -> Option<String> {
    match &s.route {
        Route::ProjectSettings(id) => Some(format!("general:{id}")),
        Route::Environment(id) => Some(format!("environment:{id}")),
        _ => None,
    }
}

/// The open editor of a memory topic, or of a new one.
fn memory_key(s: &State) -> Option<String> {
    let scope = crate::memory::scope(s).unwrap_or_else(|| "general".into());
    match s.memory.mode {
        Mode::New => Some(format!("memory:{scope}")),
        Mode::Edit => Some(format!("memory:{scope}:{}", s.memory.selected.as_ref()?)),
        _ => None,
    }
}

fn skills_key(s: &State) -> Option<String> {
    let editor = match s.skills_editor {
        SkillsEditor::None => return None,
        SkillsEditor::Skill => "skill",
        SkillsEditor::Plugin => "plugin",
        SkillsEditor::Settings => "settings",
    };
    Some(format!("skills:{}:{editor}", customization_scope(&s.route)?))
}

/// The fields of the open form on the Plugins page.
fn skills_fields(s: &mut State) -> Vec<&mut TextEdit> {
    match s.skills_editor {
        SkillsEditor::None => Vec::new(),
        SkillsEditor::Skill => vec![&mut s.skill_name, &mut s.skill_description, &mut s.skill_body],
        SkillsEditor::Plugin => vec![&mut s.plugin_id, &mut s.plugin_source],
        SkillsEditor::Settings => vec![&mut s.settings_text],
    }
}

fn general_of(s: &State, project: &Project) -> Option<General> {
    let changed = |now: &str, saved: &str| (now != saved).then(|| now.to_owned());
    let picked = |now: &Option<ModelChoice>, saved: Option<&ModelChoice>| now.clone().filter(|now| Some(now) != saved);
    let edits = General {
        // A project always has a name.
        name: changed(s.project_name.text.trim(), &project.name).filter(|name| !name.is_empty()),
        instructions: changed(&s.project_instructions.text, &project.instructions),
        repositories: Change::of(&project.repositories, &s.project_repos),
        model: picked(&s.project_model, project.model.as_ref()),
        chat_model: picked(&s.chat_model, project_model(project, Role::Orchestrator)),
        effort: s.project_effort.filter(|effort| project.thread_effort.flatten() != Some(*effort)),
    };
    let any = edits.name.is_some()
        || edits.instructions.is_some()
        || edits.repositories.is_some()
        || edits.model.is_some()
        || edits.chat_model.is_some()
        || edits.effort.is_some();
    any.then_some(edits)
}

/// Each poll, and before a window closes or shows another page: keeps what the open form holds.
pub fn follow(s: &mut State) {
    if let Some(Layer::NewProject(form)) = &s.layer
        && s.forms.project.as_ref() != Some(form)
    {
        s.forms.project = form.is_touched().then(|| form.clone());
    }
    follow_page(s);
    if let Some(key) = memory_key(s) {
        let (title, text) = (&s.memory.title.text, &s.memory.draft.text);
        let typed = match s.memory.mode {
            Mode::New => !title.trim().is_empty() || !text.trim().is_empty(),
            // Until its topic is read, nothing says that the text is new.
            _ => crate::memory::files(s)
                .iter()
                .any(|file| Some(&file.path) == s.memory.selected.as_ref() && file.content != *text),
        };
        let typed = typed.then(|| (title.clone(), text.clone()));
        s.forms.keep(key, typed);
    }
    if let Some(key) = skills_key(s) {
        let fields: Vec<String> = skills_fields(s).into_iter().map(|field| field.text.clone()).collect();
        let typed = match s.skills_editor {
            SkillsEditor::Settings => fields[0] != s.forms.settings,
            _ => fields.iter().any(|text| !text.trim().is_empty()),
        };
        s.forms.keep(key, typed.then_some(fields));
    }
}

fn follow_page(s: &mut State) {
    let Some(key) = page_key(s).filter(|_| s.filled.as_ref() == Some(&s.route)) else { return };
    if let Route::Environment(id) = s.route.clone() {
        let (form, saved) = (&s.environment, Form::of(s.data.environment.as_ref()));
        let network = Change::of(&Network::of(&saved), &Network::of(form));
        let variables = (form.variables.text != saved.variables.text).then(|| form.variables.text.clone());
        let any = network.is_some() || variables.is_some() || !form.host.text.is_empty();
        let typed = any.then(|| Environment { variables, network, host: form.host.text.clone() });
        s.forms.keep(key, typed);
        if form.secrets == saved.secrets && form.values.is_empty() && form.editor.is_none() {
            s.forms.secrets.remove(&id);
        } else {
            let secrets = Secrets {
                from: saved.secrets,
                secrets: form.secrets.clone(),
                values: form.values.clone(),
                editor: form.editor.clone(),
            };
            s.forms.secrets.insert(id, secrets);
        }
    } else if let Some(project) = &s.data.project {
        let edits = general_of(s, project);
        s.forms.keep(key, edits);
    }
}

/// Gives the field this text. One that has it already keeps its caret and the keys.
pub fn put(field: &mut TextEdit, text: String) {
    if field.text != text {
        *field = TextEdit::new(text);
    }
}

/// After the fields of a page show what is saved: puts what was typed on top.
pub fn fill(s: &mut State) {
    let Some(key) = page_key(s) else { return };
    if let Route::Environment(id) = &s.route {
        let kept = s.forms.read::<Environment>(&key).unwrap_or_default();
        let form = &mut s.environment;
        if let Some(text) = kept.variables {
            form.variables = TextEdit::new(text);
        }
        form.host = TextEdit::new(kept.host);
        if let Some(now) = kept.network.and_then(|change| change.still_holds(&Network::of(form))) {
            (form.network, form.package_managers) = (now.access, now.package_managers);
            (form.web_pages, form.hosts) = (now.web_pages, now.hosts);
        }
        if let Some(held) = s.forms.secrets.get(id) {
            // An agent can add a secret too: a list from before that would take it out again.
            let same = held.from == form.secrets;
            if same {
                form.secrets.clone_from(&held.secrets);
                form.values.clone_from(&held.values);
            }
            form.editor = held.editor.clone().filter(|editor| same || editor.editing.is_none());
        }
    } else if let Some(project) = &s.data.project {
        let kept = s.forms.read::<General>(&key).unwrap_or_default();
        put(&mut s.project_name, kept.name.unwrap_or_else(|| project.name.clone()));
        put(&mut s.project_instructions, kept.instructions.unwrap_or_else(|| project.instructions.clone()));
        if let Some(repos) = kept.repositories.and_then(|change| change.still_holds(&project.repositories)) {
            s.project_repos = repos;
        }
        s.project_model = kept.model.or(s.project_model.take());
        s.chat_model = kept.chat_model.or(s.chat_model.take());
        s.project_effort = kept.effort.or(s.project_effort);
    } else {
        return;
    }
    s.filled = Some(s.route.clone());
}

/// Discard on a page of a project's settings.
pub fn discard_page(s: &mut State) {
    if let Some(key) = page_key(s) {
        s.forms.kept.remove(&key);
    }
    if let Route::Environment(id) = &s.route {
        s.forms.secrets.remove(id);
    }
}

/// The editor of a memory topic opens: the text that was typed in it before.
pub fn typed_topic(s: &State) -> Option<(String, String)> {
    s.forms.read(&memory_key(s)?)
}

/// A form of the Plugins page opens: puts back what was typed in it before.
pub fn fill_skills(s: &mut State) {
    let kept: Option<Vec<String>> = skills_key(s).and_then(|key| s.forms.read(&key));
    for (field, text) in skills_fields(s).into_iter().zip(kept.unwrap_or_default()) {
        *field = TextEdit::new(text);
    }
}

pub fn read_settings(s: &mut State, text: &str) {
    text.clone_into(&mut s.forms.settings);
}

/// Cancel in an editor of Memory or of the Plugins page.
pub fn discard_editor(s: &mut State) {
    for key in [memory_key(s), skills_key(s)].into_iter().flatten() {
        s.forms.kept.remove(&key);
    }
}

/// The text of the open editor goes to the server.
pub fn sends(s: &mut State) {
    follow(s);
    s.forms.saving = memory_key(s).or_else(|| skills_key(s));
}

/// A save ended. Other changes end here too, and leave the text of an editor alone.
pub fn sent(s: &mut State, ok: bool) {
    if let Some(key) = s.forms.saving.take().filter(|_| ok) {
        s.forms.kept.remove(&key);
    }
}

/// Another page opens: the answer to a save on the page before does not come.
pub fn leaves(s: &mut State) {
    s.forms.saving = None;
    s.filled = None;
}

/// Reads what the last run left.
pub fn restore(s: &mut State) {
    let mut kept = crate::config::read_forms();
    let project = kept.remove(NEW_PROJECT).and_then(|text| serde_json::from_str::<NewProject>(&text).ok());
    let project = project.map(|made| {
        let code = made.code.map(|(name, typed)| crate::projects::Code { name: TextEdit::new(name), typed });
        let form = crate::projects::Form {
            id: made.id,
            name: TextEdit::new(made.name),
            goal: TextEdit::new(made.goal),
            code,
            repos: made.repos,
            ..crate::projects::Form::new(s.new_chat_model.clone())
        };
        Box::new(form)
    });
    s.forms = Forms { kept, project, ..Forms::default() };
}

/// Writes the text of the forms.
pub fn save(s: &State) {
    let mut kept = s.forms.kept.clone();
    if let Some(form) = &s.forms.project {
        let made = NewProject {
            id: form.id.clone(),
            name: form.name.text.clone(),
            goal: form.goal.text.clone(),
            code: form.code.as_ref().map(|code| (code.name.text.clone(), code.typed)),
            repos: form.repos.clone(),
        };
        if let Ok(text) = serde_json::to_string(&made) {
            kept.insert(NEW_PROJECT.into(), text);
        }
    }
    if let Err(e) = crate::config::write_forms(&kept) {
        eprintln!("Farstep: could not save the text of the forms: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::contract::Environment as Saved;

    fn environment(secrets: &str) -> Saved {
        let text = format!(
            r#"{{"id":"env","name":"E","image":"","setupScript":"","allowedHosts":[],"envVars":"","secrets":[{secrets}]}}"#
        );
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn a_save_of_the_repositories_keeps_what_others_changed() {
        let list = |slugs: &[&str]| -> Vec<Repository> {
            let of = |slug: &&str| Repository {
                slug: (*slug).to_owned(),
                default_branch: "main".into(),
                host: None,
                server: None,
            };
            slugs.iter().map(of).collect()
        };
        // The person took a away and added c, while somebody took b away and added d.
        let saved = on_top_of(&list(&["a", "b"]), &list(&["b", "c"]), list(&["a", "d"]));
        assert_eq!(saved, list(&["d", "c"]));
    }

    #[test]
    fn typed_text_stays_and_a_secret_never_goes_to_the_file() {
        let mut s = State { route: Route::Environment("p".into()), ..State::default() };
        s.data.environment = Some(environment(""));
        crate::app::fill_forms(&mut s);
        s.environment.variables = TextEdit::new("A=1");
        s.environment.values.insert("KEY".into(), "the-value".into());
        s.binding.action = Some(crate::environment::Action::Add);
        s.binding.value = TextEdit::new("the-value");
        s.environment.edit_secret(None);
        if let Some(editor) = &mut s.environment.editor {
            editor.headers[0].value = TextEdit::new("the-value");
        }
        follow(&mut s);
        assert!(s.forms.kept.values().any(|text| text.contains("A=1")));
        assert!(!s.forms.kept.values().any(|text| text.contains("the-value")));

        // The page is read again.
        crate::app::fill_forms(&mut s);
        assert_eq!((s.environment.variables.text.as_str(), s.environment.values.len()), ("A=1", 1));

        // An agent added a secret in the meantime: a Save keeps it.
        let added = r#"{"name":"NEW","host":"a.com","header":"authorization","template":"Bearer {secret}"}"#;
        s.data.environment = Some(environment(added));
        crate::app::fill_forms(&mut s);
        assert_eq!((s.environment.variables.text.as_str(), s.environment.secrets.len()), ("A=1", 1));
        assert!(s.environment.editor.is_some());
    }
}
