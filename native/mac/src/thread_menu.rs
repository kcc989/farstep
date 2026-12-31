//! The menu of a thread in the Threads panel (`ThreadMenu.ts`), which a right click opens: its rows,
//! and what the pointer and the keys do in it. `ui/thread_menu.rs` draws it.

use jiff::civil::Time;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan, ZonedDateTime};
use rune::{Key, KeyEvent, TextEdit, Tx};

use crate::app::{Route, State, Update, open_share_of, report};
use crate::beside::on_side;
use crate::generated::contract::{
    DeleteThread, DeleteThreadPayload, HideAttachments, HideAttachmentsPayload, Num, RemindThread, RemindThreadPayload,
    RenameThread, RenameThreadPayload, ResolveThread, ResolveThreadPayload, SetAutoFix, SetAutoFixPayload, StarThread,
    StarThreadPayload, ThreadReminder, ThreadState, ThreadSummary, WarmThread, WarmThreadPayload,
};
use crate::model_menu::Mark;
use crate::rpc::{Client, RpcError};

/// The lists that open beside the menu.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Side {
    Share,
    Remind,
}

/// The open menu.
#[derive(Debug, Clone, PartialEq)]
pub struct Menu {
    pub thread_id: String,
    /// The side of the app that it belongs to (`beside.rs`).
    pub right: bool,
    /// Where the person pressed, in the window.
    pub at: (f32, f32),
    /// Delete was picked, and the menu asks again.
    pub confirm: bool,
    pub side: Option<Side>,
    pub mark: Option<Mark>,
    /// Where the pointer was at its last move over a row.
    pointer: Option<(f32, f32)>,
}

/// What a row does.
#[derive(Debug, Clone, PartialEq)]
pub enum Act {
    Window,
    Open(Side),
    CopyLink,
    PublicLink,
    Read,
    Attachments,
    Rename,
    Pin,
    /// `None` takes the reminder away.
    Remind(Option<f64>),
    Resolve,
    Delete,
    DeleteNow,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub act: Act,
    pub name: &'static str,
    /// The key that picks it.
    pub key: Option<&'static str>,
    /// Gray, at the right.
    pub note: String,
    /// A line stands over it.
    pub first: bool,
}

pub struct Rows {
    pub main: Vec<Row>,
    /// The open list beside the menu.
    pub beside: Vec<Row>,
}

/// Reminders of another day come in the morning.
const MORNING: Time = Time::constant(9, 0, 0, 0);

/// The times that the menu offers.
fn times(now: &ZonedDateTime) -> Vec<(&'static str, ZonedDateTime)> {
    let morning = |days: i64| {
        now.date().checked_add(days.days()).ok()?.to_datetime(MORNING).to_zoned_datetime(now.time_zone().clone()).ok()
    };
    let offers = [
        ("In 3 hours", now.checked_add(3.hours()).ok()),
        ("Tomorrow", morning(1)),
        ("In 3 days", morning(3)),
        ("In a week", morning(7)),
    ];
    offers.into_iter().filter_map(|(name, at)| Some((name, at?))).collect()
}

/// "3:30 PM" today, "Fri 9:00 AM" this week, then "Jan 9".
fn text_of(at: &ZonedDateTime, now: &ZonedDateTime) -> String {
    let form = if at.date() == now.date() {
        "%-I:%M %p"
    } else if at.timestamp().as_second() - now.timestamp().as_second() > 6 * 24 * 60 * 60 {
        "%b %-d"
    } else {
        "%a %-I:%M %p"
    };
    at.strftime(form).to_string()
}

fn local(at: f64) -> Option<ZonedDateTime> {
    Some(Timestamp::from_millisecond(at as i64).ok()?.to_zoned_datetime(TimeZone::system()))
}

/// When a reminder comes, for the thread's row.
pub fn reminder_text(at: f64, now: f64) -> String {
    local(at).zip(local(now)).map(|(at, now)| text_of(&at, &now)).unwrap_or_default()
}

/// Set aside by the person: it needs nobody until its reminder is due (`isAside`).
pub fn is_aside(thread: &ThreadSummary) -> bool {
    thread.reminder.as_ref().is_some_and(|reminder| !reminder.due)
}

pub fn is_due(thread: &ThreadSummary) -> bool {
    thread.reminder.as_ref().is_some_and(|reminder| reminder.due)
}

/// The menu's rows; `None` when its thread is gone.
pub fn rows(s: &State, menu: &Menu) -> Option<Rows> {
    let s = if s.right == menu.right { s } else { s.beside.as_deref()? };
    let thread = s.data.threads.iter().find(|thread| thread.id == menu.thread_id)?;
    let row = |act, name, key| Row { act, name, key, note: String::new(), first: false };
    if menu.confirm {
        return Some(Rows { main: vec![row(Act::DeleteNow, "Delete thread", None)], beside: Vec::new() });
    }
    let resolved = thread.state == ThreadState::Resolved;
    let now = crate::changes::of(thread);
    let merged = crate::changes::earlier_of(thread)
        .iter()
        .chain(now.iter())
        .any(|change| change.state == crate::generated::contract::ChangeRequestState::Merged);
    let attached =
        merged || crate::changes::has_open(thread) || s.context.pages.iter().any(|page| page.thread_id == thread.id);
    let hidden = thread.attachments_hidden == Some(true);

    let mut own = Vec::new();
    if crate::changes::is_unread(thread) {
        own.push(row(Act::Read, "Mark as read", None));
    }
    if attached {
        own.push(row(Act::Attachments, if hidden { "Show attachments" } else { "Hide attachments" }, None));
    }
    own.push(row(Act::Rename, "Rename", Some("R")));
    own.push(row(Act::Pin, if thread.starred == Some(true) { "Unpin" } else { "Pin" }, Some("P")));
    if !resolved {
        let name = if thread.reminder.is_some() { "Change the reminder" } else { "Add a reminder" };
        own.push(row(Act::Open(Side::Remind), name, None));
    }
    own.push(row(Act::Resolve, if resolved { "Reopen" } else { "Resolve" }, Some("A")));
    own[0].first = true;

    let mut main = vec![row(Act::Window, "Open in new window", Some("O")), row(Act::Open(Side::Share), "Share", None)];
    main.append(&mut own);
    main.push(Row { first: true, ..row(Act::Delete, "Delete", Some("⌫")) });

    let beside = match menu.side {
        None => Vec::new(),
        Some(Side::Share) => vec![row(Act::CopyLink, "Copy link", None), row(Act::PublicLink, "Public link", None)],
        Some(Side::Remind) => {
            let now = local(s.now).unwrap_or_else(ZonedDateTime::now);
            let offer = |(name, at): (_, ZonedDateTime)| Row {
                note: text_of(&at, &now),
                ..row(Act::Remind(Some(at.timestamp().as_millisecond() as f64)), name, None)
            };
            let end = thread.reminder.as_ref().map(|reminder| {
                row(Act::Remind(None), if reminder.due { "Done" } else { "Remove the reminder" }, None)
            });
            times(&now).into_iter().map(offer).chain(end).collect()
        }
    };
    Some(Rows { main, beside })
}

/// Opens the menu of a thread where the person pressed.
pub fn open(s: &mut State, thread_id: String, at: (f32, f32)) {
    let menu = Menu { thread_id, right: s.right, at, confirm: false, side: None, mark: None, pointer: None };
    s.model_menu = None;
    s.thread_menu = Some(menu);
}

/// Changes a thread, then reads the page again.
fn change(
    s: &mut State,
    thread_id: &str,
    failure: &'static str,
    now: impl FnOnce(&mut ThreadSummary),
    call: impl FnOnce(&Client) -> Result<(), RpcError> + Send + 'static,
) {
    if let Some(thread) = s.data.threads.iter_mut().find(|thread| thread.id == thread_id) {
        now(thread);
    }
    let route = s.route.clone();
    report(s, failure, move |client| call(client).map(|()| Some(Update::Open(route))).map_err(drop));
}

/// Whether a thread fixes failing CI and review comments by itself: yes, until the owner says no.
pub fn auto_fixes(thread: &ThreadSummary) -> bool {
    thread.auto_fix != Some(false)
}

/// The switch on the card of a pull request.
pub fn set_auto_fix(s: &mut State, thread_id: String, on: bool) {
    if let Some(thread) = s.data.thread.as_mut().filter(|thread| thread.id == thread_id) {
        thread.auto_fix = Some(on);
    }
    let payload = SetAutoFixPayload { thread_id: thread_id.clone(), on };
    change(
        s,
        &thread_id,
        "Could not change auto-fix. Try again.",
        |thread| thread.auto_fix = Some(on),
        move |client| client.call::<SetAutoFix>(&payload).map(drop),
    );
}

/// Sets the reminder, or takes it away.
pub fn remind(s: &mut State, thread_id: String, at: Option<f64>) {
    let payload = RemindThreadPayload { thread_id: thread_id.clone(), at: at.map(Num) };
    let shown = at.map(|at| ThreadReminder { at: Num(at), due: false });
    change(
        s,
        &thread_id,
        "Could not save the reminder. Try again.",
        |thread| thread.reminder = shown,
        move |client| client.call::<RemindThread>(&payload),
    );
}

/// Saves the name typed in the row; an empty one changes nothing.
pub fn rename(s: &mut State) {
    let Some((thread_id, name)) = s.thread_name.take() else { return };
    let title = name.text.trim().to_owned();
    if title.is_empty() {
        return;
    }
    let payload = RenameThreadPayload { thread_id: thread_id.clone(), title: title.clone() };
    change(
        s,
        &thread_id,
        "Could not rename the thread. Try again.",
        |thread| thread.title = title,
        move |client| client.call::<RenameThread>(&payload),
    );
}

fn delete(s: &mut State, thread_id: String) {
    let shows = |s: &State| matches!(&s.route, Route::Thread(_, id) if *id == thread_id);
    if s.beside.as_deref().is_some_and(shows) {
        crate::beside::close(s);
    }
    crate::trail::forget(s, &thread_id);
    crate::thread_window::close(&thread_id);
    s.data.threads.retain(|thread| thread.id != thread_id);
    let route = s.route.clone();
    report(s, "Could not delete the thread. Try again.", move |client| {
        client.call::<DeleteThread>(&DeleteThreadPayload { thread_id: thread_id.clone() }).map_err(drop)?;
        crate::transcripts::deleted(&thread_id);
        Ok(Some(Update::Open(route)))
    });
}

/// A press on a row, or Return.
pub fn act(s: &mut State, act: &Act, tx: &mut Tx) {
    match act {
        Act::Open(side) => {
            if let Some(menu) = &mut s.thread_menu {
                menu.side = Some(*side);
            }
            return;
        }
        Act::Delete => {
            if let Some(menu) = &mut s.thread_menu {
                (menu.confirm, menu.side, menu.mark) = (true, None, None);
            }
            return;
        }
        _ => {}
    }
    let Some(menu) = s.thread_menu.take() else { return };
    on_side(s, menu.right, |s| {
        let id = menu.thread_id;
        let Some(thread) = s.data.threads.iter().find(|thread| thread.id == id).cloned() else { return };
        match act {
            Act::Window => crate::thread_window::open(s, thread.project_id, id),
            Act::CopyLink => match crate::config::web_url() {
                Some(web) => tx.copy(format!("{}/p/{}/t/{id}", web.trim_end_matches('/'), thread.project_id)),
                // The sheet asks for the web app's address.
                None => open_share_of(s, id),
            },
            Act::PublicLink => open_share_of(s, id),
            Act::Read => {
                let payload = WarmThreadPayload { thread_id: id.clone(), read: thread.unread, read_to: None };
                change(
                    s,
                    &id,
                    "Could not mark the thread as read. Try again.",
                    |thread| thread.unread = None,
                    move |client| client.call::<WarmThread>(&payload),
                );
            }
            Act::Attachments => {
                let hidden = thread.attachments_hidden != Some(true);
                let payload = HideAttachmentsPayload { thread_id: id.clone(), hidden };
                change(
                    s,
                    &id,
                    "Could not change the thread. Try again.",
                    |thread| thread.attachments_hidden = Some(hidden),
                    move |client| client.call::<HideAttachments>(&payload),
                );
            }
            Act::Rename => {
                let mut name = TextEdit::new(thread.title);
                // The first letter that the person types takes the place of the old name.
                (name.anchor, name.focus) = (0, name.text.len());
                s.thread_name = Some((id, name));
                tx.focus("thread-name", true);
            }
            Act::Pin => {
                let starred = thread.starred != Some(true);
                let payload = StarThreadPayload { thread_id: id.clone(), starred };
                change(
                    s,
                    &id,
                    "Could not save the pin. Try again.",
                    |thread| thread.starred = Some(starred),
                    move |client| client.call::<StarThread>(&payload),
                );
            }
            Act::Remind(at) => remind(s, id, *at),
            Act::Resolve => {
                let resolved = thread.state != ThreadState::Resolved;
                let payload = ResolveThreadPayload { thread_id: id.clone(), resolved, keep: None };
                change(
                    s,
                    &id,
                    "Could not change the thread. Try again.",
                    |thread| thread.state = if resolved { ThreadState::Resolved } else { ThreadState::Idle },
                    move |client| client.call::<ResolveThread>(&payload),
                );
            }
            Act::DeleteNow => delete(s, id),
            Act::Open(_) | Act::Delete => {}
        }
    });
}

/// The pointer moved over a row, to a point of the window.
pub fn over(s: &mut State, mark: Mark, act: &Act, to: (f32, f32)) {
    let Some(menu) = &mut s.thread_menu else { return };
    let from = menu.pointer.replace(to);
    let opens = if let Act::Open(side) = act { Some(*side) } else { None };
    if !mark.beside {
        // As in the model menu: a pointer on its way to the open list does not close it.
        let aside = from.is_none_or(|from| (to.0 - from.0).abs() >= (to.1 - from.1).abs());
        if menu.side.is_some() && menu.side != opens && aside {
            return;
        }
        menu.side = opens;
    }
    menu.mark = Some(mark);
}

/// The pointer left the menu. While a list is open beside it, the row of that list stays lit.
pub fn left(s: &mut State) {
    if let Some(menu) = &mut s.thread_menu
        && menu.side.is_none()
    {
        menu.mark = None;
    }
}

/// The key of a row, for the scripts and for the list that opens beside it.
pub fn row_key(mark: Mark) -> String {
    format!("thread-menu-{}{}", if mark.beside { "side-" } else { "" }, mark.at)
}

/// The keys while the menu is open: it takes them all, apart from those of the app's commands.
pub fn key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = s.thread_menu.clone() else { return false };
    let Some(rows) = rows(s, &menu) else {
        s.thread_menu = None;
        return false;
    };
    let list = |beside| if beside { &rows.beside } else { &rows.main };
    let lit = menu.mark.and_then(|mark| list(mark.beside).get(mark.at)).map(|row| row.act.clone());
    let mut next = menu.clone();
    let picks = |pressed: &str| {
        let row = rows.main.iter().find(|row| row.key.is_some_and(|key| key.eq_ignore_ascii_case(pressed)));
        row.filter(|_| menu.side.is_none()).map(|row| row.act.clone())
    };
    let picked = match &ev.key {
        Key::Command(_) => {
            s.thread_menu = None;
            return false;
        }
        Key::Escape => {
            s.thread_menu = None;
            return true;
        }
        Key::Up | Key::Down => {
            let beside = menu.mark.is_some_and(|mark| mark.beside);
            let count = list(beside).len();
            let at = match (menu.mark, ev.key == Key::Down) {
                (None, true) => 0,
                (None, false) => count - 1,
                (Some(mark), true) => (mark.at + 1) % count,
                (Some(mark), false) => (mark.at + count - 1) % count,
            };
            next.mark = Some(Mark { beside, at });
            if !beside {
                next.side = None;
            }
            None
        }
        Key::Left => {
            if let Some(side) = menu.side {
                let at = rows.main.iter().position(|row| row.act == Act::Open(side));
                (next.mark, next.side) = (at.map(|at| Mark { beside: false, at }), None);
            }
            None
        }
        Key::Right => lit.filter(|act| matches!(act, Act::Open(_))),
        Key::Enter => lit,
        Key::Text(text) if text == " " => lit,
        Key::Text(text) => picks(text),
        Key::Backspace | Key::Delete => picks("⌫"),
        _ => None,
    };
    match picked {
        Some(Act::Open(side)) => (next.side, next.mark) = (Some(side), Some(Mark { beside: true, at: 0 })),
        Some(picked) => {
            act(s, &picked, tx);
            return true;
        }
        None => {}
    }
    s.thread_menu = Some(next);
    true
}

#[cfg(test)]
mod tests {
    use super::{text_of, times};

    #[test]
    fn reminders_of_another_day_come_in_the_morning() {
        let now: jiff::ZonedDateTime = "2026-12-24T22:30:00-05:00[America/New_York]".parse().unwrap();
        let offers: Vec<_> = times(&now).iter().map(|(name, at)| (*name, text_of(at, &now))).collect();
        assert_eq!(
            offers,
            [
                ("In 3 hours", "Fri 1:30 AM".to_owned()),
                ("Tomorrow", "Fri 9:00 AM".to_owned()),
                ("In 3 days", "Sun 9:00 AM".to_owned()),
                ("In a week", "Dec 31".to_owned()),
            ]
        );
    }
}
