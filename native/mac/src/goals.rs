//! The project's goal (`Goal.ts`): what its card holds, and the calls that only a person makes.

use rune::{TextEdit, Tx};

use crate::app::{Route, State, Update, run_jobs};
use crate::generated::contract::{
    ActOnGoal, ActOnGoalPayload, GetGoal, GetProjectPayload, Goal, GoalAction, GoalLimits, GoalPhase, GoalState,
    GoalWork, Num, SaveGoal, SaveGoalPayload,
};
use crate::integrations::error_text;
use crate::rpc::Client;

/// The form of the card: the criteria one on each line, and the limits as text.
pub struct Form {
    pub outcome: TextEdit,
    pub criteria: TextEdit,
    pub cost: TextEdit,
    pub hours: TextEdit,
    pub threads: TextEdit,
}

#[derive(Default)]
pub struct Card {
    /// The state of the goal in which the person opened or closed the card.
    pub toggled: Option<String>,
    pub form: Option<Form>,
    /// The person pressed Stop once: the next press stops it.
    pub stopping: bool,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

/// What a job of the card brought back.
pub enum News {
    Read(Option<Goal>),
    Changed(Result<Option<Goal>, String>),
}

/// The goal, or `Err` when the server did not say.
pub fn read(client: &Client, project_id: &str) -> Result<Option<Goal>, ()> {
    client.call::<GetGoal>(&GetProjectPayload { project_id: project_id.to_owned() }).map_err(drop)
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route != Route::Project(project_id.to_owned()) {
        return;
    }
    match news {
        // An answer from before a change would show the old state for a moment.
        News::Read(goal) => {
            if !s.goal.busy {
                s.data.goal = goal;
            }
        }
        News::Changed(result) => {
            s.goal.busy = false;
            match result {
                Ok(goal) => {
                    s.data.goal = goal;
                    s.goal.form = None;
                }
                // What the person wrote stays in its form.
                Err(reason) => s.goal.notice = Some(reason),
            }
        }
    }
}

fn state_key(goal: &Goal) -> String {
    format!("{}:{:?}", goal.id, goal.state)
}

/// It opens by itself when the person has to decide. A press turns that around (`isOpen`).
pub fn is_open(s: &State, goal: &Goal) -> bool {
    let asks = matches!(goal.state, GoalState::Proposed | GoalState::Paused);
    asks != (s.goal.toggled.as_deref() == Some(state_key(goal).as_str()))
}

pub fn toggle(s: &mut State) {
    let Some(at) = s.data.goal.as_ref().map(state_key) else { return };
    let toggled = (s.goal.toggled.as_ref() != Some(&at)).then_some(at);
    s.goal = Card { toggled, busy: s.goal.busy, ..Card::default() };
}

pub fn at_limit(goal: &Goal) -> bool {
    goal.spent_usd.0 >= goal.limits.cost_usd.0 || goal.worked_ms.0 >= goal.limits.hours.0 * 3_600_000.0
}

pub fn edit(s: &mut State, tx: &mut Tx) {
    let Some(goal) = &s.data.goal else { return };
    let criteria: Vec<&str> = goal.criteria.iter().map(|item| item.text.as_str()).collect();
    s.goal.form = Some(Form {
        outcome: TextEdit::new(goal.outcome.clone()),
        criteria: TextEdit::new(criteria.join("\n")),
        cost: TextEdit::new(goal.limits.cost_usd.0.to_string()),
        hours: TextEdit::new(goal.limits.hours.0.to_string()),
        threads: TextEdit::new(goal.limits.threads.0.to_string()),
    });
    s.goal.stopping = false;
    s.goal.notice = None;
    tx.focus("goal-outcome", false);
}

pub fn close_form(s: &mut State) {
    s.goal.form = None;
    s.goal.notice = None;
}

/// Runs one change at a time.
fn change(s: &mut State, job: impl FnOnce(&Client, String) -> Result<Option<Goal>, String> + Send + 'static) {
    let Some(id) = s.route.project_id().map(str::to_owned).filter(|_| !s.goal.busy) else { return };
    s.goal.busy = true;
    s.goal.stopping = false;
    s.goal.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, id.clone());
        send(Update::Goal(id, News::Changed(result)));
    });
}

const NOT_SAVED: &str = "Could not save. Try again.";

fn store(s: &mut State, outcome: String, criteria: Vec<String>, limits: GoalLimits, start: bool) {
    let Some(goal_id) = s.data.goal.as_ref().map(|goal| goal.id.clone()) else { return };
    change(s, move |client, project_id| {
        let payload = SaveGoalPayload { project_id, goal_id: Some(goal_id), outcome, criteria, limits, start };
        client.call::<SaveGoal>(&payload).map(Some).map_err(|e| error_text(e, NOT_SAVED))
    });
}

/// The number that was typed, or 0, which the server refuses with the reason.
fn number(edit: &TextEdit) -> Num {
    Num(edit.text.trim().parse().ok().filter(|value: &f64| value.is_finite()).unwrap_or(0.0))
}

/// Saves the form. The server says what is wrong with it (`goalProblem`).
pub fn save(s: &mut State, start: bool) {
    let Some(form) = &s.goal.form else { return };
    let limits =
        GoalLimits { cost_usd: number(&form.cost), hours: number(&form.hours), threads: number(&form.threads) };
    let criteria = form.criteria.text.lines().map(str::to_owned).collect();
    let outcome = form.outcome.text.clone();
    store(s, outcome, criteria, limits, start);
}

/// Starts the goal as it was proposed.
pub fn start(s: &mut State) {
    let Some(goal) = &s.data.goal else { return };
    let criteria = goal.criteria.iter().map(|item| item.text.clone()).collect();
    let (outcome, limits) = (goal.outcome.clone(), goal.limits.clone());
    store(s, outcome, criteria, limits, true);
}

pub fn act(s: &mut State, action: GoalAction) {
    let Some(goal_id) = s.data.goal.as_ref().map(|goal| goal.id.clone()) else { return };
    change(s, move |client, project_id| {
        let payload = ActOnGoalPayload { project_id, goal_id, action };
        client.call::<ActOnGoal>(&payload).map_err(|e| error_text(e, NOT_SAVED))
    });
}

/// An issue's place in the goal, in the words that the card shows (`phaseLabel`).
pub fn phase_label(work: &GoalWork) -> String {
    let text = match work.phase {
        GoalPhase::Done => "Done",
        GoalPhase::Running => "Working",
        GoalPhase::Review => "Ready to merge",
        GoalPhase::Waiting => "Needs you",
        GoalPhase::Stuck => "Stuck",
        GoalPhase::Ready => "Next",
        GoalPhase::Blocked => {
            let numbers: Vec<String> = work.waits_for.iter().map(|number| format!("#{}", number.0)).collect();
            return format!("Waits for {}", numbers.join(", "));
        }
    };
    text.into()
}

pub fn count(goal: &Goal, phase: GoalPhase) -> usize {
    goal.work.iter().filter(|item| item.phase == phase).count()
}

/// What happens now, in one line (`goalStatus`).
pub fn status(goal: &Goal) -> String {
    let text = match goal.state {
        GoalState::Proposed => "Proposed",
        GoalState::Done => "Goal met",
        GoalState::Stopped => "Stopped",
        GoalState::Paused => "Paused",
        GoalState::Active if goal.planning => "Planning",
        GoalState::Active if goal.check_thread_id.is_some() => "Checking the criteria",
        GoalState::Active => match (count(goal, GoalPhase::Running), count(goal, GoalPhase::Review)) {
            (running, _) if running > 0 => return format!("{running} working"),
            _ if count(goal, GoalPhase::Waiting) > 0 => "Needs you",
            (_, review) if review > 0 => return format!("{review} to merge"),
            _ => "Starting",
        },
    };
    text.into()
}
