//! What does not fit when the app or the deployment got its new version first (docs/versions.md).
//!
//! The app updates itself, and a deployment is updated by its owner, so either can be ahead.
//! `rpc.rs` reads past what it does not know and notes here which of the two is older.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::app::State;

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
    /// The app looked for its own newer build because of `older`.
    looked: bool,
}

/// By the address of the Api.
static KNOWN: Mutex<BTreeMap<String, Known>> = Mutex::new(BTreeMap::new());
/// There is news to draw.
static NEWS: AtomicBool = AtomicBool::new(false);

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

/// Each poll: a deployment that is ahead means that a newer build of the app is out. Returns
/// whether there is news to draw.
pub fn track(s: &mut State) -> bool {
    let news = NEWS.swap(false, Ordering::SeqCst);
    let look = news
        && with(&crate::config::api_url(), |known| {
            known.older == Some(Older::App) && !std::mem::replace(&mut known.looked, true)
        });
    if look {
        crate::update::check_now(s);
    }
    news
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
