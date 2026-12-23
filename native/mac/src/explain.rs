//! Pages that explain a change (`Explain.ts`): the newest one for each change of the thread on
//! show, and the project's setting for them.

use crate::app::{Route, State, Update, run_jobs};
use crate::generated::contract::{
    ExplainChange, ExplainChangePayload, ExplainSettings, Explanation, ExplanationState, GetExplainSettings,
    GetProjectPayload, ListExplanations, ListExplanationsPayload, ModelChoice, SaveExplainSettings,
    SaveExplainSettingsPayload, ThreadSummary,
};
use crate::integrations::error_text;
use crate::issues::has_open_change;
use crate::rpc::Client;

/// Work that runs longer than this was lost (`EXPLAIN_LOST_MS`).
const LOST_MS: f64 = 1_800_000.0;

/// The lines on the change's card, and the setting.
#[derive(Default)]
pub struct Card {
    pub notice: Option<String>,
    /// A call runs: the buttons wait.
    pub busy: bool,
}

/// What a job brought back.
pub enum News {
    /// The pages of the thread on show.
    Listed(Vec<Explanation>),
    /// A page was asked for: why the work did not start, and the pages now.
    Asked(Result<(), String>, Option<Vec<Explanation>>),
    Saved(Result<ExplainSettings, String>),
}

/// How the page of one change stands (`ChangeExplanation`).
#[derive(Debug, PartialEq)]
pub enum Stand {
    None,
    /// `true`: an older page stays until the new one is ready.
    Running(bool),
    Ready,
    /// The page is about this older commit.
    Old(String),
    Failed(String),
}

pub fn stand(item: Option<&Explanation>, head: Option<&str>, now: f64) -> Stand {
    let Some(item) = item else { return Stand::None };
    if item.state == ExplanationState::Running && now - item.started_at.0 < LOST_MS {
        return Stand::Running(item.page.is_some());
    }
    if item.state != ExplanationState::Done {
        let lost = || "The agent stopped before it made the page.".to_owned();
        return Stand::Failed(item.problem.clone().unwrap_or_else(lost));
    }
    match (&item.page, head) {
        (None, _) => Stand::None,
        (Some(page), Some(head)) if page.head != head => Stand::Old(page.head.chars().take(7).collect()),
        _ => Stand::Ready,
    }
}

/// One change of a thread.
pub struct Target<'a> {
    /// The repository, for a thread with changes in several.
    pub repository: Option<&'a str>,
    pub head: Option<&'a str>,
    pub open: bool,
}

/// The changes of a thread, or its only one.
pub fn targets(thread: &ThreadSummary) -> Vec<Target<'_>> {
    let several = thread.changes.as_deref().filter(|changes| changes.len() > 1).unwrap_or_default();
    if several.is_empty() {
        let only = thread.changes.as_deref().and_then(|changes| changes.first());
        let head = match (only, &thread.change) {
            (Some(change), _) => change.head.as_deref(),
            (None, Some(change)) => change.head.as_deref(),
            (None, None) => thread.pr_head.as_deref(),
        };
        return vec![Target { repository: None, head, open: head.is_some() && has_open_change(thread) }];
    }
    several
        .iter()
        .map(|change| Target {
            repository: Some(&change.repository),
            head: change.head.as_deref(),
            open: change.head.is_some()
                && change.state == crate::generated::contract::ChangeRequestState::Open
                && thread.state != crate::generated::contract::ThreadState::Resolved,
        })
        .collect()
}

pub fn list(client: &Client, project_id: &str, thread_id: &str) -> Option<Vec<Explanation>> {
    let payload = ListExplanationsPayload { project_id: project_id.to_owned(), thread_id: Some(thread_id.to_owned()) };
    client.call::<ListExplanations>(&payload).ok()
}

pub fn settings(client: &Client, project_id: &str) -> Option<ExplainSettings> {
    client.call::<GetExplainSettings>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

/// Applies what a job of the screen on show brought back.
pub fn take(s: &mut State, news: News) {
    match news {
        News::Listed(now) => s.data.explanations = now,
        News::Asked(result, now) => {
            s.explain.busy = false;
            s.explain.notice = result.err();
            if let Some(now) = now {
                s.data.explanations = now;
            }
            // The page on show says that a new one is on its way.
            crate::page::read_again(s);
        }
        News::Saved(result) => {
            s.explain.busy = false;
            match result {
                Ok(now) => s.data.explain_settings = Some(now),
                Err(reason) => s.explain.notice = Some(reason),
            }
        }
    }
}

/// Makes a page about the newest commit of a thread's change.
pub fn ask(s: &mut State, thread_id: String, repository: Option<String>) {
    let Some(project_id) = s.route.project_id().map(str::to_owned) else { return };
    if s.explain.busy {
        return;
    }
    s.explain.busy = true;
    s.explain.notice = None;
    let shown = matches!(&s.route, Route::Thread(_, shown) if *shown == thread_id);
    run_jobs(s, move |client, send| {
        let payload = ExplainChangePayload { thread_id: thread_id.clone(), repository };
        let result =
            client.call::<ExplainChange>(&payload).map_err(|e| error_text(e, "The work did not start. Try again."));
        let now = if shown { list(client, &project_id, &thread_id) } else { None };
        send(Update::Explain(News::Asked(result, now)));
    });
}

fn save(s: &mut State, change: impl FnOnce(&mut ExplainSettings)) {
    let Route::ReviewAgents(project_id) = s.route.clone() else { return };
    let Some(mut settings) = s.data.explain_settings.clone().filter(|_| !s.explain.busy) else { return };
    change(&mut settings);
    s.explain.busy = true;
    s.explain.notice = None;
    run_jobs(s, move |client, send| {
        let saved = client
            .call::<SaveExplainSettings>(&SaveExplainSettingsPayload { project_id, settings })
            .map_err(|e| error_text(e, "Could not save. Try again."));
        send(Update::Explain(News::Saved(saved)));
    });
}

pub fn toggle(s: &mut State) {
    save(s, |settings| settings.auto = !settings.auto);
}

pub fn set_model(s: &mut State, model: Option<ModelChoice>) {
    save(s, |settings| settings.model = model);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::contract::{ExplanationPage, Num};

    #[test]
    fn says_when_the_page_is_old_or_was_lost() {
        let mut item = Explanation {
            thread_id: "thr_a".into(),
            repository: "notes".into(),
            guide_id: "thr_g".into(),
            head: "aaaaaaaaaa".into(),
            state: ExplanationState::Done,
            problem: None,
            page: Some(ExplanationPage { artifact_id: "p".into(), version: Num(1.0), head: "aaaaaaaaaa".into() }),
            started_at: Num(0.0),
        };
        assert_eq!(stand(Some(&item), Some("aaaaaaaaaa"), 1.0), Stand::Ready);
        assert_eq!(stand(Some(&item), None, 1.0), Stand::Ready);
        assert_eq!(stand(Some(&item), Some("bbbbbbbbbb"), 1.0), Stand::Old("aaaaaaa".into()));
        item.state = ExplanationState::Running;
        assert_eq!(stand(Some(&item), Some("bbbbbbbbbb"), 1.0), Stand::Running(true));
        assert!(matches!(stand(Some(&item), None, LOST_MS), Stand::Failed(_)));
    }
}
