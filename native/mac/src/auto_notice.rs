//! The one notice about tools on Allow since before auto mode checked calls (`AutoNotice.ts`).

use crate::app::{Route, State, Update, run_job};
use crate::generated::contract::{
    AnswerAutoNotice, AnswerAutoNoticePayload, AutoNotice, AutoNoticeAnswer, GetAutoNotice, GetProjectPayload,
};
use crate::rpc::Client;

#[derive(Default)]
pub struct Panel {
    pub failed: bool,
    /// An answer is on its way: the buttons wait.
    pub busy: bool,
}

pub fn read(client: &Client, project_id: &str) -> Option<AutoNotice> {
    client.call::<GetAutoNotice>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

pub fn answer(s: &mut State, answer: AutoNoticeAnswer) {
    let Route::Project(project_id) = &s.route else { return };
    if s.auto_notice.busy {
        return;
    }
    let project_id = project_id.clone();
    s.auto_notice = Panel { failed: false, busy: true };
    run_job(s, move |client| {
        let payload = AnswerAutoNoticePayload { project_id: project_id.clone(), answer };
        let result = client.call::<AnswerAutoNotice>(&payload).ok();
        Update::AutoNotice(project_id, result)
    });
}

/// Applies what came back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, result: Option<AutoNotice>) {
    if !matches!(&s.route, Route::Project(id) if id == project_id) {
        return;
    }
    s.auto_notice = Panel { failed: result.is_none(), busy: false };
    if result.is_some() {
        s.data.auto_notice = result;
    }
}
