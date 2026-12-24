//! Automations (`Automations.ts`): work that agents start by themselves, at a time or when
//! something happens in the project. This is the page's state and its calls.

use rune::TextEdit;

use crate::app::{Route, State, Update, run_job};
use crate::cron::{self, Repeat};
use crate::generated::contract::{
    Automation, AutomationDraft, AutomationList, AutomationRun, DeleteAutomation, DeleteAutomationPayload, Filter,
    GetErrorAddress, GetErrorAddressPayload, GetProjectPayload, ListAutomationRuns, ListAutomations, ListProjectEvents,
    ListRoutines, ProjectEvent, Routine, RunAutomation, SaveAutomation, SaveAutomationPayload, SetAutomationEnabled,
    SetAutomationEnabledPayload, Target, Trigger,
};
use crate::rpc::Client;

/// The most runs that events may start in 24 hours (`MAX_PER_DAY`).
const MAX_PER_DAY: f64 = 100.0;

/// The section "Automations" of the project's settings.
#[derive(Default)]
pub struct Page {
    pub form: Option<Form>,
    pub notice: Option<String>,
    /// The automation whose details are open.
    pub shown: Option<String>,
    /// Its runs, once they came.
    pub runs: Option<Vec<AutomationRun>>,
    pub log_open: bool,
    /// What happened in the project, once it came.
    pub events: Option<Vec<ProjectEvent>>,
    /// Where services send errors from production, once it was asked for.
    pub address: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

/// What a job brought back.
pub enum News {
    /// A change ended: how, and the automations and the open runs now.
    Changed(Changed),
    Runs(String, Option<Vec<AutomationRun>>),
    Events(Option<Vec<ProjectEvent>>),
    Address(Option<String>),
}

pub struct Changed {
    done: Result<(), String>,
    /// The form was saved, so it closes.
    saved: bool,
    list: Option<AutomationList>,
    routines: Vec<Routine>,
    runs: Option<(String, Vec<AutomationRun>)>,
}

/// The New automation or Edit form.
pub struct Form {
    /// `None`: a new automation.
    pub id: Option<String>,
    /// The routine that a new one starts from.
    pub routine: Option<String>,
    pub title: TextEdit,
    pub prompt: TextEdit,
    /// The event that starts it; `None`: a schedule.
    pub event: Option<String>,
    /// What each fact of the event must be like; empty: anything.
    pub filters: Vec<(String, TextEdit)>,
    pub target: Target,
    pub max_per_day: TextEdit,
    pub repeat: Repeat,
    pub time: TextEdit,
    pub weekday: u32,
    pub custom: TextEdit,
    pub time_zone: TextEdit,
}

fn local_zone() -> String {
    jiff::tz::TimeZone::system().iana_name().unwrap_or("UTC").to_owned()
}

impl Form {
    fn new(list: &AutomationList) -> Self {
        let mut form = Self {
            id: None,
            routine: None,
            title: TextEdit::default(),
            prompt: TextEdit::default(),
            event: None,
            filters: Vec::new(),
            target: Target::Thread,
            max_per_day: TextEdit::new("20"),
            repeat: Repeat::Weekdays,
            time: TextEdit::new("09:00"),
            weekday: 1,
            custom: TextEdit::new("0 9 * * 1-5"),
            time_zone: TextEdit::new(local_zone()),
        };
        form.start_on(Some("issue.opened"), list);
        form
    }

    fn of(id: Option<String>, draft: &AutomationDraft, list: &AutomationList) -> Self {
        let mut form = Self {
            title: TextEdit::new(draft.title.clone()),
            prompt: TextEdit::new(draft.prompt.clone()),
            target: draft.target,
            max_per_day: TextEdit::new(draft.max_per_day.0.to_string()),
            ..Self::new(list)
        };
        match &draft.on {
            Trigger::Schedule { cron, time_zone } => {
                let (repeat, time, weekday) = cron::repeat_of(cron);
                form.start_on(None, list);
                form.repeat = repeat;
                form.time = TextEdit::new(time);
                form.weekday = weekday;
                form.custom = TextEdit::new(cron.clone());
                // A routine runs in the reader's own time.
                if id.is_some() {
                    form.time_zone = TextEdit::new(time_zone.clone());
                }
            }
            Trigger::Event { event, r#where } => {
                form.start_on(Some(event), list);
                for filter in r#where {
                    let text = TextEdit::new(filter.like.clone());
                    match form.filters.iter_mut().find(|(fact, _)| *fact == filter.fact) {
                        Some((_, like)) => *like = text,
                        // A fact that this list does not name: saving keeps it.
                        None => form.filters.push((filter.fact.clone(), text)),
                    }
                }
            }
        }
        form.id = id;
        form
    }

    /// Starts on this event, or on a schedule. Another event has other facts.
    pub fn start_on(&mut self, event: Option<&str>, list: &AutomationList) {
        self.event = event.map(str::to_owned);
        self.filters = list
            .events
            .iter()
            .find(|kind| Some(kind.name.as_str()) == event)
            .map(|kind| kind.facts.iter().map(|fact| (fact.clone(), TextEdit::default())).collect())
            .unwrap_or_default();
        if event.is_none() && self.target == Target::Same {
            self.target = Target::Thread;
        }
    }

    pub fn cron(&self) -> String {
        cron::cron_for(self.repeat, &self.time.text, self.weekday, &self.custom.text)
    }

    /// Why it cannot be saved, apart from a title and a prompt that are empty yet
    /// (`automationProblem`).
    pub fn problem(&self, now: f64) -> Option<String> {
        if self.event.is_none() {
            return cron::problem(&self.cron(), self.time_zone.text.trim(), now);
        }
        let runs = self.max_per_day.text.trim().parse::<u32>().ok().map(f64::from);
        (!runs.is_some_and(|runs| (1.0..=MAX_PER_DAY).contains(&runs)))
            .then(|| format!("Runs in a day must be a number from 1 to {MAX_PER_DAY}."))
    }

    fn draft(&self) -> AutomationDraft {
        let on = match &self.event {
            None => Trigger::Schedule { cron: self.cron(), time_zone: self.time_zone.text.trim().to_owned() },
            Some(event) => Trigger::Event {
                event: event.clone(),
                r#where: self
                    .filters
                    .iter()
                    .filter(|(_, like)| !like.text.trim().is_empty())
                    .map(|(fact, like)| Filter { fact: fact.clone(), like: like.text.trim().to_owned() })
                    .collect(),
            },
        };
        AutomationDraft {
            title: self.title.text.trim().to_owned(),
            prompt: self.prompt.text.clone(),
            on,
            target: self.target,
            max_per_day: crate::generated::contract::Num(self.max_per_day.text.trim().parse().unwrap_or(20.0)),
        }
    }
}

/// `TARGET_LABEL`.
pub const TARGETS: [(Target, &str, &str); 3] = [
    (Target::Thread, "thread", "Start a new thread"),
    (Target::Chat, "chat", "Tell the project chat"),
    (Target::Same, "same", "Tell the thread it is about"),
];

pub fn target_label(target: Target) -> &'static str {
    TARGETS.iter().find(|(item, ..)| *item == target).map_or("", |(_, _, title)| title)
}

/// When an automation runs (`describeTrigger`).
pub fn describe(on: &Trigger, list: &AutomationList) -> String {
    match on {
        Trigger::Schedule { cron, time_zone } => {
            format!("{} · {}", cron::describe(cron), time_zone.replace('_', " "))
        }
        Trigger::Event { event, r#where } => {
            let name = list.events.iter().find(|kind| kind.name == *event).map_or(event.as_str(), |kind| &kind.label);
            let filters = r#where.iter().map(|filter| format!("{}: {}", filter.fact, filter.like));
            std::iter::once(name.to_owned()).chain(filters).collect::<Vec<_>>().join(" · ")
        }
    }
}

pub fn load(client: &Client, project_id: &str) -> Option<AutomationList> {
    client.call::<ListAutomations>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

/// The ready-made automations that fit the project's code. The server leaves out those in use.
pub fn routines(client: &Client, project_id: &str) -> Vec<Routine> {
    client.call::<ListRoutines>(&GetProjectPayload { project_id: project_id.to_owned() }).unwrap_or_default()
}

/// A routine as it is turned on in one press: in the reader's own time (`ownTime`).
pub fn own_time(draft: &AutomationDraft) -> AutomationDraft {
    let on = match &draft.on {
        Trigger::Schedule { cron, .. } => Trigger::Schedule { cron: cron.clone(), time_zone: local_zone() },
        event => event.clone(),
    };
    AutomationDraft { on, ..draft.clone() }
}

fn runs_of(client: &Client, project_id: &str, id: &str) -> Option<Vec<AutomationRun>> {
    let payload = DeleteAutomationPayload { project_id: project_id.to_owned(), automation_id: id.to_owned() };
    client.call::<ListAutomationRuns>(&payload).ok()
}

fn project_of(s: &State) -> Option<String> {
    match &s.route {
        Route::Automations(id) => Some(id.clone()),
        _ => None,
    }
}

pub fn new_form(s: &mut State) {
    let Some(list) = &s.data.automations else { return };
    s.automations.form = Some(Form::new(list));
    s.automations.notice = None;
}

/// Fills the form in with a routine.
pub fn customize(s: &mut State, id: &str) {
    let Some(list) = &s.data.automations else { return };
    let Some(routine) = s.data.routines.iter().find(|item| item.id == id) else { return };
    s.automations.form = Some(Form { routine: Some(id.to_owned()), ..Form::of(None, &routine.draft, list) });
    s.automations.notice = None;
}

pub fn turn_on(s: &mut State, id: &str) {
    let Some(routine) = s.data.routines.iter().find(|item| item.id == id) else { return };
    store(s, false, None, own_time(&routine.draft), Some(id.to_owned()));
}

pub fn edit(s: &mut State, id: &str) {
    let Some(list) = &s.data.automations else { return };
    let Some(found) = list.automations.iter().find(|item| item.id == id) else { return };
    let draft = AutomationDraft {
        title: found.title.clone(),
        prompt: found.prompt.clone(),
        on: found.on.clone(),
        target: found.target,
        max_per_day: found.max_per_day,
    };
    s.automations.form = Some(Form::of(Some(id.to_owned()), &draft, list));
    s.automations.notice = None;
}

pub fn close_form(s: &mut State) {
    s.automations.form = None;
    s.automations.notice = None;
}

/// Runs a change, then reads the list and the open runs again.
fn change(s: &mut State, saved: bool, job: impl FnOnce(&Client, String) -> Result<(), String> + Send + 'static) {
    let Some(project_id) = project_of(s).filter(|_| !s.automations.busy) else { return };
    s.automations.busy = true;
    s.automations.notice = None;
    let shown = s.automations.shown.clone();
    run_job(s, move |client| {
        let done = job(client, project_id.clone());
        let runs = shown.and_then(|id| runs_of(client, &project_id, &id).map(|runs| (id, runs)));
        let list = load(client, &project_id);
        let routines = routines(client, &project_id);
        Update::Automations(News::Changed(Changed { done, saved, list, routines, runs }))
    });
}

pub fn save(s: &mut State) {
    let Some(form) = &s.automations.form else { return };
    if form.title.text.trim().is_empty() || form.prompt.text.trim().is_empty() {
        s.automations.notice = Some("Give the automation a title and a prompt.".into());
        return;
    }
    let (id, draft, routine) = (form.id.clone(), form.draft(), form.routine.clone());
    store(s, true, id, draft, routine);
}

fn store(
    s: &mut State,
    from_form: bool,
    automation_id: Option<String>,
    draft: AutomationDraft,
    routine: Option<String>,
) {
    change(s, from_form, move |client, project_id| {
        client
            .call::<SaveAutomation>(&SaveAutomationPayload {
                project_id,
                automation_id,
                draft,
                routine: routine.map(Some),
            })
            .map(drop)
            .map_err(|_| "Could not save".into())
    });
}

pub fn switch(s: &mut State, automation_id: String, enabled: bool) {
    change(s, false, move |client, project_id| {
        client
            .call::<SetAutomationEnabled>(&SetAutomationEnabledPayload { project_id, automation_id, enabled })
            .map(drop)
            .map_err(|_| "Could not save".into())
    });
}

pub fn run(s: &mut State, automation_id: String) {
    change(s, false, move |client, project_id| {
        client
            .call::<RunAutomation>(&DeleteAutomationPayload { project_id, automation_id })
            .map(drop)
            .map_err(|_| "Could not run it".into())
    });
}

pub fn delete(s: &mut State, automation_id: String) {
    s.automations.shown = None;
    change(s, false, move |client, project_id| {
        client
            .call::<DeleteAutomation>(&DeleteAutomationPayload { project_id, automation_id })
            .map(drop)
            .map_err(|_| "Could not delete it".into())
    });
}

/// Opens or closes an automation's details, and reads its runs.
pub fn toggle(s: &mut State, id: String) {
    s.automations.runs = None;
    if s.automations.shown.as_ref() == Some(&id) {
        s.automations.shown = None;
        return;
    }
    let Some(project_id) = project_of(s) else { return };
    s.automations.shown = Some(id.clone());
    run_job(s, move |client| {
        let runs = runs_of(client, &project_id, &id);
        Update::Automations(News::Runs(id, runs))
    });
}

pub fn toggle_log(s: &mut State) {
    s.automations.log_open = !s.automations.log_open;
    let Some(project_id) = project_of(s).filter(|_| s.automations.log_open) else { return };
    run_job(s, move |client| {
        Update::Automations(News::Events(client.call::<ListProjectEvents>(&GetProjectPayload { project_id }).ok()))
    });
}

/// Asks for the address that takes errors; `reset` makes a new one and stops the old one.
pub fn ask_address(s: &mut State, reset: bool) {
    let Some(project_id) = project_of(s) else { return };
    run_job(s, move |client| {
        let answer = client.call::<GetErrorAddress>(&GetErrorAddressPayload { project_id, reset });
        Update::Automations(News::Address(answer.ok().map(|answer| answer.url)))
    });
}

pub fn take(s: &mut State, news: News) {
    match news {
        News::Changed(Changed { done, saved, list, routines, runs }) => {
            s.automations.busy = false;
            s.page_is_old = true;
            if let Some(list) = list {
                s.data.automations = Some(list);
                s.data.routines = routines;
            }
            if let Some((id, runs)) = runs {
                take(s, News::Runs(id, Some(runs)));
            }
            match done {
                Ok(()) if saved => close_form(s),
                Ok(()) => {}
                Err(reason) => s.automations.notice = Some(reason),
            }
        }
        News::Runs(id, runs) => {
            if s.automations.shown.as_ref() == Some(&id) {
                s.automations.runs = runs.or_else(|| Some(Vec::new()));
            }
        }
        News::Events(events) => s.automations.events = events.or_else(|| Some(Vec::new())),
        News::Address(Some(url)) => {
            s.automations.address = Some(url);
            s.automations.notice = None;
        }
        News::Address(None) => s.automations.notice = Some("Could not get the address".into()),
    }
}

/// The next time of a schedule that is on; an event has none.
pub fn next(item: &Automation, now: f64) -> Option<String> {
    match &item.on {
        Trigger::Schedule { cron, time_zone } if item.enabled => Some(
            cron::next_run(cron, time_zone, now)
                .map_or_else(|| "No next run".into(), |at| format!("Next {}", cron::when(&at))),
        ),
        _ => None,
    }
}
