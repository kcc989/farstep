//! The number on the Dock icon (`Waiting.ts` for the web app's icon): what the Inbox row of the sidebar
//! counts, added up for all deployments that this Mac is signed in to, as their notifications are.
//! With nothing that needs the person there is no number. It also changes while the window is closed.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use rune::AppHandle;
use rune::taskbar::set_app_badge;

use crate::app::{State, client};
use crate::config::{self, Deployment};
use crate::rpc::RpcError;

/// How often the inboxes of the deployments that are not in use are read.
const EVERY: Duration = Duration::from_secs(20);

struct Counts {
    /// By `Deployment::id`.
    of: BTreeMap<Option<String>, usize>,
    /// What the Dock shows. A new app shows nothing.
    shown: usize,
}

static COUNTS: Mutex<Counts> = Mutex::new(Counts { of: BTreeMap::new(), shown: 0 });

/// What needs the person in a deployment, as far as the app knows.
pub fn count_of(id: &Option<String>) -> usize {
    COUNTS.lock().map_or(0, |counts| counts.of.get(id).copied().unwrap_or(0))
}

/// Reads the inboxes of the other deployments for as long as the app runs. The page reads the one
/// of the deployment in use.
pub fn follow(app: AppHandle<State>) {
    std::thread::spawn(move || {
        loop {
            for deployment in config::read().others {
                let Some(count) = read(&deployment) else { continue };
                if let Ok(mut counts) = COUNTS.lock() {
                    counts.of.insert(deployment.id, count);
                }
            }
            // `show` runs then, also with no window.
            app.wake();
            std::thread::sleep(EVERY);
        }
    });
}

/// `None` for a server that does not answer: the last number stays.
fn read(deployment: &Deployment) -> Option<usize> {
    config::on(deployment.clone(), || {
        config::token()?;
        match client().call::<crate::generated::contract::GetInbox>(&()) {
            Ok(inbox) => Some(crate::inbox::count_in(&inbox)),
            // Signed out there, or too old to have an inbox.
            Err(RpcError::Denied(_) | RpcError::Defect(_)) => Some(0),
            Err(_) => None,
        }
    })
}

/// Each poll: the Dock shows what is known now.
pub fn show(s: &State) {
    // A window with one thread does not follow the inbox.
    if s.alone.is_some() {
        return;
    }
    let page = crate::beside::sides(s).0;
    let here = match s.deployments.as_slice() {
        [one] => one.id.clone(),
        _ => config::here().id,
    };
    let Ok(mut counts) = COUNTS.lock() else { return };
    let loaded = page.inbox.now.is_some();
    if loaded {
        counts.of.insert(here.clone(), crate::inbox::count(page));
    }
    // One that was signed out counts no more.
    counts.of.retain(|id, _| {
        (loaded && *id == here) || s.deployments.iter().any(|one| one.id == *id && one.token.is_some())
    });
    let all = counts.of.values().sum();
    if counts.shown != all && set_app_badge(u32::try_from(all).ok()).is_ok() {
        counts.shown = all;
    }
}
