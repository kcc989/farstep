//! The version of the deployment: what is newer, the update that an admin starts here
//! (`DeploymentUpdate.ts`), and what does not fit when the app or the deployment got its new
//! version first.
//!
//! The app updates itself, and a deployment is updated by its owner, so either can be ahead.
//! `rpc.rs` reads past what it does not know and notes here which of the two is older.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::app::State;
use crate::generated::contract::{
    CancelUpdate, DeploymentUpdate, EmptyPayload, GetUpdate, GetUpdatePayload, KeepUpdateSignIn,
    KeepUpdateSignInPayload, Role, StartUpdate, UpdateState,
};
use crate::rpc::{Client, RpcError};

/// Which of the two is behind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Older {
    App,
    Deployment,
}

/// What is known of one deployment.
#[derive(Debug, Clone, Default)]
pub struct Known {
    /// The version on its answers. `None` for one from before versions.
    version: Option<String>,
    pub older: Option<Older>,
    /// Only an admin gets it, and only from a deployment that has this.
    pub update: Option<DeploymentUpdate>,
    pub error: Option<String>,
    /// A press waits for its answer.
    pub busy: bool,
    reading: bool,
    read_at: Option<Instant>,
    /// The app looked for its own newer build because of `older`.
    looked: bool,
}

/// By the address of the Api.
static KNOWN: Mutex<BTreeMap<String, Known>> = Mutex::new(BTreeMap::new());
/// There is news to draw.
static NEWS: AtomicBool = AtomicBool::new(false);

const EVERY: Duration = Duration::from_secs(30 * 60);
/// While an update goes on. The deployment can stop answering for a moment then.
const EVERY_IN_RUN: Duration = Duration::from_secs(3);

fn with<T>(url: &str, act: impl FnOnce(&mut Known) -> T) -> T {
    let mut known = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner());
    act(known.entry(url.trim_end_matches('/').to_owned()).or_default())
}

/// What is known of the deployment in use.
pub fn here() -> Known {
    with(&crate::config::api_url(), |known| known.clone())
}

/// Each answer says its version. With another one, what did not fit may fit now.
pub fn answered(url: &str, version: Option<&str>) {
    with(url, |known| {
        if version.is_some() && known.version.as_deref() != version {
            known.version = version.map(str::to_owned);
            if known.older.take().is_some() {
                NEWS.store(true, Ordering::SeqCst);
            }
        }
    });
}

/// Notes that the app and the deployment do not fit.
pub fn mismatch(url: &str, older: Older) {
    with(url, |known| {
        if known.older.is_none() {
            known.older = Some(older);
            known.looked = false;
            NEWS.store(true, Ordering::SeqCst);
        }
    });
}

fn running(update: Option<&DeploymentUpdate>) -> bool {
    let run = update.and_then(|update| update.run.as_ref());
    run.is_some_and(|run| matches!(run.state, UpdateState::Approve | UpdateState::Working))
}

fn read(client: &Client, refresh: bool) -> Result<DeploymentUpdate, RpcError> {
    client.call::<GetUpdate>(&GetUpdatePayload { refresh })
}

/// Each poll: reads what is newer when it is time. Returns whether there is news to draw.
pub fn track(s: &mut State) -> bool {
    let url = crate::config::api_url();
    let look = with(&url, |known| known.older == Some(Older::App) && !std::mem::replace(&mut known.looked, true));
    if look {
        crate::update::check_now(s);
    }
    let admin = s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
    let due = admin
        && with(&url, |known| {
            let wait = if running(known.update.as_ref()) { EVERY_IN_RUN } else { EVERY };
            let due = !known.reading && known.read_at.is_none_or(|at| at.elapsed() >= wait);
            known.reading |= due;
            due
        });
    if due {
        let waker = s.live.waker();
        crate::config::spawn(move || {
            let answer = read(&crate::app::client(), false);
            let again = with(&url, |known| {
                // A deployment that is being replaced does not answer: keep what it said last.
                if let Ok(update) = answer {
                    known.update = Some(update);
                }
                known.read_at = Some(Instant::now());
                running(known.update.as_ref())
            });
            NEWS.store(true, Ordering::SeqCst);
            if let Some(wake) = &waker {
                wake();
            }
            if again {
                std::thread::sleep(EVERY_IN_RUN);
            }
            with(&url, |known| known.reading = false);
            if let Some(wake) = waker.filter(|_| again) {
                wake();
            }
        });
    }
    NEWS.swap(false, Ordering::SeqCst)
}

fn press(s: &mut State, failed: &'static str, call: fn(&Client) -> Result<DeploymentUpdate, RpcError>) {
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
        let answer = call(&crate::app::client());
        with(&url, |known| {
            known.busy = false;
            known.read_at = Some(Instant::now());
            match answer {
                Ok(update) => known.update = Some(update),
                Err(error) => known.error = Some(crate::integrations::error_text(error, failed)),
            }
        });
        NEWS.store(true, Ordering::SeqCst);
        if let Some(wake) = waker {
            wake();
        }
    });
}

/// Update: asks Cloudflare for the approval page. Nothing changes before the approval.
pub fn start(s: &mut State) {
    press(s, "Could not start. Try again.", |client| client.call::<StartUpdate>(&EmptyPayload {}));
}

/// Keeps the sign-in to Cloudflare for the next updates, or removes it.
pub fn keep_sign_in(s: &mut State, keep: bool) {
    let failed = "Could not save. Try again.";
    if keep {
        press(s, failed, |client| client.call::<KeepUpdateSignIn>(&KeepUpdateSignInPayload { keep: true }));
    } else {
        press(s, failed, |client| client.call::<KeepUpdateSignIn>(&KeepUpdateSignInPayload { keep: false }));
    }
}

/// Stops the wait for the approval, or closes the message of an update that ended.
pub fn cancel(s: &mut State) {
    press(s, "Farstep did not answer. Try again.", |client| client.call::<CancelUpdate>(&EmptyPayload {}));
}

/// Looks for a newer version of both. Only an admin can ask the deployment.
pub fn look(s: &mut State) {
    crate::update::check_now(s);
    if s.data.me.as_ref().is_none_or(|me| me.role != Role::Admin) {
        return;
    }
    press(s, "Could not look. Try again.", |client| read(client, true));
}

/// Reads it before it returns, for the headless scenes.
pub fn show_now(client: &Client) {
    let update = read(client, false).ok();
    with(&crate::config::api_url(), |known| {
        known.update = update;
        known.read_at = Some(Instant::now());
    });
}

#[cfg(test)]
mod tests {
    use super::{Older, answered, mismatch, with};

    #[test]
    fn a_new_version_of_the_deployment_starts_again() {
        let url = "http://version-test";
        let older = || with(url, |known| known.older);
        mismatch(url, Older::Deployment);
        // A deployment from before versions says none.
        answered(url, None);
        assert_eq!(older(), Some(Older::Deployment));
        answered(url, Some("a"));
        assert_eq!(older(), None);
        mismatch(url, Older::App);
        answered(url, Some("a"));
        assert_eq!(older(), Some(Older::App));
        answered(url, Some("b"));
        assert_eq!(older(), None);
    }
}
