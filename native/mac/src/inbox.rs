//! The inbox (`Inbox.ts`): what needs the person, of all projects. An item goes away when nothing
//! waits for them any more. The view is `ui/inbox.rs`.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use crate::app::{Route, State, Update, now_ms, run_jobs};
use crate::generated::contract::{
    AgentEditAction, AnswerApproval, AnswerApprovalPayload, AnswerBrokenMerge, AnswerBrokenMergePayload,
    AnswerBrokenMergePayloadAnswer, AnswerMcpInput, AnswerMcpInputPayload, DecideAgentEdit, DecideAgentEditPayload,
    EntryApprovalDoneDecision, EntryMcpInputDoneAction, GetInbox, Inbox, InboxDeedKind, InboxGroup, InboxItem,
    InboxItemDismissed, InboxPast, InboxUnread, ListInboxHistory, McpInputAnswer, McpInputAnswerContent, Num,
    QueueMerge, QueueMergePayload, ReadAllThreads, RemindThread, RemindThreadPayload, ResumeThread,
    ResumeThreadPayload, SetInboxLater, SetInboxLaterPayload, WarmThread, WarmThreadPayload,
};
use crate::integrations::error_text;
use crate::rpc::{Client, RpcError};

/// How often the inbox is read again.
const EVERY: Duration = Duration::from_secs(20);

/// An answer takes a moment to reach the thread. Until then the item must not come back.
const ANSWER_MS: f64 = 30_000.0;

struct Answered {
    id: String,
    version: String,
    at: f64,
}

#[derive(Default)]
pub struct Page {
    /// `None`: not read, or the deployment is too old to have one.
    pub now: Option<Inbox>,
    /// What the person answered a moment ago.
    answered: Vec<Answered>,
    /// "Suggested by your agents" is open.
    pub suggested: bool,
    /// "Later" is open.
    pub later: bool,
    /// The History tab is open.
    pub history: bool,
    /// What is over. `None`: not read yet.
    pub past: Option<Vec<InboxPast>>,
    /// The deployment is too old to have a history.
    pub no_past: bool,
    /// The list did not load, and there is no older one.
    pub unread: bool,
    /// The history did not load.
    pub past_failed: bool,
    /// The item whose answer did not arrive, and why.
    pub failed: Option<(String, String)>,
}

/// What a job brought back.
pub enum News {
    Listed(Inbox),
    Past(Vec<InboxPast>),
    NoPast,
    PastFailed,
    Unread,
    Failed(String, String),
}

pub fn read(client: &Client) -> Option<Inbox> {
    client.call::<GetInbox>(&()).ok()
}

fn read_past(client: &Client) -> Option<News> {
    match client.call::<ListInboxHistory>(&()) {
        Ok(all) => Some(News::Past(all.items)),
        // An older deployment: to ask again gives the same.
        Err(RpcError::Defect(_) | RpcError::Denied(_)) => Some(News::NoPast),
        Err(_) => Some(News::PastFailed),
    }
}

/// Shows the History tab, or what is open.
pub fn show_history(s: &mut State, on: bool) {
    s.inbox.history = on;
    s.inbox.past_failed = false;
    if on {
        run_jobs(s, |client, send| {
            if let Some(news) = read_past(client) {
                send(Update::Inbox(news));
            }
        });
    }
}

/// Reads the inbox now and then again and again, while the screen of this `generation` is on show.
pub fn follow(current: Arc<AtomicU64>, send: impl Fn(Update) -> bool + Send + 'static) {
    let generation = current.load(Ordering::SeqCst);
    crate::config::spawn(move || {
        let client = crate::app::client();
        while current.load(Ordering::SeqCst) == generation {
            match client.call::<GetInbox>(&()) {
                Ok(now) => {
                    send(Update::Inbox(News::Listed(now)));
                }
                // An older deployment has no inbox: to ask again gives the same.
                Err(RpcError::Defect(_) | RpcError::Denied(_)) => {
                    send(Update::Inbox(News::Unread));
                    return;
                }
                Err(_) => {
                    send(Update::Inbox(News::Unread));
                }
            }
            std::thread::sleep(EVERY);
        }
    });
}

pub fn take(s: &mut State, news: News) {
    match news {
        News::Listed(now) => {
            s.inbox.now = Some(now);
            // What left the list is in the history now.
            if s.inbox.history && s.route == Route::Inbox {
                show_history(s, true);
            }
        }
        News::Past(items) => s.inbox.past = Some(items),
        News::NoPast => s.inbox.no_past = true,
        News::Unread => s.inbox.unread = true,
        News::PastFailed => s.inbox.past_failed = true,
        News::Failed(id, reason) => {
            s.inbox.answered.retain(|item| if id == ALL_READ { !item.id.starts_with(ALL_READ) } else { item.id != id });
            s.inbox.failed = Some((id, reason));
        }
    }
}

/// The items on show: without those that the person answered a moment ago.
pub fn items(s: &State) -> Vec<&InboxItem> {
    let gone = |item: &InboxItem| was_answered(s, &item.id, &item.version);
    s.inbox.now.iter().flat_map(|now| &now.items).filter(|item| !gone(item)).collect()
}

/// "You answered 6 questions and approved 2 changes today." (`didToday`). `None`: nothing today.
pub fn did_today(inbox: &Inbox, now: f64) -> Option<String> {
    let zone = jiff::tz::TimeZone::system();
    let day = |ms: f64| {
        let at = jiff::Timestamp::from_millisecond(ms as i64).ok()?;
        Some(at.to_zoned_datetime(zone.clone()).date())
    };
    let today = day(now)?;
    let part = |kind: InboxDeedKind, verb: &str, what: &str| {
        let all = inbox.did.iter().flatten();
        let total = all.filter(|deed| deed.kind == kind && day(deed.at.0) == Some(today)).count();
        (total > 0).then(|| format!("{verb} {total} {what}{}", if total == 1 { "" } else { "s" }))
    };
    let parts: Vec<_> =
        [part(InboxDeedKind::Answered, "answered", "question"), part(InboxDeedKind::Approved, "approved", "change")]
            .into_iter()
            .flatten()
            .collect();
    (!parts.is_empty()).then(|| format!("You {} today.", parts.join(" and ")))
}

/// The number on the Inbox row: what waits for the person and what is there to read, each thing once
/// (`inboxCount`). Suggestions can wait for ever, so one counts only while its answer is unread.
pub fn count(s: &State) -> usize {
    unread(s).len() + items(s).into_iter().filter(|item| counts(item, is_new(s, item))).count()
}

fn counts(item: &InboxItem, new: bool) -> bool {
    !item.later && (item.group != InboxGroup::Suggested || new)
}

/// The same number for a deployment that is not in use.
pub fn count_in(inbox: &Inbox) -> usize {
    let items = inbox.items.iter().filter(|item| counts(item, item.unread == Some(true)));
    inbox.unread.iter().flatten().count() + items.count()
}

/// The answers that nobody read yet, the newest first. They ask for nothing.
pub fn unread(s: &State) -> Vec<&InboxUnread> {
    let gone = |one: &InboxUnread| was_read(s, &one.thread_id, one.at);
    s.inbox.now.iter().flat_map(|now| now.unread.iter().flatten()).filter(|one| !gone(one)).collect()
}

/// The person marked this answer as read a moment ago.
fn was_read(s: &State, thread_id: &str, at: Num) -> bool {
    let (id, version) = unread_key(thread_id, at);
    was_answered(s, &id, &version)
}

/// Whether the person answered `id` a moment ago. After that it shows again, if the server still has it.
fn was_answered(s: &State, id: &str, version: &str) -> bool {
    let is_it = |done: &&Answered| done.id == id && done.version == version && s.now - done.at < ANSWER_MS;
    let done = s.inbox.answered.iter().find(is_it);
    done.inspect(|done| crate::ages::until(done.at + ANSWER_MS)).is_some()
}

/// The unread answer of an item, if it has one. An older deployment does not say when it came.
pub fn answer_of(item: &InboxItem) -> Option<(&String, Num)> {
    item.thread_id.as_ref().zip(item.unread_at).filter(|_| item.unread == Some(true))
}

/// The item has an answer that nobody read yet.
pub fn is_new(s: &State, item: &InboxItem) -> bool {
    item.unread == Some(true) && answer_of(item).is_none_or(|(thread_id, at)| !was_read(s, thread_id, at))
}

/// There is something for "Mark all as read".
pub fn has_unread(s: &State) -> bool {
    !unread(s).is_empty() || items(s).into_iter().any(|item| is_new(s, item))
}

/// What `answered` and `failed` know an unread answer by.
pub fn unread_key(thread_id: &str, at: Num) -> (String, String) {
    (format!("{ALL_READ}{thread_id}"), at.0.to_string())
}

/// What `failed` knows "Mark all as read" by. The key of each unread answer starts with it.
pub const ALL_READ: &str = "unread:";

/// The person saw every answer, in all threads of all projects.
pub fn read_all(s: &mut State) {
    let of_items = items(s).into_iter().filter_map(answer_of).map(|(id, at)| unread_key(id, at));
    let keys: Vec<_> = unread(s).into_iter().map(|one| unread_key(&one.thread_id, one.at)).chain(of_items).collect();
    let at = now_ms();
    s.inbox.answered.retain(|done| at - done.at < ANSWER_MS && keys.iter().all(|(id, _)| *id != done.id));
    s.inbox.answered.extend(keys.into_iter().map(|(id, version)| Answered { id, version, at }));
    run(s, ALL_READ.to_owned(), |client| client.call::<ReadAllThreads>(&()));
}

/// The person saw the answer that came at `until`, in the thread or in this list.
pub fn read_answer(s: &mut State, thread_id: String, until: Num) {
    let (id, version) = unread_key(&thread_id, until);
    let payload = WarmThreadPayload { thread_id, read: Some(until), read_to: None };
    leave(s, id, version, move |client| client.call::<WarmThread>(&payload));
}

const FAILED: &str = "Could not send the answer. Try again.";

/// Runs `call`, then reads the inbox again.
fn run(s: &mut State, id: String, call: impl FnOnce(&Client) -> Result<(), RpcError> + Send + 'static) {
    s.inbox.failed = None;
    run_jobs(s, move |client, send| {
        if let Err(error) = call(client) {
            let words = if id == ALL_READ { "Could not mark all as read. Try again." } else { FAILED };
            send(Update::Inbox(News::Failed(id, error_text(error, words))));
        }
        if let Some(now) = read(client) {
            send(Update::Inbox(News::Listed(now)));
        }
    });
}

/// The item leaves the list at once, and comes back if the answer does not arrive.
fn answer(s: &mut State, item: &InboxItem, call: impl FnOnce(&Client) -> Result<(), RpcError> + Send + 'static) {
    leave(s, item.id.clone(), item.version.clone(), call);
}

fn leave(
    s: &mut State,
    id: String,
    version: String,
    call: impl FnOnce(&Client) -> Result<(), RpcError> + Send + 'static,
) {
    let at = now_ms();
    s.inbox.answered.retain(|done| done.id != id && at - done.at < ANSWER_MS);
    s.inbox.answered.push(Answered { id: id.clone(), version, at });
    run(s, id, call);
}

/// Picks one of the answers that a question offers.
pub fn choose(s: &mut State, item: &InboxItem, choice: &str) {
    let (Some(thread_id), Some(ask)) = (item.thread_id.clone(), &item.ask) else { return };
    let content = BTreeMap::from([("answer".to_owned(), McpInputAnswerContent::V0(choice.to_owned()))]);
    let given = McpInputAnswer { action: EntryMcpInputDoneAction::Accept, content: Some(content) };
    let answers = BTreeMap::from([("answer".to_owned(), given)]);
    let payload = AnswerMcpInputPayload { thread_id, input_id: ask.id.clone(), answers };
    answer(s, item, move |client| client.call::<AnswerMcpInput>(&payload).map(|_| ()));
}

pub fn decide(s: &mut State, item: &InboxItem, decision: EntryApprovalDoneDecision) {
    let (Some(thread_id), Some(ask)) = (item.thread_id.clone(), &item.ask) else { return };
    let payload = AnswerApprovalPayload { thread_id, approval_id: ask.id.clone(), decision, reason: None };
    answer(s, item, move |client| client.call::<AnswerApproval>(&payload).map(|_| ()));
}

pub fn merge(s: &mut State, item: &InboxItem) {
    let Some(thread_id) = item.thread_id.clone() else { return };
    let payload = QueueMergePayload { thread_id, on: true, after_reviews: None };
    answer(s, item, move |client| client.call::<QueueMerge>(&payload).map(|_| ()));
}

/// Gives the agent the turn that ended with an error again.
pub fn try_again(s: &mut State, item: &InboxItem) {
    let Some(thread_id) = item.thread_id.clone() else { return };
    let payload = ResumeThreadPayload { thread_id };
    answer(s, item, move |client| client.call::<ResumeThread>(&payload).map(|_| ()));
}

/// The person is done with a reminder that was due.
pub fn finish_reminder(s: &mut State, item: &InboxItem) {
    let Some(thread_id) = item.thread_id.clone() else { return };
    let payload = RemindThreadPayload { thread_id, at: None };
    answer(s, item, move |client| client.call::<RemindThread>(&payload));
}

/// What happens after a merge that broke the default branch.
pub fn revert(s: &mut State, item: &InboxItem, how: AnswerBrokenMergePayloadAnswer) {
    let Some(record_id) = item.r#ref.clone() else { return };
    let payload = AnswerBrokenMergePayload { project_id: item.project_id.clone(), record_id, answer: how };
    answer(s, item, move |client| client.call::<AnswerBrokenMerge>(&payload).map(|_| ()));
}

pub fn decide_edit(s: &mut State, item: &InboxItem, action: AgentEditAction) {
    let Some(edit_id) = item.r#ref.clone() else { return };
    let payload = DecideAgentEditPayload { project_id: item.project_id.clone(), edit_id, action };
    answer(s, item, move |client| client.call::<DecideAgentEdit>(&payload).map(|_| ()));
}

/// Where the person puts an item. None of these answers it.
#[derive(Clone, Copy, PartialEq)]
pub enum Put {
    /// Back in the list.
    Back,
    /// Away for a day, or until it changes.
    Later,
    /// Away until there is something new.
    Dismissed,
}

pub fn put(s: &mut State, item: &InboxItem, to: Put) {
    let later = to != Put::Back;
    let dismiss = (to == Put::Dismissed).then_some(true);
    let payload = SetInboxLaterPayload { id: item.id.clone(), version: item.version.clone(), later, dismiss };
    let known = s.inbox.now.iter_mut().flat_map(|now| &mut now.items).find(|known| known.id == item.id);
    if let Some(known) = known {
        known.later = later;
        // The server says what stays open.
        known.dismissed = dismiss.map(|_| InboxItemDismissed { at: Num(now_ms()), says: String::new() });
    }
    run(s, item.id.clone(), move |client| client.call::<SetInboxLater>(&payload));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answered_item_stays_away_until_it_changes_or_the_answer_fails() {
        let item = |version: &str| {
            serde_json::json!({
                "id": "a", "version": version, "group": "waiting", "kind": "stopped", "projectId": "p",
                "threadId": "t", "title": "t", "text": null, "note": null, "ask": null, "change": null, "url": null,
                "ref": null, "threads": 1, "later": false, "at": 1,
            })
        };
        let inbox = |version: &str| {
            let all = serde_json::json!({ "items": [item(version)], "working": 0, "workingProjects": 0 });
            News::Listed(serde_json::from_value(all).unwrap())
        };
        let mut s = State { now: 1.0, ..State::default() };
        take(&mut s, inbox("1"));
        assert_eq!(count(&s), 1);

        s.inbox.answered.push(Answered { id: "a".into(), version: "1".into(), at: 1.0 });
        take(&mut s, inbox("1"));
        assert_eq!(count(&s), 0);
        take(&mut s, inbox("2"));
        assert_eq!(count(&s), 1);

        take(&mut s, inbox("1"));
        take(&mut s, News::Failed("a".into(), "no".into()));
        assert_eq!(count(&s), 1);
    }
}
