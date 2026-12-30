//! Messages on their way to the server. Each shows at once at the end of its chat, until the server
//! sends it back: in the transcript, or with those that wait for the agent (`sendingMessages` in
//! `ThreadPage.ts`). The first message of a new conversation is in `first.rs`.

use crate::app::{Route, State, Update, deliver, entry_id, now_ms, put_back, request_id, run_jobs, thread_on_show};
use crate::files::Staged;
use crate::folders::{self, Chosen};
use crate::generated::contract::{Attachment, Entry};
use crate::generated::num::Num;
use crate::preview::staged_key;
use crate::replies::Answering;

#[derive(Clone)]
pub struct Sending {
    pub thread_id: String,
    pub request_id: String,
    pub text: String,
    /// The files as they show here, and those of them that are still only on this Mac.
    pub attachments: Vec<Attachment>,
    pub files: Vec<Staged>,
    pub answering: Option<Answering>,
    /// It starts a thread in this folder on this Mac.
    pub folder: Option<Chosen>,
    /// The newest entry of the chat when it was sent.
    after: u64,
    /// The server has it.
    delivered: bool,
}

/// What the job that sends a message brought back.
pub enum News {
    /// It goes out only now: the message that it takes the place of had to go first.
    Started(Box<Sending>),
    Delivered,
    /// The thread of the project that it started.
    Began(Route, Route),
    /// Why not, and the chat that gets its text back.
    Failed(Route, String),
}

impl Sending {
    pub fn new(s: &State, thread_id: String, text: String) -> Self {
        let after = s.data.entries.iter().filter_map(number).max().unwrap_or_default();
        Self {
            thread_id,
            request_id: request_id(),
            text,
            attachments: Vec::new(),
            files: Vec::new(),
            answering: None,
            folder: None,
            after,
            delivered: false,
        }
    }

    /// Whether `entry` is this message. A server from before the id of a message leaves it out:
    /// there the same words, sent later, are the message.
    fn is(&self, entry: &Entry) -> bool {
        let Entry::User { text, request_id, .. } = entry else { return false };
        match request_id {
            Some(id) => *id == self.request_id,
            None => self.delivered && *text == self.text && number(entry).is_some_and(|id| id > self.after),
        }
    }
}

fn number(entry: &Entry) -> Option<u64> {
    entry_id(entry).parse().ok()
}

/// Shows the message and sends it.
pub fn start(
    s: &mut State,
    project_id: String,
    thread_id: String,
    text: String,
    files: Vec<Staged>,
    answering: Option<Answering>,
    folder: Option<Chosen>,
) {
    let mut message = Sending::new(s, thread_id, text);
    message.attachments = files
        .iter()
        .map(|file| Attachment {
            path: staged_key(file),
            name: file.name.clone(),
            content_type: file.content_type.clone(),
            size: Num(file.size as f64),
        })
        .collect();
    message.files = files;
    message.answering = answering;
    message.folder = folder;
    // Their pictures are here already, and storage does not have them under these names.
    s.thumbs_asked.extend(message.files.iter().map(staged_key));
    s.sending.push(message.clone());
    s.place.to_foot = true;
    s.now = now_ms();
    let route = s.route.clone();
    run_jobs(s, move |client, send| {
        let Sending { thread_id, request_id, text, files, answering, folder, .. } = message;
        if let Some(folder) = folder {
            let began = folders::start(client, &folder, &project_id, &thread_id, &request_id, &text, &files);
            let news = match began {
                Ok(thread) => News::Began(route, Route::Thread(project_id, thread)),
                Err(reason) => News::Failed(route, reason),
            };
            send(Update::Sending(request_id, news));
            return;
        }
        let sent = deliver(client, &project_id, thread_id, request_id.clone(), &text, &files, answering.as_ref());
        send(Update::Sending(request_id, self::sent(route, sent)));
    });
}

pub fn sent(route: Route, result: Result<(), String>) -> News {
    result.map_or_else(|reason| News::Failed(route, reason), |()| News::Delivered)
}

/// Applies what the job brought back, whatever is on show now.
pub fn take(s: &mut State, id: &str, news: News) {
    if let News::Started(message) = news {
        s.sending.push(*message);
        return;
    }
    // The transcript can have it before the job says so.
    let Some(index) = s.sending.iter().position(|message| message.request_id == id) else { return };
    let (route, reason) = match news {
        News::Failed(route, reason) => (route, reason),
        News::Began(from, to) => {
            s.sending.remove(index);
            if s.route == from {
                crate::beside::go(s, to);
            }
            return;
        }
        News::Started(_) | News::Delivered => {
            s.sending[index].delivered = true;
            return;
        }
    };
    let Sending { text, files, answering, folder, .. } = s.sending.remove(index);
    folders::put_back(s, &route, folder);
    if route == s.route {
        put_back(s, reason, text, files, answering);
    } else {
        crate::drafts::keep(s, &route, text, files, answering);
    }
}

/// Drops the messages that the server has sent back. Runs after each change of the data.
pub fn settle(s: &mut State) {
    if s.sending.is_empty() {
        return;
    }
    let shown = thread_on_show(s);
    let State { sending, data, thumbs, thumbs_asked, .. } = s;
    let waiting = data.thread.as_ref().and_then(|thread| thread.waiting.as_deref()).unwrap_or_default();
    sending.retain(|message| {
        // A chat that opens again gets it from the server.
        if shown.as_ref() != Some(&message.thread_id) {
            return !message.delivered;
        }
        let stored = data.entries.iter().rev().find(|entry| message.is(entry)).map(|entry| match entry {
            Entry::User { attachments, .. } => attachments.as_deref().unwrap_or_default(),
            _ => &[],
        });
        let queued = || waiting.iter().find(|one| one.request_id == message.request_id).map(|one| &one.attachments[..]);
        let Some(attachments) = stored.or_else(queued) else { return true };
        // The same pictures under their names in storage: they do not load again.
        for (here, there) in message.attachments.iter().zip(attachments) {
            if let Some(image) = thumbs.get(&here.path).cloned() {
                thumbs_asked.insert(there.path.clone());
                thumbs.insert(there.path.clone(), image);
            }
        }
        false
    });
}

/// The messages of the chat on show that the server has not sent back.
pub fn on_show(s: &State) -> Vec<&Sending> {
    let shown = thread_on_show(s);
    s.sending.iter().filter(|message| Some(&message.thread_id) == shown.as_ref()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(id: &str, text: &str, request_id: Option<&str>) -> Entry {
        let mut entry = json!({ "_tag": "User", "id": id, "at": 1, "text": text });
        if let Some(request_id) = request_id {
            entry["requestId"] = json!(request_id);
        }
        serde_json::from_value(entry).unwrap()
    }

    #[test]
    fn a_sent_message_shows_once_and_is_never_lost() {
        let route = Route::Thread("p".into(), "t".into());
        let mut s = State { route: route.clone(), ..State::default() };
        s.data.entries = vec![entry("1", "Go on", None)].into();
        let message = Sending::new(&s, "t".into(), "Go on".into());
        let id = message.request_id.clone();
        s.sending.push(message.clone());

        // The same words from before are another message, also once the server has this one.
        take(&mut s, &id, News::Delivered);
        settle(&mut s);
        assert_eq!(on_show(&s).len(), 1);
        s.data.entries.push(entry("2", "Go on", Some(&id)));
        settle(&mut s);
        assert!(s.sending.is_empty());

        // A server from before the id sends the words alone.
        s.data.entries.truncate(1);
        s.sending.push(Sending { delivered: true, ..message.clone() });
        s.data.entries.push(entry("2", "Go on", None));
        settle(&mut s);
        assert!(s.sending.is_empty());

        // One that was not sent goes back to the message box.
        s.sending.push(message);
        s.set_draft("now".into());
        take(&mut s, &id, News::Failed(route, "Not sent.".into()));
        assert_eq!((s.draft.text.as_str(), s.sending.len()), ("Go on\n\nnow", 0));
    }
}
