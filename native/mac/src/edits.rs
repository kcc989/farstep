//! What agents changed, or ask to change, in how agents work (`AgentEdits.ts`). The view is
//! `ui/edits.rs`: a card in a chat, and a list on Plugins.

use std::collections::{BTreeMap, BTreeSet};

use crate::app::{GENERAL_SCOPE, Route, State, Update, navigate, run_job};
use crate::generated::contract::{
    AgentEdit, AgentEditAction, AgentEditRef, DecideAgentEdit, DecideAgentEditPayload, Entry, GetProjectPayload,
    ListAgentEdits,
};
use crate::integrations::error_text;
use crate::plugins::Part;
use crate::rpc::Client;

/// The changes that the screen shows, and what was pressed.
#[derive(Default)]
pub struct Page {
    /// By project, or `general`. A scope that could not be read has none.
    pub scopes: BTreeMap<String, Result<Vec<AgentEdit>, ()>>,
    /// The newest change that each scope was read for.
    asked: BTreeMap<String, String>,
    /// The changes whose lines are in view.
    pub open: BTreeSet<String>,
    /// Why the last press on this change did not work.
    pub failed: Option<(String, String)>,
    /// A call runs now: another press waits for its answer.
    pub busy: bool,
}

/// What a call brought back.
pub enum News {
    Listed(String, Result<Vec<AgentEdit>, ()>),
    /// The scope, the change, and how it is now.
    Decided(String, String, Result<Box<AgentEdit>, String>),
}

/// The scopes on show, each with its newest change that the chat tells of.
fn wanted(s: &State) -> BTreeMap<String, String> {
    if let Route::Plugins(project_id, Part::Changes) = &s.route {
        return BTreeMap::from([(project_id.as_deref().unwrap_or(GENERAL_SCOPE).to_owned(), String::new())]);
    }
    let told = s.data.entries.iter().filter_map(|entry| match entry {
        Entry::Notice { edit: Some(edit), .. } => Some((edit.project_id.clone(), edit.edit_id.clone())),
        _ => None,
    });
    told.collect()
}

fn list(client: &Client, scope: &str) -> Result<Vec<AgentEdit>, ()> {
    client.call::<ListAgentEdits>(&GetProjectPayload { project_id: scope.to_owned() }).map_err(|_| ())
}

/// Reads the changes that came on show since the last time.
pub fn track(s: &mut State) {
    if s.live.waker().is_none() {
        return;
    }
    for (scope, newest) in wanted(s) {
        if s.edits.asked.get(&scope) == Some(&newest) {
            continue;
        }
        s.edits.asked.insert(scope.clone(), newest);
        run_job(s, move |client| {
            let listed = list(client, &scope);
            Update::Edits(News::Listed(scope, listed))
        });
    }
}

/// `track` for a headless scene, which draws once.
pub fn load_now(s: &mut State, client: &Client) {
    for scope in wanted(s).into_keys() {
        let listed = list(client, &scope);
        s.edits.scopes.insert(scope, listed);
    }
}

pub fn find<'a>(s: &'a State, at: &AgentEditRef) -> Option<&'a AgentEdit> {
    s.edits.scopes.get(&at.project_id)?.as_ref().ok()?.iter().find(|edit| edit.id == at.edit_id)
}

pub fn toggle_lines(s: &mut State, edit_id: &str) {
    if !s.edits.open.remove(edit_id) {
        s.edits.open.insert(edit_id.to_owned());
    }
}

pub fn decide(s: &mut State, at: AgentEditRef, action: AgentEditAction) {
    if std::mem::replace(&mut s.edits.busy, true) {
        return;
    }
    s.edits.failed = None;
    let AgentEditRef { project_id, edit_id } = at;
    run_job(s, move |client| {
        let payload = DecideAgentEditPayload { project_id, edit_id, action };
        let decided = client.call::<DecideAgentEdit>(&payload);
        let decided = decided.map(Box::new).map_err(|e| error_text(e, "Could not save. Try again."));
        Update::Edits(News::Decided(payload.project_id, payload.edit_id, decided))
    });
}

pub fn take(s: &mut State, news: News) {
    match news {
        News::Listed(scope, listed) => {
            s.edits.scopes.insert(scope, listed);
        }
        News::Decided(scope, id, decided) => {
            s.edits.busy = false;
            match decided {
                Ok(now) => {
                    let listed = s.edits.scopes.get_mut(&scope).and_then(|listed| listed.as_mut().ok());
                    if let Some(edit) = listed.and_then(|listed| listed.iter_mut().find(|edit| edit.id == id)) {
                        *edit = *now;
                    }
                    // The project's instructions, or the skills that `/` lists, may be others now.
                    navigate(s, s.route.clone());
                }
                Err(reason) => s.edits.failed = Some((id, reason)),
            }
        }
    }
}

/// Reads the lists again that did not load.
pub fn try_again(s: &mut State) {
    let edits = &mut s.edits;
    edits.scopes.retain(|scope, listed| {
        if listed.is_err() {
            edits.asked.remove(scope);
        }
        listed.is_ok()
    });
}
