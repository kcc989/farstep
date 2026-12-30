//! The side chat of a thread (`SideChat.ts` in the web app): another agent reads the thread and its
//! code and answers, while the thread's own agent works on. The server keeps nothing of it.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};

use rune::{TextEdit, Tx};

use crate::app::{State, Update, hand_over, message, run_job, thread_on_show};
use crate::generated::contract::{AsideTurn, AskAside, AskAsidePayload, SendMessagePayload};
use crate::integrations::error_text;

/// Off: nobody can open the side chat, and nothing in the app names it (`SIDE_CHAT` in the web app).
/// The code stays for a new design. With it on, `mac-flows.ts` can play `parity/flows/side-chat.json`.
pub const ON: bool = false;

/// `ASIDE_QUESTION_LIMIT` of the server.
pub const MAX_TEXT: usize = 2000;

/// Of the side chat that goes along with a question; the server cuts it by its length too.
const EARLIER_TURNS: usize = 20;

#[derive(Clone)]
pub struct Turn {
    pub said: AsideTurn,
    /// What the agent looked at. None: the deployment is too old to pass an answer on.
    pub looked: Option<Vec<String>>,
    /// The main chat has it.
    pub sent: bool,
}

#[derive(Clone, Default)]
pub struct Talk {
    pub turns: Vec<Turn>,
    /// The question that waits for its answer.
    pub asked: Option<String>,
    /// Why the last question got no answer, or why an answer did not reach the main chat.
    pub problem: Option<String>,
}

pub struct Pane {
    pub thread_id: String,
    pub draft: TextEdit,
    /// The turn whose list of looks is open.
    pub open: Option<usize>,
    /// An answer is on its way to the main chat.
    pub sending: bool,
}

pub enum News {
    /// The answer to a question, or none.
    Answered(String, bool),
    Sent,
}

/// By thread, until the app quits. It is outside the panes: an answer that comes after the person
/// left the thread is there when they come back.
static TALKS: Mutex<BTreeMap<String, Talk>> = Mutex::new(BTreeMap::new());

fn talks() -> MutexGuard<'static, BTreeMap<String, Talk>> {
    TALKS.lock().unwrap_or_else(|broken| broken.into_inner())
}

pub fn talk(thread_id: &str) -> Talk {
    talks().get(thread_id).cloned().unwrap_or_default()
}

fn change(thread_id: &str, act: impl FnOnce(&mut Talk)) {
    act(talks().entry(thread_id.to_owned()).or_default());
}

/// Puts the pane beside the chat on show.
fn put(s: &mut State) -> bool {
    let Some(thread_id) = thread_on_show(s) else { return false };
    crate::review::close(s);
    crate::page::close(s);
    s.side_chat = Some(Box::new(Pane { thread_id, draft: TextEdit::default(), open: None, sending: false }));
    true
}

pub fn toggle(s: &mut State, tx: &mut Tx) {
    if s.side_chat.is_some() {
        close(s);
        tx.blur();
    } else if put(s) {
        tx.focus(s.at("side-chat-input"), false);
    }
}

pub fn close(s: &mut State) {
    s.side_chat = None;
}

/// The pane with an answer, for headless scenes.
pub fn show_now(s: &mut State, client: &crate::rpc::Client, question: &str) {
    if put(s)
        && let Some(pane) = &s.side_chat
    {
        change(&pane.thread_id, |talk| *talk = Talk::default());
        answer(client, pane.thread_id.clone(), question.to_owned());
    }
}

/// Asks, and keeps the answer. Blocking: runs off the UI thread. False: no answer came.
fn answer(client: &crate::rpc::Client, thread_id: String, question: String) -> bool {
    let turns = talk(&thread_id).turns;
    let earlier = turns.iter().skip(turns.len().saturating_sub(EARLIER_TURNS)).map(|turn| turn.said.clone()).collect();
    let payload = AskAsidePayload { thread_id, question, earlier: Some(earlier) };
    let answer = client.call::<AskAside>(&payload);
    let came = answer.is_ok();
    change(&payload.thread_id, |talk| {
        talk.asked = None;
        match answer {
            Ok(success) => talk.turns.push(Turn {
                said: AsideTurn { question: payload.question, answer: success.answer },
                looked: success.looked,
                sent: false,
            }),
            Err(e) => talk.problem = Some(error_text(e, "No answer came. Try again.")),
        }
    });
    came
}

pub fn ask(s: &mut State) {
    let Some(pane) = &mut s.side_chat else { return };
    let question = pane.draft.text.trim().to_owned();
    if question.is_empty() || talk(&pane.thread_id).asked.is_some() {
        return;
    }
    pane.draft = TextEdit::default();
    let thread_id = pane.thread_id.clone();
    change(&thread_id, |talk| (talk.asked, talk.problem) = (Some(question.clone()), None));
    run_job(s, move |client| {
        let came = answer(client, thread_id, question.clone());
        Update::SideChat(News::Answered(question, came))
    });
}

/// Gives an answer of the side chat to the main chat.
pub fn pass_on(s: &mut State, at: usize) {
    let Some(pane) = s.side_chat.as_mut().filter(|pane| !pane.sending) else { return };
    let thread_id = pane.thread_id.clone();
    let Some(turn) = talk(&thread_id).turns.into_iter().nth(at) else { return };
    pane.sending = true;
    change(&thread_id, |talk| talk.problem = None);
    run_job(s, move |client| {
        let text = "Use this answer from my side chat.".to_owned();
        let sent =
            hand_over(client, &SendMessagePayload { aside: Some(turn.said), ..message(thread_id.clone(), text, None) });
        change(&thread_id, |talk| match sent {
            Ok(()) => {
                if let Some(turn) = talk.turns.get_mut(at) {
                    turn.sent = true;
                }
            }
            Err(why) => talk.problem = Some(why),
        });
        Update::SideChat(News::Sent)
    });
}

pub fn clear(s: &mut State) {
    if let Some(pane) = &mut s.side_chat {
        pane.open = None;
        talks().remove(&pane.thread_id);
    }
}

/// The key of a question in the list.
pub fn question_key(at: usize) -> String {
    format!("side-question-{at}")
}

/// A job of the pane is done. What it brought is in the talk already.
pub fn take(s: &mut State, tx: &mut Tx, news: News) {
    let (log, last) = (s.at("side-chat-log"), |turns: usize| question_key(turns.saturating_sub(1)));
    let Some(pane) = &mut s.side_chat else { return };
    match news {
        News::Sent => pane.sending = false,
        // The answer is read from its start.
        News::Answered(_, true) => {
            let key = last(talk(&pane.thread_id).turns.len());
            tx.scroll_center_in(log, s.at(&key));
        }
        // With no answer the question goes back in the box, unless the person writes the next one.
        News::Answered(question, false) => {
            if pane.draft.text.is_empty() && talk(&pane.thread_id).problem.is_some() {
                pane.draft = TextEdit::new(question);
            }
        }
    }
}
