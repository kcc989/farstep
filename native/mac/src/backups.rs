//! Backups of the deployment (`client/Backup.ts`): `GET` and `POST {api}/backup`. The app makes them
//! and turns the daily one on. The key, the files and a restore are in the web app: a restore closes
//! the deployment for everyone, and the browser has the page that shows it.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::app::{Route, State};
use crate::files::{agent, with_access};
use crate::generated::contract::Role;

/// `Backup` in the contract. The newest is the first.
#[derive(Debug, Clone, Deserialize)]
pub struct Backup {
    pub at: f64,
}

/// `BackupJob` in the contract.
#[derive(Debug, Clone, Deserialize)]
pub struct Job {
    pub kind: String,
    pub step: String,
    pub part: f64,
    pub problem: Option<String>,
    pub halfway: bool,
}

impl Job {
    /// `isQuiet` in the contract: the data is still whole.
    pub fn quiet(&self) -> bool {
        !self.halfway && matches!(self.step.as_str(), "read" | "check" | "before")
    }
}

/// `BackupState` in the contract.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backups {
    pub backups: Vec<Backup>,
    pub daily: bool,
    pub key_saved: bool,
    pub job: Option<Job>,
}

/// What is known of one deployment.
#[derive(Debug, Clone, Default)]
pub struct Known {
    /// `None` for a person who may not see them, and for a deployment from before backups.
    pub state: Option<Backups>,
    pub error: Option<String>,
    /// A press waits for its answer.
    pub busy: bool,
    reading: bool,
    read_at: Option<Instant>,
}

/// By the address of the Api.
static KNOWN: Mutex<BTreeMap<String, Known>> = Mutex::new(BTreeMap::new());
/// There is news to draw.
static NEWS: AtomicBool = AtomicBool::new(false);

const EVERY: Duration = Duration::from_secs(60);
const EVERY_IN_JOB: Duration = Duration::from_secs(2);

fn with<T>(url: &str, act: impl FnOnce(&mut Known) -> T) -> T {
    let mut known = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner());
    act(known.entry(url.to_owned()).or_default())
}

/// What is known of the deployment in use.
pub fn here() -> Known {
    with(&crate::config::api_url(), |known| known.clone())
}

fn works(known: &Known) -> bool {
    let job = known.state.as_ref().and_then(|state| state.job.as_ref());
    job.is_some_and(|job| job.problem.is_none())
}

fn url() -> String {
    format!("{}/backup", crate::config::api_url())
}

fn bearer() -> String {
    format!("Bearer {}", crate::config::token().unwrap_or_default())
}

fn json_of<T: serde::de::DeserializeOwned>(response: &mut ureq::http::Response<ureq::Body>) -> Option<T> {
    serde_json::from_str(&response.body_mut().read_to_string().ok()?).ok()
}

/// `Err` when it did not answer, `Ok(None)` when it has no backups for this person.
fn read() -> Result<Option<Backups>, ()> {
    let request = with_access(agent().get(url())).header("authorization", bearer());
    let mut response = request.call().map_err(drop)?;
    match response.status().as_u16() {
        200 => json_of(&mut response).map(Some).ok_or(()),
        500.. => Err(()),
        _ => Ok(None),
    }
}

/// `BackupAnswer` in the contract.
#[derive(Deserialize)]
struct Answer {
    problem: Option<String>,
    state: Backups,
}

fn ask(what: &Value) -> Option<Answer> {
    let request = with_access(agent().post(url())).header("authorization", bearer());
    let mut response = request.header("content-type", "application/json").send(what.to_string()).ok()?;
    response.status().is_success().then(|| json_of(&mut response)).flatten()
}

/// Each poll: reads them while their page is on show. Returns whether there is news to draw.
pub fn track(s: &State) -> bool {
    let url = crate::config::api_url();
    let shows = s.route == Route::General && s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
    let due = shows
        && with(&url, |known| {
            let wait = if works(known) { EVERY_IN_JOB } else { EVERY };
            let due = !known.reading && !known.busy && known.read_at.is_none_or(|at| at.elapsed() >= wait);
            known.reading |= due;
            due
        });
    if due {
        let waker = s.live.waker();
        crate::config::spawn(move || {
            let answer = read();
            let again = with(&url, |known| {
                if let Ok(state) = answer {
                    known.state = state;
                }
                known.read_at = Some(Instant::now());
                works(known)
            });
            NEWS.store(true, Ordering::SeqCst);
            if let Some(wake) = &waker {
                wake();
            }
            if again {
                std::thread::sleep(EVERY_IN_JOB);
            }
            with(&url, |known| known.reading = false);
            if let Some(wake) = waker.filter(|_| again) {
                wake();
            }
        });
    }
    NEWS.swap(false, Ordering::SeqCst)
}

fn press(s: &State, what: Value) {
    let url = crate::config::api_url();
    let free = with(&url, |known| {
        known.error = None;
        !std::mem::replace(&mut known.busy, true)
    });
    if !free {
        return;
    }
    let waker = s.live.waker();
    crate::config::spawn(move || {
        let answer = ask(&what);
        with(&url, |known| {
            known.busy = false;
            known.read_at = Some(Instant::now());
            match answer {
                Some(Answer { problem, state }) => {
                    known.error = problem;
                    known.state = Some(state);
                }
                None => known.error = Some("Farstep did not answer. Try again.".into()),
            }
        });
        NEWS.store(true, Ordering::SeqCst);
        if let Some(wake) = waker {
            wake();
        }
    });
}

pub fn make(s: &mut State) {
    press(s, json!({ "_tag": "Make" }));
}

pub fn again(s: &mut State) {
    press(s, json!({ "_tag": "Again" }));
}

/// Forgets a job that stopped before it changed anything.
pub fn dismiss(s: &mut State) {
    press(s, json!({ "_tag": "Dismiss" }));
}

pub fn daily(s: &mut State, on: bool) {
    press(s, json!({ "_tag": "Daily", "on": on }));
}

/// Reads them before it returns, for the headless scenes.
pub fn show_now() {
    let state = read().ok().flatten();
    with(&crate::config::api_url(), |known| {
        known.state = state;
        known.read_at = Some(Instant::now());
    });
}
