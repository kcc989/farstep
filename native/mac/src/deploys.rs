//! The section "Deploys" of a project's settings (`DeploysPage` in the web app's `Cloudflare.ts`):
//! the steps to the first live address, then how each repository's last deploy went. The view is
//! `ui/deploys.rs`; the Cloudflare account itself is in `integrations.rs`.

use std::time::Duration;

use crate::app::{Route, State, Update, run_job, run_jobs};
use crate::generated::contract::{
    DeployPlan, DeployPlanHow, EmptyPayload, GetCloudflare, GetPipelineLog, GetPipelineLogPayload, ListDeployPlans,
    ListDeployPlansPayload, ListPipelines, ListPipelinesPayload, Pipeline, PipelineState, PipelineStep, Project,
    RepositoryHost, StartDeployHelp, StartDeployHelpPayload, StartPipeline, StartPipelinePayload, StepKind, StepState,
    UpdateProject, UpdateProjectPayload,
};
use crate::generated::num::Num;
use crate::integrations::error_text;
use crate::rpc::Client;

/// The action that a Deploy button starts (`DEPLOY_ACTION`).
const DEPLOY: &str = "deploy";
/// How often a deploy that runs is read again.
const READ_EVERY: Duration = Duration::from_secs(4);
/// How much of a failed step's output shows: its end says why.
const OUTPUT_LIMIT: usize = 3000;

/// The pipelines of one repository; `None`: they could not be read, or it has none in Farstep.
pub type Pipelines = Vec<(String, Option<Vec<Pipeline>>)>;

#[derive(Default)]
pub struct Panel {
    /// Turning deploys on or off, or starting one: the buttons wait.
    pub busy: bool,
    /// Why the last press did nothing, and for which repository; none: for the project.
    pub notice: Option<(Option<String>, String)>,
    /// The repository whose failed step shows its output, and that output once it was read.
    pub output: Option<(String, Option<String>)>,
}

pub enum News {
    /// Deploys were turned on or off.
    Saved(Result<Box<Project>, String>),
    Pipelines(Pipelines),
    Plans(Vec<DeployPlan>),
    /// An agent works on a deploy now.
    Helped(Vec<DeployPlan>),
    /// A deploy of this repository, or an agent for it, did not start.
    Refused(String, String),
    Output(String, String),
}

pub fn is_live(pipeline: &Pipeline) -> bool {
    matches!(pipeline.state, PipelineState::Queued | PipelineState::Running)
}

fn deploy_step(pipeline: &Pipeline) -> Option<&PipelineStep> {
    pipeline.steps.iter().find(|step| step.kind == StepKind::Deploy)
}

/// The pipelines of the default branch that deployed, or had to, the newest first. Checks alone
/// are not a deploy.
pub fn deploys_of<'a>(pipelines: &'a [Pipeline], branch: &'a str) -> impl Iterator<Item = &'a Pipeline> {
    pipelines.iter().filter(move |item| {
        let asked = item.action.as_deref() == Some(DEPLOY) && item.state != PipelineState::Success;
        item.branch == branch && (deploy_step(item).is_some() || asked)
    })
}

/// What the first deploy will use, before there is one (`FIRST`).
fn first(how: DeployPlanHow) -> &'static str {
    match how {
        DeployPlanHow::Actions => "Not deployed yet. .farstep/ci.ts says how.",
        DeployPlanHow::Script => "Not deployed yet. It has a deploy script.",
        DeployPlanHow::Wrangler => "Not deployed yet. It has a Wrangler file.",
        DeployPlanHow::Cf => "Not deployed yet. It has a Cloudflare config file.",
        DeployPlanHow::None => "Nothing in it says how to deploy it yet.",
        _ => "Not deployed yet",
    }
}

/// How the newest deploy stands, in a few words (`standing`).
pub fn standing(last: Option<&Pipeline>, how: DeployPlanHow, now: f64) -> String {
    let Some(last) = last else { return first(how).into() };
    if is_live(last) {
        return if deploy_step(last).is_none() { "Getting ready" } else { "Deploying" }.into();
    }
    let ago = crate::app::ago(last.ended_at.unwrap_or(last.created_at).0, now);
    let when = if ago == "now" { "just now".to_owned() } else { format!("{ago} ago") };
    if deploy_step(last).is_some_and(|step| step.state == StepState::Success) {
        return format!("Deployed {when}");
    }
    let word = if last.state == PipelineState::Cancelled { "Cancelled" } else { "Failed" };
    format!("{word} {when}")
}

/// The step that failed, by its index in the pipeline.
pub fn failed_step(pipeline: &Pipeline) -> Option<(usize, &PipelineStep)> {
    pipeline.steps.iter().enumerate().find(|(_, step)| step.state == StepState::Failure)
}

fn read(client: &Client, project: &Project) -> Pipelines {
    let read_one = |slug: &str| {
        let payload = ListPipelinesPayload { project_id: project.id.clone(), repository: slug.to_owned() };
        client.call::<ListPipelines>(&payload).ok()
    };
    project.repositories.iter().map(|repo| (repo.slug.clone(), read_one(&repo.slug))).collect()
}

/// An older server does not know the call: then each repository can be deployed, as before.
fn plans(client: &Client, project: &Project) -> Vec<DeployPlan> {
    client.call::<ListDeployPlans>(&ListDeployPlansPayload { project_id: project.id.clone() }).unwrap_or_default()
}

/// Reads the account, the pipelines and how each repository deploys, for the page.
pub fn load(client: &Client, data: &mut crate::app::Data) {
    data.cloudflare = Some(client.call::<GetCloudflare>(&EmptyPayload {}).map_err(drop));
    if let Some(project) = data.project.as_ref().filter(|project| is_on(project)) {
        data.pipelines = read(client, project);
        data.deploy_plans = plans(client, project);
    }
}

/// Whether the project may use the connected account.
pub fn is_on(project: &Project) -> bool {
    project.deploys.flatten() == Some(true)
}

fn any_live(all: &Pipelines) -> bool {
    all.iter().filter_map(|(_, list)| list.as_ref()).flatten().any(is_live)
}

/// Follows the deploys that run, for as long as the page is on show.
fn follow(s: &mut State) {
    let Some(project) = s.data.project.clone() else { return };
    run_jobs(s, move |client, send| {
        loop {
            let all = read(client, &project);
            let more = any_live(&all);
            if !send(Update::Deploys(News::Pipelines(all))) || !more {
                return;
            }
            std::thread::sleep(READ_EVERY);
        }
    });
}

/// The page opened: a deploy that runs already is followed too.
pub fn opened(s: &mut State) {
    if matches!(s.route, Route::Deploys(_)) && any_live(&s.data.pipelines) {
        follow(s);
    }
}

/// Lets the project use the connected account, or stops that.
pub fn turn(s: &mut State, on: bool) {
    let Route::Deploys(project_id) = s.route.clone() else { return };
    if s.deploys.busy {
        return;
    }
    (s.deploys.busy, s.deploys.notice) = (true, None);
    let payload = UpdateProjectPayload {
        deploys: Some(Some(on)),
        merge_method: None,
        project_id,
        name: None,
        instructions: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: None,
        icon: None,
        hue: None,
    };
    run_job(s, move |client| {
        let saved = client.call::<UpdateProject>(&payload);
        Update::Deploys(News::Saved(saved.map(Box::new).map_err(|e| error_text(e, "Not saved. Try again."))))
    });
}

/// Deploys the tip of a repository's default branch.
pub fn start(s: &mut State, repository: String) {
    let Route::Deploys(project_id) = s.route.clone() else { return };
    let Some(project) = s.data.project.clone().filter(|_| !s.deploys.busy) else { return };
    s.deploys = Panel { busy: true, ..Panel::default() };
    run_job(s, move |client| {
        let payload = StartPipelinePayload {
            project_id,
            repository: repository.clone(),
            branch: None,
            action: Some(Some(DEPLOY.into())),
        };
        Update::Deploys(match client.call::<StartPipeline>(&payload) {
            Ok(_) => News::Pipelines(read(client, &project)),
            Err(e) => News::Refused(repository, error_text(e, "The deploy did not start.")),
        })
    });
}

/// Starts an agent that sets up a repository's deploy, or corrects the one that failed.
pub fn help(s: &mut State, repository: String) {
    let Route::Deploys(project_id) = s.route.clone() else { return };
    let Some(project) = s.data.project.clone().filter(|_| !s.deploys.busy) else { return };
    (s.deploys.busy, s.deploys.notice) = (true, None);
    run_job(s, move |client| {
        let payload = StartDeployHelpPayload { project_id, repository: repository.clone() };
        Update::Deploys(match client.call::<StartDeployHelp>(&payload) {
            Ok(_) => News::Helped(plans(client, &project)),
            Err(e) => News::Refused(repository, error_text(e, "No agent started. Try again.")),
        })
    });
}

/// Shows the end of a failed step's output, or hides it.
pub fn toggle_output(s: &mut State, repository: String, pipeline_id: String, step: usize) {
    let Route::Deploys(project_id) = s.route.clone() else { return };
    if s.deploys.output.as_ref().is_some_and(|(open, _)| *open == repository) {
        s.deploys.output = None;
        return;
    }
    s.deploys.output = Some((repository.clone(), None));
    run_job(s, move |client| {
        let payload =
            GetPipelineLogPayload { project_id, repository: repository.clone(), pipeline_id, step: Num(step as f64) };
        let text = match client.call::<GetPipelineLog>(&payload) {
            Ok(log) => end_of(&log.text),
            Err(_) => "The output could not be read.".into(),
        };
        Update::Deploys(News::Output(repository, text))
    });
}

fn end_of(text: &str) -> String {
    let text = text.trim();
    let skip = text.chars().count().saturating_sub(OUTPUT_LIMIT);
    text.chars().skip(skip).collect()
}

/// Whether Farstep runs the actions of a repository: not on another Git host than GitHub.
pub fn runs_here(repo: &crate::generated::contract::Repository) -> bool {
    repo.host == Some(RepositoryHost::Farstep) || repo.server.is_none()
}

pub fn take(s: &mut State, news: News) {
    match news {
        News::Saved(result) => {
            s.deploys.busy = false;
            match result {
                Ok(project) => {
                    s.data.project = Some(*project.clone());
                    run_job(s, move |client| Update::Deploys(News::Plans(plans(client, &project))));
                    follow(s);
                }
                Err(reason) => s.deploys.notice = Some((None, reason)),
            }
        }
        News::Pipelines(all) => {
            // A deploy that was just started is not followed yet.
            let starts = s.deploys.busy && any_live(&all);
            s.deploys.busy = false;
            s.data.pipelines = all;
            if starts {
                follow(s);
            }
        }
        News::Plans(all) => s.data.deploy_plans = all,
        News::Helped(all) => {
            s.deploys.busy = false;
            s.data.deploy_plans = all;
        }
        News::Refused(repository, reason) => {
            s.deploys.busy = false;
            s.deploys.notice = Some((Some(repository), reason));
        }
        News::Output(repository, text) => {
            if let Some((open, output)) = &mut s.deploys.output
                && *open == repository
            {
                *output = Some(text);
            }
        }
    }
}
