//! The first message of a new conversation (`PendingChat.ts`). The chat opens in the frame in which
//! the message is sent, before the server has made it: this Mac picks the id, and until the server
//! sends the message back, the transcript shows the one that is kept here.

use crate::app::{
    DRAFT_ID, Route, State, Update, deliver, entry_id, navigate, new_chat_choice, now_ms, put_back, request_id,
    run_jobs,
};
use crate::files::Staged;
use crate::folders::{self, Chosen};
use crate::generated::contract::{
    Attachment, CreateProject, CreateProjectPayload, Entry, ModelChoice, Project, ProjectKind, ThreadState,
    UpdateProject, UpdateProjectPayload,
};
use crate::generated::num::Num;
use crate::preview::staged_key;
use crate::rpc::Client;

pub struct First {
    /// What the app knows of the chat. It has no thread until the server made it.
    project: Project,
    text: String,
    files: Vec<Staged>,
    folder: Option<Chosen>,
    at: f64,
    made: bool,
    /// The transcript has the message from the server. The agent starts a moment later.
    taken: bool,
}

/// What the job that makes a chat and sends its first message brought back.
pub enum News {
    Made(Box<Project>),
    Failed(String),
}

/// `prj_` and 20 hex digits, as the web app makes them (`newProjectId`).
pub fn new_id() -> String {
    use std::hash::{BuildHasher, RandomState};
    // Each `RandomState` has fresh random keys.
    let random = || RandomState::new().hash_one(now_ms() as u64);
    format!("prj_{:016x}{:04x}", random(), random() & 0xffff)
}

/// The entry that stands for the message. Like an answer in progress it is not stored, and the
/// first stored entry takes its place.
fn shown_id() -> String {
    format!("{DRAFT_ID}first")
}

/// A chat's first title, from the first line of its message (`fallbackChatTitle`).
fn title_of(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    match line.chars().count() {
        0 => "New chat".to_owned(),
        n if n > 48 => format!("{}...", line.chars().take(45).collect::<String>()),
        _ => line.to_owned(),
    }
}

impl First {
    fn new(text: String, files: Vec<Staged>, folder: Option<Chosen>, model: Option<ModelChoice>) -> Self {
        let at = now_ms();
        let project = Project {
            id: new_id(),
            name: title_of(&text),
            instructions: String::new(),
            repositories: Vec::new(),
            environment_id: None,
            model,
            orchestrator_model: None,
            orchestrator_effort: None,
            thread_effort: None,
            orchestrator_id: String::new(),
            mcp: Vec::new(),
            gateway: None,
            created_at: Num(at),
            kind: Some(Some(ProjectKind::Conversation)),
            pinned: None,
            icon: None,
            hue: None,
            deploys: None,
            merge_method: None,
            project_messages: None,
            github_comments: None,
            thread_limit: None,
            tabs: None,
            screens: None,
            buttons: None,
            sharing: None,
            state: None,
            active_at: None,
        };
        Self { project, text, files, folder, at, made: false, taken: false }
    }

    fn entry(&self) -> Entry {
        let attachments = self.files.iter().map(|file| Attachment {
            path: staged_key(file),
            name: file.name.clone(),
            content_type: file.content_type.clone(),
            size: Num(file.size as f64),
        });
        Entry::User {
            id: shown_id(),
            at: Num(self.at),
            text: self.text.clone(),
            attachments: Some(attachments.collect()),
            author: None,
            unanswered: None,
            relayed: None,
            forwarded: None,
            reply_to: None,
            comments: None,
            request_id: None,
            reactions: None,
        }
    }
}

fn on_show(s: &State) -> Option<&First> {
    let Route::Project(id) = &s.route else { return None };
    s.first.iter().find(|chat| chat.project.id == *id)
}

/// The chat on show is new, and its agent has not started yet.
pub fn waits(s: &State) -> bool {
    on_show(s).is_some()
}

/// The server does not have the chat on show yet, so there is nothing to ask it about.
pub fn unmade(s: &State) -> bool {
    on_show(s).is_some_and(|chat| !chat.made)
}

/// The transcript shows the message that is kept here, which nobody can edit or react to.
pub fn unsent(s: &State) -> bool {
    on_show(s).is_some_and(|chat| !chat.taken)
}

/// Opens a new conversation with its first message, and has the server make it.
pub fn start(s: &mut State, text: String, files: Vec<Staged>, folder: Option<Chosen>) {
    let choice = new_chat_choice(s);
    let chat = First::new(text.clone(), files.clone(), folder.clone(), choice.clone());
    let (id, name) = (chat.project.id.clone(), chat.project.name.clone());
    // Their pictures are here already, and storage does not have them under these names.
    s.thumbs_asked.extend(files.iter().map(staged_key));
    s.first.push(chat);
    navigate(s, Route::Project(id.clone()));
    run_jobs(s, move |client, send| {
        let made = |project| {
            send(Update::First(id.clone(), News::Made(Box::new(project))));
        };
        if let Err(reason) = make(client, &id, name, &text, &files, folder.as_ref(), choice, made) {
            send(Update::First(id.clone(), News::Failed(reason)));
        }
    });
}

/// Makes the chat, sets its model and sends the message. `made` gets the chat before the message
/// goes, so that the page follows the answer from its start.
#[allow(clippy::too_many_arguments)]
fn make(
    client: &Client,
    id: &str,
    name: String,
    text: &str,
    files: &[Staged],
    folder: Option<&Chosen>,
    model: Option<ModelChoice>,
    made: impl FnOnce(Project),
) -> Result<(), String> {
    let mut project = client
        .call::<CreateProject>(&CreateProjectPayload {
            id: Some(Some(id.to_owned())),
            name,
            instructions: String::new(),
            repositories: Vec::new(),
            kind: Some(Some(ProjectKind::Conversation)),
        })
        .map_err(|_| "The chat could not be started.".to_owned())?;
    let thread_id = project.orchestrator_id.clone();
    let mut set = Ok(());
    if let Some(model) = model {
        let payload = UpdateProjectPayload {
            deploys: None,
            merge_method: None,
            project_messages: None,
            github_comments: None,
            thread_limit: None,
            project_id: id.to_owned(),
            name: None,
            instructions: None,
            repositories: None,
            environment_id: None,
            model: Some(Some(model.clone())),
            orchestrator_model: None,
            orchestrator_effort: None,
            thread_effort: None,
            pinned: None,
            icon: None,
            hue: None,
        };
        set = client.call::<UpdateProject>(&payload).map(drop).map_err(|_| "The model could not be set.".to_owned());
        if set.is_ok() {
            project.model = Some(model);
        }
    }
    made(project);
    set?;
    if let Some(folder) = folder {
        folders::connect(client, folder, &thread_id)?;
    }
    deliver(client, id, thread_id, request_id(), text, files, None)
}

/// Applies what the job brought back, whatever is on show now.
pub fn take(s: &mut State, id: &str, news: News) {
    let Some(index) = s.first.iter().position(|chat| chat.project.id == id) else { return };
    let route = Route::Project(id.to_owned());
    match news {
        News::Made(project) => {
            s.first[index].made = true;
            s.data.projects.retain(|known| known.id != id);
            s.data.projects.push((*project).clone());
            if s.route == route {
                s.data.project = Some(*project);
                // It said that the chat was not ready for another message.
                s.send_error = None;
                // The page reads the rest now. What the person opened over it meanwhile stays.
                let layer = s.layer.take();
                navigate(s, route);
                s.layer = layer;
            }
        }
        News::Failed(reason) => {
            let chat = s.first.remove(index);
            s.data.entries.retain(|entry| entry_id(entry) != shown_id());
            let (mut text, mut files, folder) = (chat.text, chat.files, chat.folder);
            // The message goes back to the box that it came from, or to its chat if there is one.
            let back = if chat.made { route.clone() } else { Route::Home };
            if !chat.made {
                s.data.projects.retain(|known| known.id != id);
                if s.route == route {
                    let typed = s.draft.text.trim().to_owned();
                    if !typed.is_empty() {
                        text = format!("{text}\n\n{typed}");
                    }
                    files.append(&mut s.staged);
                    s.set_draft(String::new());
                    navigate(s, Route::Home);
                }
            }
            folders::put_back(s, &back, folder);
            if s.route == back {
                put_back(s, reason, text, files, None);
            } else {
                crate::drafts::keep(s, &back, text, files, None);
            }
        }
    }
}

/// Puts what the server has not sent yet into what is on show. Runs after each change of the data.
pub fn show(s: &mut State) {
    if s.first.is_empty() {
        return;
    }
    let State { first, data, route, thumbs, thumbs_asked, .. } = s;
    for chat in first.iter().filter(|chat| !chat.made) {
        if !data.projects.iter().any(|known| known.id == chat.project.id) {
            data.projects.push(chat.project.clone());
        }
    }
    first.retain_mut(|chat| {
        if *route != Route::Project(chat.project.id.clone()) {
            return !chat.taken;
        }
        if data.project.is_none() && !chat.made {
            data.project = Some(chat.project.clone());
        }
        let stored = data.entries.iter().find_map(|entry| match entry {
            Entry::User { id, attachments, .. } if *id != shown_id() => Some(attachments.as_deref().unwrap_or(&[])),
            _ => None,
        });
        let queued =
            data.thread.as_ref().is_some_and(|thread| thread.waiting.as_ref().is_some_and(|all| !all.is_empty()));
        if let Some(attachments) = stored.filter(|_| !chat.taken) {
            // The same pictures under their names in storage: they do not load again.
            for (file, item) in chat.files.iter().zip(attachments) {
                if let Some(image) = thumbs.get(&staged_key(file)).cloned() {
                    thumbs_asked.insert(item.path.clone());
                    thumbs.insert(item.path.clone(), image);
                }
            }
        }
        chat.taken |= stored.is_some() || queued;
        if !chat.taken {
            if !data.entries.iter().any(|entry| entry_id(entry) == shown_id()) {
                data.entries.push(chat.entry());
            }
            return true;
        }
        data.entries.retain(|entry| entry_id(entry) != shown_id());
        // The server takes the message a moment before the agent starts.
        let started = data.thread.as_ref().is_some_and(|thread| thread.state != ThreadState::Idle)
            || data.entries.iter().any(|entry| !matches!(entry, Entry::User { .. }));
        !started
    });
}

/// Where a file of the message is on this Mac, while storage does not have it.
pub fn local_file(s: &State, path: &str) -> Option<std::path::PathBuf> {
    let sending = s.sending.iter().flat_map(|message| &message.files);
    let mut files = s.first.iter().flat_map(|chat| &chat.files).chain(sending);
    files.find(|file| staged_key(file) == path).map(|file| file.path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{apply, conversation_on_show, thread_on_show};
    use crate::generated::contract::ThreadEvent;

    fn sent(text: &str) -> State {
        let chat = First::new(text.into(), Vec::new(), None, None);
        let mut s = State { route: Route::Project(chat.project.id.clone()), ..State::default() };
        s.first.push(chat);
        show(&mut s);
        s
    }

    fn said(s: &State) -> Vec<&str> {
        let texts = s.data.entries.iter().filter_map(|entry| match entry {
            Entry::User { text, .. } | Entry::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        });
        texts.collect()
    }

    #[test]
    fn a_new_chat_shows_its_message_before_the_server_has_it() {
        let mut s = sent("Plan a trip\nin May");
        assert_eq!(conversation_on_show(&s).map(|chat| chat.name.as_str()), Some("Plan a trip"));
        assert_eq!((said(&s), thread_on_show(&s)), (vec!["Plan a trip\nin May"], None));

        // Lists that were read before the chat was made do not have it.
        s.data.projects.clear();
        s.data.project = None;
        show(&mut s);
        assert!(conversation_on_show(&s).is_some() && unmade(&s));

        // The server's copy takes the place of the one kept here.
        let mut stored = s.first[0].entry();
        if let Entry::User { id, .. } = &mut stored {
            *id = "1".into();
        }
        apply(&mut s.data, ThreadEvent::Appended { entry: stored });
        show(&mut s);
        assert_eq!((said(&s).len(), unsent(&s), waits(&s)), (1, false, true));

        let answer = Entry::Assistant {
            id: "2".into(),
            at: Num(1.0),
            text: "Where to?".into(),
            attachments: None,
            note: None,
            reactions: None,
            shell: None,
        };
        apply(&mut s.data, ThreadEvent::Appended { entry: answer });
        show(&mut s);
        assert_eq!((said(&s).len(), waits(&s)), (2, false));
    }

    #[test]
    fn a_message_that_was_not_sent_goes_back_to_its_chat() {
        let mut s = sent("Plan a trip");
        let id = s.first[0].project.id.clone();
        s.first[0].made = true;
        s.set_draft("in May".into());
        take(&mut s, &id, News::Failed("The message could not be sent.".into()));
        assert_eq!((s.draft.text.as_str(), said(&s).len()), ("Plan a trip\n\nin May", 0));
        assert!(s.send_error.is_some() && s.first.is_empty());
    }

    #[test]
    fn the_first_line_is_the_title() {
        assert_eq!((title_of(""), title_of(" Hi \nyou")), ("New chat".into(), "Hi".into()));
        assert_eq!(title_of(&"a".repeat(49)), format!("{}...", "a".repeat(45)));
    }
}
