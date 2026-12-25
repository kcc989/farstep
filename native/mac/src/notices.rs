//! System notifications (`NotificationFeed` in `Feeds.ts`): a thread waits on the person, or work is
//! ready for review. They come from all deployments that this Mac is signed in to, also while the
//! window is closed. The app asks each server every few seconds, and holds no connection open: a Mac
//! that slept then hears at once what it missed.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rune::AppHandle;
use rune_notify::Permission;

use crate::app::{Route, State, client};
use crate::config::{self, Deployment};
use crate::generated::contract::{ListNotifications, Notification, NotificationKind};

const EVERY: Duration = Duration::from_secs(15);

/// After a long sleep only the newest show; the inbox has them all.
const AT_ONCE: usize = 5;

/// A window of the app has the keys: the person sees there what happens.
static IN_FRONT: AtomicBool = AtomicBool::new(true);

static PERMISSION: Mutex<Permission> = Mutex::new(Permission::Unavailable);

fn note_permission(now: Permission) {
    if let Ok(mut permission) = PERMISSION.lock() {
        *permission = now;
    }
}

/// macOS does not let the app notify, and only the person can change that.
pub fn blocked() -> bool {
    PERMISSION.lock().is_ok_and(|permission| *permission == Permission::Denied)
}

pub fn focused(focused: bool) {
    IN_FRONT.store(focused, Ordering::SeqCst);
    // The person can come from System Settings.
    if focused && !rune_notify::is_headless() {
        rune_notify::permission(note_permission);
    }
}

/// Whether this Mac wants notifications of a kind. All are on until turned off.
pub fn wants(kind: NotificationKind) -> bool {
    let saved = config::read();
    let off = match kind {
        NotificationKind::WaitingOnYou => saved.no_waiting_notices,
        NotificationKind::ReadyForReview => saved.no_review_notices,
    };
    off != Some(true)
}

pub fn flip(kind: NotificationKind) {
    let off = wants(kind).then_some(true);
    let mut saved = config::read();
    match kind {
        NotificationKind::WaitingOnYou => saved.no_waiting_notices = off,
        NotificationKind::ReadyForReview => saved.no_review_notices = off,
    }
    let _unsaved = config::write(&saved);
    if off.is_none() {
        rune_notify::request_permission(note_permission);
    }
}

/// A click on a notification shows its thread. macOS hands over the click that opened the app only
/// when this runs before the app does.
pub fn listen(app: AppHandle<State>) {
    rune_notify::on_click(move |click| {
        let (Some(project), Some(thread)) = (click.get("project"), click.get("thread")) else { return };
        let route = Route::Thread(project.to_owned(), thread.to_owned());
        let deployment = click.get("deployment").map(str::to_owned);
        app.open();
        app.update(move |s: &mut State, _| visit(s, deployment, route));
    });
}

fn visit(s: &mut State, deployment: Option<String>, route: Route) {
    let saved = config::read();
    if saved.here.id != deployment {
        // It was signed out since.
        if !saved.others.iter().any(|other| other.id == deployment) {
            return;
        }
        crate::deployments::switch(s, deployment);
    }
    crate::beside::go(s, route);
}

/// Looks for news for as long as the app runs.
pub fn follow() {
    if rune_notify::is_headless() {
        return;
    }
    std::thread::spawn(|| {
        let mut known = Known::default();
        let mut asked = false;
        loop {
            for deployment in crate::deployments::list() {
                let Some(news) = news_of(&deployment, &mut known) else { continue };
                // Only once there is a sign-in: before it there is nothing to tell. macOS asks one time.
                if !asked && [NotificationKind::WaitingOnYou, NotificationKind::ReadyForReview].into_iter().any(wants) {
                    asked = true;
                    rune_notify::request_permission(note_permission);
                }
                if IN_FRONT.load(Ordering::SeqCst) {
                    continue;
                }
                let elsewhere = config::read().here.id != deployment.id;
                for note in news.iter().filter(|note| wants(note.kind)) {
                    rune_notify::post(&shown(note, &deployment, elsewhere));
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

fn news_of(deployment: &Deployment, known: &mut Known) -> Option<Vec<Notification>> {
    let (server, notes) = config::on(deployment.clone(), || {
        let token = config::token()?;
        // A server that does not answer is asked again later.
        let notes = client().call::<ListNotifications>(&()).ok()?;
        Some(((config::api_url(), token), notes))
    })?;
    Some(known.news(server, notes))
}

fn shown(note: &Notification, deployment: &Deployment, elsewhere: bool) -> rune_notify::Notification {
    let body = if elsewhere { format!("{}: {}", deployment.label(), note.body) } else { note.body.clone() };
    let shown = rune_notify::Notification::new(&note.id, &note.title)
        .body(body)
        .info("project", &note.project_id)
        .info("thread", &note.thread_id);
    match &deployment.id {
        Some(id) => shown.info("deployment", id),
        None => shown,
    }
}

/// The notifications that each sign-in had at the last look, by the server and the token.
#[derive(Default)]
struct Known(HashMap<(String, String), HashSet<String>>);

impl Known {
    /// What came since the last look, the oldest first. Nothing at the first one: the app was not
    /// open then, and the inbox shows what still waits.
    fn news(&mut self, server: (String, String), notes: Vec<Notification>) -> Vec<Notification> {
        let ids = notes.iter().map(|note| note.id.clone()).collect();
        let Some(before) = self.0.insert(server, ids) else { return Vec::new() };
        let mut news: Vec<_> = notes.into_iter().filter(|note| !before.contains(&note.id)).collect();
        news.drain(..news.len().saturating_sub(AT_ONCE));
        news
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes(ids: std::ops::Range<u32>) -> Vec<Notification> {
        let note = |id: u32| {
            serde_json::from_value(serde_json::json!({
                "id": format!("n{id}"), "kind": "WaitingOnYou", "projectId": "p", "threadId": "t",
                "title": "Export", "body": "Which format?", "at": id,
            }))
            .unwrap()
        };
        ids.map(note).collect()
    }

    fn ids(notes: &[Notification]) -> Vec<&str> {
        notes.iter().map(|note| note.id.as_str()).collect()
    }

    #[test]
    fn tells_only_what_came_while_the_app_ran() {
        let server = |token: &str| ("https://a.example".to_owned(), token.to_owned());
        let mut known = Known::default();
        assert!(known.news(server("one"), notes(0..3)).is_empty());
        assert_eq!(ids(&known.news(server("one"), notes(1..5))), ["n3", "n4"]);
        assert!(known.news(server("one"), notes(1..5)).is_empty());
        // Another person on the same server starts from what is there.
        assert!(known.news(server("two"), notes(0..9)).is_empty());
        // A Mac that slept for long.
        assert_eq!(ids(&known.news(server("one"), notes(5..40))), ["n35", "n36", "n37", "n38", "n39"]);
    }
}
