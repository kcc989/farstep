//! The session inspector of a chat (`Inspector.ts` in the web app): what fills its context, each
//! model call, and the prompt. It reads again by itself while it is on show.

use std::collections::HashSet;
use std::time::Duration;

use rune::Tx;

use crate::app::{State, Update, now_ms, run_job, thread_on_show};
use crate::generated::contract::{InspectThread, InspectThreadPayload, ThreadInspection};
use crate::rpc::Client;

/// As often as the web app.
const EVERY_MS: f64 = 10_000.0;

/// What was read, and the thread that it is about. An error: it could not be read.
pub struct News(String, Result<Box<ThreadInspection>, ()>);

#[derive(Default)]
pub struct Panel {
    pub open: bool,
    reading: bool,
    /// The thread that `found` is about, and when it was asked for.
    asked: Option<(String, f64)>,
    pub found: Option<Result<Box<ThreadInspection>, ()>>,
    /// The rows that a person opened, or closed where the row is open at first.
    pub turned: HashSet<String>,
    /// All runs show, and not only the newest.
    pub older: bool,
}

/// If it stands in place of the chat: the review pane, the browser and a page stand beside it.
pub fn on_show(s: &State) -> bool {
    s.inspector.open && s.review.is_none() && s.browser.is_none() && s.side_chat.is_none() && s.page.open.is_none()
}

pub fn toggle(s: &mut State) {
    let open = !on_show(s);
    crate::review::close(s);
    crate::page::close(s);
    s.pulls = false;
    s.attempts.on = false;
    s.inspector.open = open;
}

pub fn turn(s: &mut State, key: &str) {
    if !s.inspector.turned.remove(key) {
        s.inspector.turned.insert(key.to_owned());
    }
}

fn ask(client: &Client, thread_id: String) -> News {
    let found = client.call::<InspectThread>(&InspectThreadPayload { thread_id: thread_id.clone() });
    News(thread_id, found.map(Box::new).map_err(drop))
}

/// Each poll: reads it when it opens, and again after a while.
pub fn track(s: &mut State, tx: &mut Tx) {
    if !on_show(s) || s.inspector.reading {
        return;
    }
    let Some(id) = thread_on_show(s) else { return };
    if let Some((_, at)) = s.inspector.asked.as_ref().filter(|(asked, _)| *asked == id) {
        let left = at + EVERY_MS - now_ms();
        if left > 0.0 {
            tx.wake_after(Duration::from_millis(left as u64 + 10));
            return;
        }
    } else {
        s.inspector.found = None;
    }
    s.inspector.asked = Some((id.clone(), now_ms()));
    s.inspector.reading = true;
    run_job(s, move |client| Update::Inspected(ask(client, id)));
}

pub fn take(s: &mut State, News(thread_id, found): News) {
    s.inspector.reading = false;
    let same = s.inspector.asked.as_ref().is_some_and(|(asked, _)| *asked == thread_id);
    // What is on show stays when it could not be read again.
    if same && (found.is_ok() || !matches!(s.inspector.found, Some(Ok(_)))) {
        s.inspector.found = Some(found);
    }
}

/// The screen loads again, so the answer to an earlier job does not come.
pub fn read_again(s: &mut State) {
    s.inspector.reading = false;
    s.inspector.asked = s.inspector.asked.take().map(|(id, _)| (id, 0.0));
}

/// `track` for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client) {
    s.inspector.open = true;
    if let Some(id) = thread_on_show(s) {
        s.inspector.asked = Some((id.clone(), now_ms()));
        take(s, ask(client, id));
    }
}

/// Reads the session again after it did not load.
pub fn try_again(s: &mut State) {
    s.inspector.found = None;
    read_again(s);
}
