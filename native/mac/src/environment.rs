//! The fields of a project's Environment page (`Environment.ts`): variables, network access and
//! secrets, and the parts of the setup that go back to the default. The view is `ui/environment.rs`.

use std::collections::BTreeMap;

use rune::TextEdit;

use crate::app::{FormSave, Route, State, save_form};
use crate::generated::contract::{
    Environment, NetworkAccess, NetworkSecret, SaveEnvironment, SaveEnvironmentPayload, UpdateProject,
    UpdateProjectPayload, WorkspaceSize,
};

/// The GitHub token is one secret to the owner, two to the proxy: git over HTTPS and the REST API.
pub const GITHUB: &str = "GITHUB_TOKEN";
const GITHUB_API: &str = "GITHUB_TOKEN_API";

/// `DEFAULT_SIZE`: the size of a workspace that nobody chose one for.
pub const DEFAULT_SIZE: WorkspaceSize = WorkspaceSize::Standard1;

/// A part of an environment's setup that can go back to what a new project has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupPart {
    Size,
    Script,
}

pub struct Form {
    /// The parts of the setup that go back to the defaults on Save.
    pub back: Vec<SetupPart>,
    pub variables: TextEdit,
    pub network: NetworkAccess,
    pub package_managers: bool,
    pub web_pages: bool,
    pub hosts: Vec<String>,
    /// The host being typed.
    pub host: TextEdit,
    /// The typed text that was not added, and why.
    pub host_refused: Option<(String, String)>,
    pub secrets: Vec<NetworkSecret>,
    /// New values by secret name. A secret that is not here keeps its stored value.
    pub values: BTreeMap<String, String>,
    pub editor: Option<SecretEditor>,
}

/// The form for a new secret, or for a new value of the one that it names.
pub struct SecretEditor {
    pub replaces: Option<String>,
    pub name: TextEdit,
    pub host: TextEdit,
    pub header: TextEdit,
    pub template: TextEdit,
    pub value: TextEdit,
    pub problem: Option<&'static str>,
}

impl Default for Form {
    fn default() -> Self {
        Self::of(None)
    }
}

impl Form {
    /// What is saved, or what a new project has.
    pub fn of(env: Option<&Environment>) -> Self {
        Self {
            back: Vec::new(),
            variables: TextEdit::new(env.and_then(|env| env.env_vars.clone()).unwrap_or_default()),
            network: env.and_then(|env| env.network).unwrap_or(NetworkAccess::Limited),
            package_managers: env.and_then(|env| env.package_managers).unwrap_or(true),
            web_pages: env.and_then(|env| env.web_pages).unwrap_or(true),
            hosts: env.map(|env| env.allowed_hosts.clone()).unwrap_or_default(),
            host: TextEdit::default(),
            host_refused: None,
            secrets: env.map(|env| env.secrets.clone()).unwrap_or_default(),
            values: BTreeMap::new(),
            editor: None,
        }
    }

    /// Whether Save has something to do.
    pub fn changed(&self, env: Option<&Environment>) -> bool {
        let saved = Self::of(env);
        !self.back.is_empty()
            || !self.values.is_empty()
            || !self.host.text.trim().is_empty()
            || self.variables.text != saved.variables.text
            || self.network != saved.network
            || self.package_managers != saved.package_managers
            || self.web_pages != saved.web_pages
            || self.hosts != saved.hosts
            || self.secrets != saved.secrets
    }

    /// Puts the typed hosts in the list. False when one is no host name: then all of the text stays.
    pub fn add_host(&mut self) -> bool {
        let typed = self.host.text.to_lowercase();
        let typed = typed.split(|c: char| c == ',' || c.is_whitespace()).filter(|host| !host.is_empty());
        let (hosts, wrong): (Vec<&str>, Vec<&str>) = typed.partition(|host| is_host(host));
        if !wrong.is_empty() {
            let why = format!("Not a host name: {}. Write one such as api.example.com.", wrong.join(", "));
            self.host_refused = Some((self.host.text.clone(), why));
            return false;
        }
        for host in hosts {
            if !self.hosts.iter().any(|one| one == host) {
                self.hosts.push(host.to_owned());
            }
        }
        self.host = TextEdit::default();
        self.host_refused = None;
        true
    }

    /// Why the host in the field was not added, until its text changes.
    pub fn host_problem(&self) -> Option<&str> {
        self.host_refused.as_ref().filter(|(text, _)| *text == self.host.text).map(|(_, why)| why.as_str())
    }

    pub fn edit_secret(&mut self, replaces: Option<String>) {
        self.editor = Some(SecretEditor {
            replaces,
            name: TextEdit::default(),
            host: TextEdit::default(),
            header: TextEdit::new("authorization".to_owned()),
            template: TextEdit::new("Bearer {secret}".to_owned()),
            value: TextEdit::default(),
            problem: None,
        });
    }

    pub fn remove_secret(&mut self, name: &str) {
        self.secrets.retain(|secret| secret.name != name);
        self.values.remove(name);
        if self.editor.as_ref().is_some_and(|editor| editor.replaces.as_deref() == Some(name)) {
            self.editor = None;
        }
    }

    /// Takes over what the secret's form holds. The server gets it on Save.
    pub fn submit_secret(&mut self) {
        let Some(editor) = &mut self.editor else { return };
        let value = editor.value.text.trim().to_owned();
        if let Some(name) = editor.replaces.clone() {
            if value.is_empty() {
                editor.problem = Some("Paste the new value.");
                return;
            }
            if name == GITHUB {
                self.secrets.retain(|secret| !secret.name.starts_with(GITHUB));
                self.secrets.splice(0..0, github_secrets());
                self.values.insert(GITHUB_API.to_owned(), value.clone());
            }
            self.values.insert(name, value);
            self.editor = None;
            return;
        }
        let name = editor.name.text.trim().to_uppercase();
        let host = editor.host.text.trim().to_lowercase();
        let named = name.starts_with(|c: char| c.is_ascii_uppercase())
            && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
        if !named || !is_host(&host) || value.is_empty() {
            editor.problem = Some("A secret needs a NAME, a host such as api.example.com and a value.");
            return;
        }
        let or = |text: &TextEdit, empty: &str| match text.text.trim() {
            "" => empty.to_owned(),
            text => text.to_owned(),
        };
        let (header, template) = (or(&editor.header, "authorization"), or(&editor.template, "{secret}"));
        self.secrets.retain(|secret| secret.name != name);
        self.secrets.push(NetworkSecret { name: name.clone(), host, header, template });
        self.values.insert(name, value);
        self.editor = None;
    }
}

/// `isHost`: `api.example.com`, or `*.example.com`. No port and no path.
fn is_host(text: &str) -> bool {
    let name = text.strip_prefix("*.").unwrap_or(text);
    let part = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    name.contains('.') && name.split('.').all(part)
}

fn github_secrets() -> [NetworkSecret; 2] {
    let secret = |name: &str, host: &str, template: &str| NetworkSecret {
        name: name.to_owned(),
        host: host.to_owned(),
        header: "authorization".to_owned(),
        template: template.to_owned(),
    };
    [
        secret(GITHUB, "github.com", "Basic {basic:x-access-token}"),
        secret(GITHUB_API, "api.github.com", "Bearer {secret}"),
    ]
}

/// Saves the page. A project with no environment gets one.
pub fn save(s: &mut State) {
    let (Route::Environment(project_id), Some(project)) = (s.route.clone(), &s.data.project) else { return };
    let project_name = project.name.clone();
    // The field shows only for Limited.
    if !s.environment.add_host() && s.environment.network == NetworkAccess::Limited {
        s.form_refused = None;
        s.form_save = FormSave::Failed;
        return;
    }
    let form = &s.environment;
    let env = s.data.environment.as_ref();
    let kept = |part: SetupPart| env.filter(|_| !form.back.contains(&part));
    let payload = SaveEnvironmentPayload {
        id: env.map(|env| env.id.clone()),
        project_id: Some(Some(project_id.clone())),
        name: env.map_or(project_name, |env| env.name.clone()),
        size: Some(Some(kept(SetupPart::Size).and_then(|env| env.size).unwrap_or(DEFAULT_SIZE))),
        setup_script: kept(SetupPart::Script).map(|env| env.setup_script.clone()).unwrap_or_default(),
        allowed_hosts: form.hosts.clone(),
        env_vars: form.variables.text.clone(),
        network: form.network,
        package_managers: form.package_managers,
        web_pages: Some(Some(form.web_pages)),
        secrets: form.secrets.clone(),
        secret_values: form.values.clone(),
    };
    save_form(s, move |client| {
        let saved = client.call::<SaveEnvironment>(&payload)?;
        if payload.id.is_some() {
            return Ok(());
        }
        let link = UpdateProjectPayload {
            project_id,
            environment_id: Some(Some(saved.id)),
            name: None,
            instructions: None,
            repositories: None,
            model: None,
            orchestrator_model: None,
            orchestrator_effort: None,
            thread_effort: None,
            pinned: None,
            icon: None,
            hue: None,
            deploys: None,
            merge_method: None,
        };
        client.call::<UpdateProject>(&link).map(drop)
    });
}
