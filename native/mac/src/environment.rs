//! The fields of a project's Environment page (`Environment.ts`): variables, network access and
//! secrets, and the parts of the setup that go back to the default. The view is `ui/environment.rs`.

use std::collections::BTreeMap;

use rune::TextEdit;

use crate::app::{FormSave, Route, State, save_form};
use crate::generated::contract::{
    ApiFailure, CheckSecrets, CheckSecretsPayload, Environment, NetworkAccess, NetworkSecret, SaveEnvironment,
    SaveEnvironmentPayload, UpdateProject, UpdateProjectPayload, WorkspaceSize,
};
use crate::rpc::RpcError;
use crate::secrets::{SecretForm, headers_of, host_problem, needs_new_deployment, value_problem};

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
    /// The typed text that cannot be added, and why. It shows until the text changes.
    pub host_refused: Option<(String, String)>,
    pub secrets: Vec<NetworkSecret>,
    /// New values by key (`headers_of`). A key that is not here keeps its stored value.
    pub values: BTreeMap<String, String>,
    /// The form for a new secret, or for the one that it names.
    pub editor: Option<SecretForm>,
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

    /// Puts the typed hosts in the list. When one is wrong, all stay in the field, and this is false.
    /// While the field is not on the page, a wrong one is left out.
    pub fn add_host(&mut self) -> bool {
        let typed = self.host.text.to_lowercase();
        let mut hosts = self.hosts.clone();
        for host in typed.split(|c: char| c == ',' || c.is_whitespace()).filter(|host| !host.is_empty()) {
            if hosts.iter().any(|one| one == host) {
                continue;
            }
            if let Some(problem) = host_problem(host) {
                if self.network == NetworkAccess::Limited {
                    self.host_refused = Some((self.host.text.clone(), problem));
                    return false;
                }
                hosts.clone_from(&self.hosts);
                break;
            }
            hosts.push(host.to_owned());
        }
        self.hosts = hosts;
        self.host = TextEdit::default();
        self.host_refused = None;
        true
    }

    /// Why the typed host cannot be added.
    pub fn host_problem(&self) -> Option<&str> {
        self.host_refused.as_ref().filter(|(typed, _)| *typed == self.host.text).map(|(_, why)| why.as_str())
    }

    /// Opens the form for this secret, or for a new one.
    pub fn edit_secret(&mut self, name: Option<&str>) {
        let form = match name {
            Some(name) => match self.secrets.iter().find(|secret| secret.name == name) {
                Some(secret) if name != GITHUB => SecretForm::of(secret),
                _ => SecretForm { editing: Some(name.to_owned()), ..SecretForm::default() },
            },
            None => SecretForm::default(),
        };
        self.editor = Some(form);
    }

    pub fn remove_secret(&mut self, name: &str) {
        for secret in self.secrets.iter().filter(|secret| secret.name == name) {
            for one in headers_of(secret) {
                self.values.remove(&one.key);
            }
        }
        self.secrets.retain(|secret| secret.name != name);
        if self.editor.as_ref().is_some_and(|editor| editor.editing.as_deref() == Some(name)) {
            self.editor = None;
        }
    }

    /// Takes over what the secret's form holds. The server gets it on Save.
    pub fn submit_secret(&mut self) {
        let Some(editor) = &mut self.editor else { return };
        if editor.editing.as_deref() == Some(GITHUB) {
            let token = editor.headers[0].value.text.trim().to_owned();
            if let Some(problem) = value_problem(&token) {
                editor.problem = Some(problem.into());
                return;
            }
            self.secrets.retain(|secret| !secret.name.starts_with(GITHUB));
            self.secrets.splice(0..0, github_secrets());
            self.values.insert(GITHUB_API.to_owned(), token.clone());
            self.values.insert(GITHUB.to_owned(), token);
            self.editor = None;
            return;
        }
        // Its value is stored, or it waits for Save in `values`.
        let before = self.secrets.iter().position(|secret| Some(&secret.name) == editor.editing.as_ref());
        let (secret, values) = match editor.made(before.map(|at| &self.secrets[at])) {
            Ok(made) => made,
            Err(problem) => {
                editor.problem = Some(problem);
                return;
            }
        };
        let name = &secret.name;
        if before.is_none() && (name.starts_with(GITHUB) || self.secrets.iter().any(|other| other.name == *name)) {
            editor.problem = Some(format!("{name} is there already. Edit it, or give another name."));
            return;
        }
        match before {
            Some(at) => self.secrets[at] = secret,
            None => self.secrets.push(secret),
        }
        self.values.extend(values);
        self.editor = None;
    }
}

fn github_secrets() -> [NetworkSecret; 2] {
    let secret = |name: &str, host: &str, template: &str| NetworkSecret {
        name: name.to_owned(),
        host: host.to_owned(),
        header: "authorization".to_owned(),
        template: template.to_owned(),
        other_hosts: None,
        paths: None,
        more_headers: None,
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
    if !s.environment.add_host() {
        s.form_save = FormSave::Failed;
        s.form_refused = None;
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
        // An older deployment would drop these parts, and does not know this call.
        if payload.secrets.iter().any(needs_new_deployment) {
            let secrets = payload.secrets.clone();
            if let Some(message) = client.call::<CheckSecrets>(&CheckSecretsPayload { secrets })? {
                return Err(RpcError::Api(ApiFailure::Invalid { message }));
            }
        }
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
            project_messages: None,
            github_comments: None,
            thread_limit: None,
        };
        client.call::<UpdateProject>(&link).map(drop)
    });
}
