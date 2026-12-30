//! What a person said in the chat that still holds in a project (`InForce.ts`): which parts differ
//! from a new project, and the one call that ends each. Merges are in `merging.rs`; the view is
//! `ui/in_force.rs`.

use crate::app::{Data, Route, State, Update, run_job};
use crate::cron;
use crate::generated::contract::{
    Automation, AutomationBy, AutomationList, ControlsPatch, ControlsScope, EmptyPayload, GetCloudflare, GetControls,
    GetControlsPayload, GetErrorAddress, GetErrorAddressPayload, GetProject, GetProjectPayload, ListAutomations,
    Project, ReviewAgent, ReviewKind, SaveReviewAgent, SaveReviewAgentPayload, SetAutomationEnabled,
    SetAutomationEnabledPayload, SetControls, SetControlsPayload, Trigger, UpdateProject, UpdateProjectPayload,
};
use crate::generated::num::Num;
use crate::integrations::error_text;
use crate::rpc::{Client, RpcError};

/// The event of an app that reports its own errors, at an address that only the project has.
const PRODUCTION_ERROR: &str = "production.error";

/// People send what they think of the product to an address of its own.
const FEEDBACK: &str = "feedback.received";

/// An address of the project that a button copies.
#[derive(Clone, Copy, PartialEq)]
pub enum Address {
    Errors,
    Feedback,
}

impl Address {
    /// Its name among what was copied (`State::copied`).
    pub fn key(self) -> &'static str {
        match self {
            Address::Errors => "error-address",
            Address::Feedback => "feedback-address",
        }
    }

    pub fn about(self) -> &'static str {
        match self {
            Address::Errors => "Copy the secret address that your app sends errors to",
            Address::Feedback => "Copy the address where people send feedback",
        }
    }
}

#[derive(Default)]
pub struct Panel {
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

pub enum News {
    /// A change ended: why it failed, and what holds now.
    Changed(Result<(), String>, Box<Data>),
    Address(Address, Result<String, String>),
}

/// Reads what the General page shows besides the project itself.
pub fn load(client: &Client, project_id: &str, data: &mut Data) {
    let payload = GetProjectPayload { project_id: project_id.to_owned() };
    data.review_agents = crate::reviews::agents(client, project_id);
    data.automations = client.call::<ListAutomations>(&payload).ok();
    data.controls = client
        .call::<GetControls>(&GetControlsPayload { project_id: Some(project_id.to_owned()), thread_id: None })
        .ok();
    if data.project.as_ref().is_some_and(deploys) {
        data.cloudflare = Some(client.call::<GetCloudflare>(&EmptyPayload {}).map_err(drop));
    }
}

/// Whether the project may use the connected Cloudflare account.
pub fn deploys(project: &Project) -> bool {
    project.deploys.flatten() == Some(true)
}

/// How many threads work at the same time in a new project (`DEFAULT_THREAD_LIMIT`).
pub const USUAL_LIMIT: f64 = 10.0;

/// The limit in words when a person changed it (`threadLimitText`).
pub fn limit_text(project: &Project) -> Option<String> {
    match project.thread_limit {
        None | Some(Some(Num(USUAL_LIMIT))) => None,
        Some(None) => Some("All threads work at the same time, with no limit.".to_owned()),
        Some(Some(Num(limit))) => {
            let who = if limit == 1.0 { "One thread works".to_owned() } else { format!("Up to {limit} threads work") };
            Some(format!("{who} at the same time. The others wait for a place."))
        }
    }
}

/// Agents that run though a new project has them off, the Verifier when it is off, and all from files.
pub fn reviewers(agents: &[ReviewAgent]) -> impl Iterator<Item = &ReviewAgent> {
    agents.iter().filter(|agent| agent.file.is_some() || agent.enabled != (agent.kind == Some(ReviewKind::Verify)))
}

/// The ones that a person or an agent made, and one of Farstep's own when it is off.
pub fn automations(list: &AutomationList) -> impl Iterator<Item = &Automation> {
    list.automations.iter().filter(|item| {
        // The sorting of feedback shows once people use it.
        item.by != AutomationBy::Farstep || !item.enabled || (listens_to(item, FEEDBACK) && item.last_run_at.is_some())
    })
}

fn listens_to(item: &Automation, name: &str) -> bool {
    matches!(&item.on, Trigger::Event { event, mcp: None, .. } if event == name)
}

/// The address that sends what an automation listens to.
pub fn address_of(item: &Automation) -> Option<Address> {
    if listens_to(item, PRODUCTION_ERROR) {
        Some(Address::Errors)
    } else if listens_to(item, FEEDBACK) && item.enabled {
        Some(Address::Feedback)
    } else {
        None
    }
}

/// What starts it (`describeTrigger`).
fn starts(on: &Trigger, list: &AutomationList) -> String {
    match on {
        Trigger::Schedule { cron, time_zone } => {
            format!("{} · {}", cron::describe(cron), time_zone.replace('_', " "))
        }
        Trigger::Event { mcp: Some(source), .. } => format!("{} reports {}", source.server, source.event),
        Trigger::Event { event, r#where, mcp: None } => {
            let name = list.events.iter().find(|kind| kind.name == *event).map_or(event.as_str(), |kind| &kind.label);
            let filters = r#where.iter().map(|filter| format!("{}: {}", filter.fact, filter.like));
            std::iter::once(name.to_owned()).chain(filters).collect::<Vec<_>>().join(" · ")
        }
    }
}

/// What starts it, and how it stands (`automationText`).
pub fn automation_text(item: &Automation, list: &AutomationList, now: f64) -> String {
    let next = match &item.on {
        Trigger::Schedule { cron, time_zone } if item.enabled => {
            cron::next_run(cron, time_zone, now).map(|at| format!("Next {}", cron::when(&at)))
        }
        _ => None,
    };
    let last = item.last_run_at.map(|at| {
        let ago = match crate::app::ago(at.0, now) {
            ago if ago == "now" => "just now".to_owned(),
            ago => format!("{ago} ago"),
        };
        format!("Last run {}{ago}", if item.last_error.is_some() { "failed " } else { "" })
    });
    let from = item.file.as_ref().map(|file| format!("From {file}"));
    // What the code of a file did wrong is for its owner to read.
    let problem = item.problem.clone().or_else(|| item.file.as_ref().and(item.last_error.clone()));
    [Some(starts(&item.on, list)), from, next, last, problem].into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

/// Runs one change at a time, then reads what holds now. What is typed on the page stays.
fn change(s: &mut State, job: impl FnOnce(&Client, String) -> Result<(), String> + Send + 'static) {
    let Route::ProjectSettings(id) = s.route.clone() else { return };
    if s.in_force.busy {
        return;
    }
    s.in_force.busy = true;
    s.in_force.notice = None;
    run_job(s, move |client| {
        let done = job(client, id.clone());
        let project = client.call::<GetProject>(&GetProjectPayload { project_id: id.clone() }).ok();
        let mut now = Data { project, ..Data::default() };
        load(client, &id, &mut now);
        Update::InForce(News::Changed(done, Box::new(now)))
    });
}

fn failed(error: RpcError) -> String {
    error_text(error, "Could not save. Try again.")
}

pub fn flip_reviewer(s: &mut State, agent: &ReviewAgent) {
    let agent = ReviewAgent { enabled: !agent.enabled, ..agent.clone() };
    change(s, move |client, project_id| {
        client.call::<SaveReviewAgent>(&SaveReviewAgentPayload { project_id, agent }).map(drop).map_err(failed)
    });
}

pub fn switch_automation(s: &mut State, automation_id: String, enabled: bool) {
    change(s, move |client, project_id| {
        let payload = SetAutomationEnabledPayload { project_id, automation_id, enabled };
        client.call::<SetAutomationEnabled>(&payload).map(drop).map_err(failed)
    });
}

pub fn end_deploys(s: &mut State) {
    change(s, |client, project_id| {
        let payload = UpdateProjectPayload {
            deploys: Some(Some(false)),
            merge_method: None,
            project_messages: None,
            github_comments: None,
            thread_limit: None,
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
        client.call::<UpdateProject>(&payload).map(drop).map_err(failed)
    });
}

/// Goes back to the usual limit on the threads that work at the same time.
pub fn use_usual_limit(s: &mut State) {
    change(s, |client, project_id| {
        let payload = UpdateProjectPayload {
            deploys: None,
            merge_method: None,
            project_messages: None,
            github_comments: None,
            thread_limit: Some(Some(Num(USUAL_LIMIT))),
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
        client.call::<UpdateProject>(&payload).map(drop).map_err(failed)
    });
}

/// Gives up what the project has of its own, so that the person's own settings hold.
pub fn use_own_settings(s: &mut State) {
    let Some(own) = s.data.controls.as_ref().and_then(|view| view.project.as_ref()) else { return };
    // The effort of the threads has its own place, with their model.
    let patch = ControlsPatch { effort: None, ..crate::ui::controls::cleared(own) };
    change(s, move |client, project_id| {
        let payload =
            SetControlsPayload { scope: ControlsScope::Project, project_id: Some(project_id), thread_id: None, patch };
        client.call::<SetControls>(&payload).map(drop).map_err(failed)
    });
}

/// Copies an address. That for errors is secret, so it does not show.
pub fn copy_address(s: &mut State, address: Address) {
    let Route::ProjectSettings(project_id) = s.route.clone() else { return };
    run_job(s, move |client| {
        let answer = client.call::<GetErrorAddress>(&GetErrorAddressPayload { project_id, reset: false });
        let url = answer.map_err(|_| "Could not get the address.".to_owned()).and_then(|now| match address {
            Address::Errors => Ok(now.url),
            Address::Feedback => now.feedback_url.ok_or_else(|| "Update Farstep to take feedback.".to_owned()),
        });
        Update::InForce(News::Address(address, url))
    });
}

pub fn take(s: &mut State, tx: &mut rune::Tx, news: News) {
    match news {
        News::Changed(done, now) => {
            s.in_force.busy = false;
            s.in_force.notice = done.err();
            s.page_is_old = true;
            s.data.review_agents = now.review_agents;
            s.data.automations = now.automations;
            s.data.controls = now.controls;
            s.data.cloudflare = now.cloudflare;
            if now.project.is_some() {
                // The fields of the form follow what somebody else changed, and keep what is typed.
                crate::forms::follow(s);
                s.data.project = now.project;
                crate::app::fill_forms(s);
            }
        }
        News::Address(address, Ok(url)) => {
            s.in_force.notice = None;
            crate::app::copy(s, tx, address.key().to_owned(), url);
        }
        News::Address(_, Err(reason)) => s.in_force.notice = Some(reason),
    }
}
