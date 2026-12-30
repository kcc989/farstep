//! The Workflows tab of the project chat (`Workflows.ts`): the runs of programs that start agents in
//! steps, and the programs that can run again.

use rune::TextEdit;

use crate::app::{Route, State, Update, run_jobs};
use crate::generated::contract::{
    DeleteWorkflow, DeleteWorkflowPayload, ListWorkflows, ListWorkflowsPayload, RunWorkflow, RunWorkflowPayload,
    SaveWorkflow, SaveWorkflowPayload, StopWorkflow, StopWorkflowPayload, WorkflowAgentState, WorkflowList,
    WorkflowRun, WorkflowRunState, WorkflowStart,
};
use crate::integrations::error_text;
use crate::rpc::Client;

const TRY_AGAIN: &str = "That did not work. Try again.";

#[derive(Default)]
pub struct Panel {
    /// The Workflows tab is on show in place of the threads.
    pub open: bool,
    /// `None`: not read yet, or an older server that has none.
    pub list: Option<WorkflowList>,
    /// The run whose row the person opened. `None`: the newest one that works, until they pick one.
    pub run: Option<Option<String>>,
    /// The saved workflow whose row is open.
    pub saved: Option<String>,
    pub args: TextEdit,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

/// What a job of the panel brought back.
pub enum News {
    Listed(WorkflowList),
    /// A change ended: why it failed, else the run that it started. Then the list as it is now.
    Changed(Result<Option<String>, String>, Option<WorkflowList>),
}

pub fn list(client: &Client, project_id: &str) -> Option<WorkflowList> {
    client.call::<ListWorkflows>(&ListWorkflowsPayload { project_id: project_id.to_owned() }).ok()
}

pub fn works(list: &WorkflowList) -> bool {
    list.runs.iter().any(|run| run.state == WorkflowRunState::Running)
}

/// Only a project that has a workflow has the tab.
pub fn has_tab(s: &State) -> bool {
    s.workflows.list.as_ref().is_some_and(|list| !list.runs.is_empty() || !list.saved.is_empty())
}

/// If the panel shows the workflows. After the last one is gone it shows the threads.
pub fn on_show(s: &State) -> bool {
    s.workflows.open && has_tab(s)
}

/// The run whose row is open (`openRun`).
pub fn open_run(panel: &Panel) -> Option<&str> {
    match &panel.run {
        Some(picked) => picked.as_deref(),
        None => {
            let runs = &panel.list.as_ref()?.runs;
            runs.iter().find(|run| run.state == WorkflowRunState::Running).map(|run| run.id.as_str())
        }
    }
}

/// "3 of 6 agents" (`runWords`).
pub fn run_words(run: &WorkflowRun) -> String {
    let all = run.agents.len();
    match run.state {
        WorkflowRunState::Running if all == 0 => "Starting".into(),
        WorkflowRunState::Running => {
            let ended = |state| matches!(state, WorkflowAgentState::Done | WorkflowAgentState::Failed);
            format!("{} of {all} agents", run.agents.iter().filter(|agent| ended(agent.state)).count())
        }
        WorkflowRunState::Failed => "Failed".into(),
        WorkflowRunState::Stopped => "Stopped".into(),
        WorkflowRunState::Done => format!("{all} {}", if all == 1 { "agent" } else { "agents" }),
    }
}

/// Shows the Workflows tab. The rows of the page keep its list fresh.
pub fn show(s: &mut State) {
    s.panel_hidden = false;
    s.context.open = false;
    s.issues.open = false;
    crate::page::close(s);
    s.workflows.open = true;
}

/// `show` for a headless scene, which draws once. `picked`: open the finished run and a saved workflow.
pub fn show_now(s: &mut State, client: &Client, picked: Option<(&str, &str)>) {
    s.workflows.open = true;
    let Some(id) = s.route.project_id().map(str::to_owned) else { return };
    s.workflows.list = list(client, &id);
    if let Some((run, saved)) = picked {
        s.workflows.run = Some(Some(run.to_owned()));
        s.workflows.saved = Some(saved.to_owned());
    }
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route != Route::Project(project_id.to_owned()) {
        return;
    }
    let panel = &mut s.workflows;
    match news {
        News::Listed(now) => panel.list = Some(now),
        News::Changed(result, now) => {
            panel.busy = false;
            if now.is_some() {
                panel.list = now;
            }
            match result {
                // The new run is on show, with its agents as they come.
                Ok(Some(run)) => {
                    panel.run = Some(Some(run));
                    panel.saved = None;
                    panel.args = TextEdit::default();
                }
                Ok(None) => {}
                Err(reason) => panel.notice = Some(reason),
            }
        }
    }
}

/// Runs one change at a time, then reads the list again.
fn change(
    s: &mut State,
    job: impl FnOnce(&Client, String) -> Result<Option<String>, crate::rpc::RpcError> + Send + 'static,
) {
    let Some(id) = s.route.project_id().map(str::to_owned).filter(|_| !s.workflows.busy) else { return };
    s.workflows.busy = true;
    s.workflows.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, id.clone()).map_err(|error| error_text(error, TRY_AGAIN));
        let now = list(client, &id);
        send(Update::Workflows(id, News::Changed(result, now)));
    });
}

pub fn toggle_run(s: &mut State, id: &str) {
    let open = open_run(&s.workflows) == Some(id);
    s.workflows.run = Some((!open).then(|| id.to_owned()));
}

pub fn toggle_saved(s: &mut State, name: &str) {
    let open = s.workflows.saved.as_deref() == Some(name);
    s.workflows.saved = (!open).then(|| name.to_owned());
    s.workflows.args = TextEdit::default();
}

pub fn start(s: &mut State, start: WorkflowStart) {
    change(s, move |client, project_id| {
        client.call::<RunWorkflow>(&RunWorkflowPayload { project_id, start }).map(|run| Some(run.id))
    });
}

pub fn stop(s: &mut State, run_id: String) {
    change(s, move |client, project_id| {
        client.call::<StopWorkflow>(&StopWorkflowPayload { project_id, run_id }).map(|()| None)
    });
}

pub fn save(s: &mut State, run_id: String) {
    change(s, move |client, project_id| {
        client.call::<SaveWorkflow>(&SaveWorkflowPayload { project_id, run_id }).map(|()| None)
    });
}

pub fn delete(s: &mut State, name: String) {
    s.workflows.saved = None;
    change(s, move |client, project_id| {
        client.call::<DeleteWorkflow>(&DeleteWorkflowPayload { project_id, name }).map(|()| None)
    });
}
