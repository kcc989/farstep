//! A new project: only its name for now, then its chat opens. The web app's new flow replaces it.

use rune::{TextEdit, Tx};

use crate::app::{Route, State, Update, run_job};
use crate::beside::go;
use crate::generated::contract::{CreateProject, CreateProjectPayload};

#[derive(Default)]
pub struct Form {
    pub name: TextEdit,
    /// Why the project was not created.
    pub error: Option<String>,
    /// The Api is creating the project.
    pub creating: bool,
}

/// Opens the form, ready to type the name.
pub fn open(s: &mut State, tx: &mut Tx) {
    go(s, Route::NewProject);
    tx.focus("new-project-name", false);
}

/// Creates the project and opens its chat.
pub fn create(s: &mut State) {
    if s.new_project.creating {
        return;
    }
    let name = s.new_project.name.text.trim().to_owned();
    if name.is_empty() {
        s.new_project.error = Some("Give the project a name.".into());
        return;
    }
    s.new_project.error = None;
    s.new_project.creating = true;
    let payload =
        CreateProjectPayload { id: None, name, instructions: String::new(), repositories: Vec::new(), kind: None };
    run_job(s, move |client| match client.call::<CreateProject>(&payload) {
        Ok(project) => Update::Open(Route::Project(project.id)),
        Err(_) => Update::ProjectFailed("The project could not be created.".into()),
    });
}
