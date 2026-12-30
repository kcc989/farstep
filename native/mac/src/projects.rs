//! The New project dialog (`NewProject.ts`): what is typed in it, and the calls that make the
//! project with its repositories, model, files and first message.

use std::path::PathBuf;

use rune::{FileDialogOptions, TextEdit, Tx};

use crate::app::{Route, State, Update, navigate, new_chat_options, run_jobs};
use crate::files::{Staged, on_disk, put, safe_file_name};
use crate::generated::contract::{
    CreateCodeRepo, CreateCodeRepoPayload, CreateProject, CreateProjectPayload, ListCredentials, ModelChoice, Project,
    Repository, RepositoryHost, SendMessage, SendMessagePayload, UpdateProject, UpdateProjectPayload,
};
use crate::integrations::error_text;
use crate::layer::Layer;
use crate::models::offer_for;
use crate::repos::Picker;
use crate::rpc::Client;

const NOT_CREATED: &str = "The project could not be created. Try again.";

/// New code that Farstep stores for the project.
#[derive(Debug, Clone, PartialEq)]
pub struct Code {
    pub name: TextEdit,
    /// The person typed this name: it does not follow the project's name.
    pub typed: bool,
}

/// A repository name made from a project's name; empty when nothing in it can be used
/// (`codeRepoNameOf`).
fn code_name_of(name: &str) -> String {
    let mut made = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            made.push(c);
        } else if !made.ends_with('-') {
            made.push('-');
        }
    }
    made.truncate(64);
    made.trim_matches('-').to_owned()
}

/// `isCodeRepoName`.
fn is_code_name(name: &str) -> bool {
    let ends = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    name.len() <= 64
        && name.starts_with(ends)
        && name.ends_with(ends)
        && name.chars().all(|c| ends(c) || matches!(c, '.' | '_' | '-'))
        && !name.contains("..")
        && !name.ends_with(".git")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Form {
    /// Made here, so that a second try goes on with the same project.
    pub id: String,
    pub name: TextEdit,
    /// What to work on: the first message of the project's chat.
    pub goal: TextEdit,
    pub code: Option<Code>,
    /// Repositories on GitHub.
    pub repos: Vec<Repository>,
    pub files: Vec<Staged>,
    pub picker: Option<Picker>,
    /// The picked model as `credentialId|model`.
    pub picked: Option<String>,
    /// Why the project was not created.
    pub error: Option<String>,
    /// The project is being made.
    pub creating: bool,
    /// Files are dragged over the dialog.
    pub over: bool,
}

impl Form {
    /// Whether there is something in it to keep.
    pub fn is_touched(&self) -> bool {
        !self.name.text.trim().is_empty()
            || !self.goal.text.trim().is_empty()
            || self.code.is_some()
            || !self.repos.is_empty()
            || !self.files.is_empty()
    }

    pub fn new(picked: Option<String>) -> Self {
        Self {
            id: crate::first::new_id(),
            name: TextEdit::default(),
            goal: TextEdit::default(),
            code: None,
            repos: Vec::new(),
            files: Vec::new(),
            picker: None,
            picked,
            error: None,
            creating: false,
            over: false,
        }
    }

    /// Adds a picked repository. A project with no name yet takes the repository's.
    pub fn add(&mut self, repo: Repository) {
        if self.name.text.trim().is_empty() {
            self.name = TextEdit::new(repo.slug.rsplit('/').next().unwrap_or_default());
        }
        self.error = None;
        self.repos.push(repo);
        self.follow();
    }

    /// Gives the code the project's name, until the person types another.
    pub fn follow(&mut self) {
        if let Some(code) = self.code.as_mut().filter(|code| !code.typed) {
            code.name = TextEdit::new(code_name_of(&self.name.text));
        }
    }

    pub fn toggle_code(&mut self) {
        self.error = None;
        self.code = match self.code {
            Some(_) => None,
            None => Some(Code { name: TextEdit::default(), typed: false }),
        };
        self.follow();
    }
}

pub fn form(s: &mut State) -> Option<&mut Form> {
    match &mut s.layer {
        Some(Layer::NewProject(form)) => Some(form),
        _ => None,
    }
}

/// Opens the dialog over the page, ready to type the name.
pub fn open(s: &mut State, tx: &mut Tx) {
    fresh(s);
    tx.focus("new-project-name", false);
}

/// Cancel: what is typed goes away. The other ways to close the dialog keep it.
pub fn discard(s: &mut State) {
    s.layer = None;
    s.forms.project = None;
}

pub fn fresh(s: &mut State) {
    // Its project opens as the page, so the page's side holds it.
    crate::beside::to_page(s);
    let form = s.forms.project.clone().unwrap_or_else(|| Box::new(Form::new(s.new_chat_model.clone())));
    s.layer = Some(Layer::NewProject(Box::new(Form { picker: None, over: false, ..*form })));
    // Not every page has the models.
    run_jobs(s, |client, send| {
        let credentials = client.call::<ListCredentials>(&());
        let settings = crate::models::load(client);
        if let Ok(credentials) = credentials {
            send(Update::Models(credentials, settings));
        }
    });
}

/// Adds context files; one with the name of an earlier file takes its place.
pub fn add_files(s: &mut State, paths: &[PathBuf]) {
    let Some(form) = form(s) else { return };
    for file in paths.iter().filter_map(|path| on_disk(path, String::new())) {
        form.files.retain(|known| known.name != file.name);
        form.files.push(file);
    }
}

pub fn pick_files(_: &mut State, tx: &mut Tx) {
    let options = FileDialogOptions { title: "Add files".into(), ..Default::default() };
    tx.open_files(options, |s: &mut State, picked, _| match picked {
        Ok(Some(paths)) => add_files(s, &paths),
        Ok(None) => {}
        Err(e) => {
            if let Some(form) = form(s) {
                form.error = Some(format!("Could not open the file dialog: {e}"));
            }
        }
    });
}

/// The model the project starts on, as `credentialId|model`: the pick while it is offered,
/// else the first.
pub fn current_model(s: &State, form: &Form) -> Option<String> {
    let options = new_chat_options(s);
    let picked = form.picked.as_deref().and_then(|value| offer_for(&options, value));
    picked.or(options.first()).map(|option| option.value.clone())
}

/// Makes the project, then opens its chat.
pub fn create(s: &mut State) {
    let Some(Layer::NewProject(form)) = &s.layer else { return };
    if form.creating {
        return;
    }
    let model = current_model(s, form);
    let Some(form) = self::form(s) else { return };
    if form.name.text.trim().is_empty() {
        form.error = Some("Give the project a name.".into());
        return;
    }
    if form.code.as_ref().is_some_and(|code| !is_code_name(code.name.text.trim())) {
        form.error = Some("Name the code with lower-case letters, digits, '.', '_' or '-'.".into());
        return;
    }
    form.error = None;
    form.creating = true;
    let made = form.clone();
    let model = model
        .as_deref()
        .and_then(|value| value.split_once('|'))
        .map(|(id, model)| ModelChoice { credential_id: id.to_owned(), model: model.to_owned() });
    run_jobs(s, move |client, send| {
        send(Update::ProjectMade(made.id.clone(), set_up(client, &made, model).map(Box::new)));
    });
}

/// A project that is ready, and its first message when that was not sent.
pub struct Made {
    pub project: Project,
    pub unsent: Option<String>,
}

/// Makes a project with all it starts with. A second try with the same id goes on with the same
/// project (`SetUpProject`).
fn set_up(client: &Client, form: &Form, model: Option<ModelChoice>) -> Result<Made, String> {
    let name = form.name.text.trim().to_owned();
    let project = client
        .call::<CreateProject>(&CreateProjectPayload {
            id: Some(Some(form.id.clone())),
            name: name.clone(),
            instructions: String::new(),
            repositories: form.repos.clone(),
            kind: None,
        })
        .map_err(|e| error_text(e, NOT_CREATED))?;
    let has_model = model.is_some();
    let mut repositories = Vec::new();
    if let Some(code) = &form.code {
        let name = code.name.text.trim();
        let payload = CreateCodeRepoPayload {
            project_id: form.id.clone(),
            name: name.to_owned(),
            import_url: None,
            fresh: Some(Some(true)),
        };
        let made = client.call::<CreateCodeRepo>(&payload).map_err(|e| error_text(e, NOT_CREATED))?;
        let stored = |repo: &Repository| repo.host == Some(RepositoryHost::Farstep) && repo.slug == name;
        repositories.extend(made.repositories.into_iter().filter(stored));
    }
    // Threads work in the first repository.
    repositories.extend(form.repos.iter().cloned());
    // This also brings a project from an earlier try up to date with the form.
    client
        .call::<UpdateProject>(&UpdateProjectPayload {
            deploys: None,
            merge_method: None,
            project_messages: None,
            github_comments: None,
            thread_limit: None,
            project_id: form.id.clone(),
            name: Some(Some(name)),
            instructions: None,
            repositories: Some(Some(repositories)),
            environment_id: None,
            model: Some(model),
            orchestrator_model: None,
            orchestrator_effort: None,
            thread_effort: None,
            pinned: None,
            icon: None,
            hue: None,
        })
        .map_err(|e| error_text(e, NOT_CREATED))?;
    for file in &form.files {
        let bytes = std::fs::read(&file.path).map_err(|_| format!("{} is no longer available.", file.name))?;
        if !put(&form.id, &safe_file_name(&file.name), &bytes, &file.content_type) {
            return Err(format!("{} was not uploaded.", file.name));
        }
    }
    let text = form.goal.text.trim().to_owned();
    if text.is_empty() {
        return Ok(Made { project, unsent: None });
    }
    // With no model nobody can answer yet, and a failed send loses nothing: the message waits in
    // the chat's message box.
    let message = SendMessagePayload {
        thread_id: project.orchestrator_id.clone(),
        text: text.clone(),
        request_id: format!("first-{}", form.id),
        attachments: None,
        reply_to: None,
        aside: None,
    };
    let sent = has_model && client.call::<SendMessage>(&message).is_ok();
    Ok(Made { project, unsent: (!sent).then_some(text) })
}

/// The project is there, or it is not.
pub fn made(s: &mut State, id: &str, result: Result<Box<Made>, String>) {
    let shows = form(s).is_some_and(|form| form.id == id);
    let kept = s.forms.project.as_ref().is_some_and(|form| form.id == id);
    match result {
        Ok(made) => {
            if shows {
                s.layer = None;
            }
            if kept {
                s.forms.project = None;
            }
            let route = Route::Project(id.to_owned());
            if let Some(text) = made.unsent {
                crate::drafts::keep(s, &route, text, Vec::new(), None);
            }
            if shows {
                navigate(s, route);
            } else if !s.data.projects.iter().any(|project| project.id == id) {
                // The person closed the dialog: the project only joins the list.
                s.data.projects.push(made.project);
            }
        }
        Err(reason) => {
            let closed = s.forms.project.as_mut().filter(|_| kept);
            if let Some(form) = closed {
                form.creating = false;
                form.error = Some(reason.clone());
            }
            if let Some(form) = form(s).filter(|_| shows) {
                form.creating = false;
                form.error = Some(reason);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picked_repository_names_a_project_that_has_no_name() {
        let repo =
            |slug: &str| Repository { slug: slug.into(), default_branch: "main".into(), host: None, server: None };
        let mut form = Form::new(None);
        assert!(form.id.len() == 24 && form.id != Form::new(None).id);
        form.add(repo("acme/app"));
        form.add(repo("acme/web"));
        assert_eq!((form.name.text.as_str(), form.repos.len()), ("app", 2));
    }

    #[test]
    fn code_takes_the_projects_name_until_one_is_typed() {
        let mut form = Form::new(None);
        form.name = TextEdit::new("Harbor  Site: 2!");
        form.toggle_code();
        assert_eq!(form.code.as_ref().map(|code| code.name.text.as_str()), Some("harbor-site-2"));
        form.code = Some(Code { name: TextEdit::new("mine"), typed: true });
        form.follow();
        assert_eq!(form.code.as_ref().map(|code| code.name.text.as_str()), Some("mine"));
        assert!(is_code_name("a.b_c-1") && !is_code_name("") && !is_code_name("-a") && !is_code_name("a.git"));
    }
}
