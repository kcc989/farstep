//! PRODUCT.md, DESIGN.md and SECURITY.md (`Principles.ts`): the one offer to draft them, in the
//! project chat, and the same draft from the project's settings.

use crate::app::{Route, State, Update, run_job};
use crate::beside::open_thread;
use crate::generated::contract::{
    AnswerPrinciples, AnswerPrinciplesPayload, GetPrinciples, GetPrinciplesPayload, Principles, PrinciplesAnswer,
    PrinciplesFile,
};
use crate::rpc::Client;

#[derive(Default)]
pub struct Panel {
    pub failed: bool,
    /// An answer is on its way: the buttons wait.
    pub busy: bool,
    /// The files that the repository has; `None` while nobody knows.
    pub present: Option<Vec<PrinciplesFile>>,
}

/// What came back for an answer, and whether its new thread opens beside the chat.
pub struct News {
    result: Option<Principles>,
    drafted: bool,
    room: bool,
}

pub fn read(client: &Client, project_id: &str) -> Option<Principles> {
    client.call::<GetPrinciples>(&GetPrinciplesPayload { project_id: project_id.to_owned(), files: None }).ok()
}

fn read_files(client: &Client, project_id: &str) -> Option<Vec<PrinciplesFile>> {
    // An older deployment answers without them.
    let payload = GetPrinciplesPayload { project_id: project_id.to_owned(), files: Some(Some(true)) };
    client.call::<GetPrinciples>(&payload).ok()?.present.flatten()
}

/// Asks which files the repository has. The page does not wait for it: a Git host can be slow.
pub fn ask_files(s: &mut State) {
    let Route::ProjectSettings(project_id) = s.route.clone() else { return };
    run_job(s, move |client| {
        let present = read_files(client, &project_id);
        Update::PrinciplesFiles(project_id, present)
    });
}

/// `ask_files` that waits, for headless scenes.
pub fn read_files_now(s: &mut State, client: &Client) {
    if let Route::ProjectSettings(project_id) = &s.route {
        s.principles.present = read_files(client, project_id);
    }
}

fn project_of(s: &State) -> Option<String> {
    match &s.route {
        Route::Project(id) | Route::ProjectSettings(id) => Some(id.clone()),
        _ => None,
    }
}

/// `room`: a thread can open beside the chat.
pub fn answer(s: &mut State, answer: PrinciplesAnswer, room: bool) {
    let Some(project_id) = project_of(s).filter(|_| !s.principles.busy) else { return };
    (s.principles.failed, s.principles.busy) = (false, true);
    run_job(s, move |client| {
        let payload = AnswerPrinciplesPayload { project_id: project_id.clone(), answer };
        let result = client.call::<AnswerPrinciples>(&payload).ok();
        Update::Principles(project_id, News { result, drafted: answer == PrinciplesAnswer::Draft, room })
    });
}

/// Applies what came back, when its project is still on show.
pub fn take(s: &mut State, project_id: String, news: News) {
    if project_of(s).as_ref() != Some(&project_id) {
        return;
    }
    (s.principles.failed, s.principles.busy) = (news.result.is_none(), false);
    let Some(now) = news.result else { return };
    let thread = now.thread_id.clone().filter(|_| news.drafted && matches!(s.route, Route::Project(_)));
    s.data.principles = Some(now);
    if let Some(thread_id) = thread {
        open_thread(s, news.room, project_id, thread_id);
    }
}
