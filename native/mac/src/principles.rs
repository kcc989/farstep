//! PRODUCT.md, DESIGN.md and SECURITY.md (`Principles.ts`): the one offer to draft them, in the
//! project chat, and the same draft from the project's settings.

use crate::app::{Route, State, Update, run_job};
use crate::beside::open_thread;
use crate::generated::contract::{
    AnswerPrinciples, AnswerPrinciplesPayload, GetPrinciples, GetProjectPayload, Principles, PrinciplesAnswer,
};
use crate::rpc::Client;

#[derive(Default)]
pub struct Panel {
    pub failed: bool,
    /// An answer is on its way: the buttons wait.
    pub busy: bool,
}

/// What came back for an answer, and whether its new thread opens beside the chat.
pub struct News {
    result: Option<Principles>,
    drafted: bool,
    room: bool,
}

pub fn read(client: &Client, project_id: &str) -> Option<Principles> {
    client.call::<GetPrinciples>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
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
    s.principles = Panel { failed: false, busy: true };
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
    s.principles = Panel { failed: news.result.is_none(), busy: false };
    let Some(now) = news.result else { return };
    let thread = now.thread_id.clone().filter(|_| news.drafted && matches!(s.route, Route::Project(_)));
    s.data.principles = Some(now);
    if let Some(thread_id) = thread {
        open_thread(s, news.room, project_id, thread_id);
    }
}
