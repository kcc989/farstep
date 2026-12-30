//! Merging (`Merging.ts`): the merge rule in the project's settings, and the queue in the
//! Threads panel. What they hold, and the calls that change it. The server checks all of it.

use crate::app::{Data, State, ThreadRows, Update, run_jobs, thread_rows};
use crate::generated::contract::{
    AnswerBrokenMerge, AnswerBrokenMergePayload, AnswerBrokenMergePayloadAnswer, GetMerges, GetProjectPayload,
    LandThread, LandThreadPayload, MergeRecord, MergeRecordAfter, MergeRule, MergeRuleMode, MergeRules, Merges,
    QueueMerge, QueueMergePayload, SaveMergeRule, SaveMergeRulePayload,
};
use crate::integrations::error_text;
use crate::rpc::Client;

#[derive(Default)]
pub struct Panel {
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
    /// The thread whose merge a person wants to force: its card asks once more.
    pub forcing: Option<String>,
}

/// What a job brought back: the project's merges as they are now, or why the change failed.
pub enum News {
    Listed(Merges),
    Changed(Result<Merges, String>),
    /// The threads, read again because the ones on show were older than the merges.
    Threads(ThreadRows),
}

pub fn list(client: &Client, project_id: &str) -> Option<Merges> {
    client.call::<GetMerges>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

/// Reads the queue again now: a turn of the chat on show started or ended, and an answer or an agent
/// can have put a change in it.
pub fn refresh(s: &mut State) {
    let Some(id) = s.route.project_id().map(str::to_owned) else { return };
    run_jobs(s, move |client, send| {
        if let Some(now) = list(client, &id) {
            send(Update::Merges(id, News::Listed(now)));
        }
    });
}

/// Both sides of the window show the same queue.
fn show(s: &mut State, project_id: &str, now: Merges) {
    if let Some(other) = s.beside.as_mut().filter(|other| other.route.project_id() == Some(project_id)) {
        other.data.merges = Some(now.clone());
        mark(&mut other.data);
    }
    s.data.merges = Some(now);
    if mark(&mut s.data) {
        read_threads(s);
    }
}

/// Marks what merged since the threads were read, in the list and in the thread on show. Returns
/// whether the list had such a change.
pub fn mark(data: &mut Data) -> bool {
    let Some(merges) = &data.merges else { return false };
    crate::changes::mark_merged(data.thread.as_mut_slice(), &merges.records);
    crate::changes::mark_merged(&mut data.threads, &merges.records)
}

/// Puts a new list of threads on show.
pub fn show_threads(data: &mut Data, (threads, checks, reviews): ThreadRows) {
    data.threads = threads;
    data.change_checks = checks;
    data.change_reviews = reviews;
    mark(data);
}

/// Reads the threads again now, and not only with the next round of the rows.
fn read_threads(s: &mut State) {
    let Some(id) = s.route.project_id().map(str::to_owned) else { return };
    run_jobs(s, move |client, send| {
        if let Some(rows) = thread_rows(client, &id) {
            send(Update::Merges(id, News::Threads(rows)));
        }
    });
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route.project_id() != Some(project_id) {
        return;
    }
    match news {
        News::Listed(now) => show(s, project_id, now),
        News::Threads(rows) => show_threads(&mut s.data, rows),
        News::Changed(result) => {
            s.merging.busy = false;
            match result {
                Ok(now) => show(s, project_id, now),
                Err(reason) => s.merging.notice = Some(reason),
            }
            // The row that the person pressed can be old: the change merged or closed elsewhere.
            read_threads(s);
        }
    }
}

/// Runs one change at a time.
fn change(s: &mut State, job: impl FnOnce(&Client, String) -> Result<Merges, String> + Send + 'static) {
    let Some(id) = s.route.project_id().map(str::to_owned).filter(|_| !s.merging.busy) else { return };
    s.merging.busy = true;
    s.merging.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, id.clone());
        send(Update::Merges(id, News::Changed(result)));
    });
}

const FAILED: &str = "Could not save. Try again.";

/// The rules that let changes merge by themselves, of the project (`None`) and of its repositories.
pub fn automatic(rules: &MergeRules) -> Vec<(Option<String>, MergeRule)> {
    let own = rules.repositories.iter().map(|(slug, rule)| (Some(slug.clone()), rule.clone()));
    std::iter::once((None, rules.project.clone()))
        .chain(own)
        .filter(|(_, rule)| rule.mode == MergeRuleMode::Auto)
        .collect()
}

/// Asks a person for each merge again. The conditions stay for a later "auto".
pub fn ask_again(s: &mut State) {
    let Some(rules) = s.data.merges.as_ref().map(|now| automatic(&now.rules)) else { return };
    change(s, move |client, project_id| {
        for (repository, rule) in rules {
            let rule = Some(MergeRule { mode: MergeRuleMode::Ask, ..rule });
            let payload = SaveMergeRulePayload { project_id: project_id.clone(), repository, rule };
            client.call::<SaveMergeRule>(&payload).map_err(|e| error_text(e, FAILED))?;
        }
        client.call::<GetMerges>(&GetProjectPayload { project_id }).map_err(|e| error_text(e, FAILED))
    });
}

/// The files that a sentence names; the rest is a number.
const FILES_NAMED: usize = 3;

/// What a rule does, in words (`mergeRuleText`).
pub fn rule_text(rule: &MergeRule) -> String {
    if rule.mode == MergeRuleMode::Ask {
        return "You say yes to each merge.".to_owned();
    }
    let mut asks: Vec<String> = Vec::new();
    if rule.needs_checks {
        asks.push("has no checks".into());
    }
    if rule.needs_proof {
        asks.push("is not proved to work by the Verifier".into());
    }
    if let Some(lines) = &rule.max_lines {
        asks.push(format!("changes more than {} lines", lines.0));
    }
    let more = rule.ask_paths.len().saturating_sub(FILES_NAMED);
    if more > 0 {
        asks.push(format!("changes {} and {more} more", rule.ask_paths[..FILES_NAMED].join(", ")));
    } else if !rule.ask_paths.is_empty() {
        asks.push(format!("changes {}", rule.ask_paths.join(", ")));
    }
    let does = "A change merges by itself when its thread is done, its checks passed and no review has an open high \
                finding.";
    if asks.is_empty() { does.to_owned() } else { format!("{does} It still asks you when it {}.", asks.join(", or ")) }
}

/// Merges a thread's changes, for a person who sees their checks and reviews.
pub fn merge(s: &mut State, thread_id: String) {
    land(s, thread_id, None);
}

/// Merges a thread's changes as they are. It waits for no checks and no reviews.
pub fn force(s: &mut State, thread_id: String) {
    s.merging.forcing = None;
    land(s, thread_id, Some(Some(true)));
}

fn land(s: &mut State, thread_id: String, force: Option<Option<bool>>) {
    change(s, move |client, project_id| {
        client.call::<LandThread>(&LandThreadPayload { thread_id, force }).map_err(|e| error_text(e, FAILED))?;
        client.call::<GetMerges>(&GetProjectPayload { project_id }).map_err(|e| error_text(e, FAILED))
    });
}

/// Merges a thread's changes when the reviews that run now pass.
pub fn merge_when_verified(s: &mut State, thread_id: String) {
    change(s, move |client, _| {
        let payload = QueueMergePayload { thread_id, on: true, after_reviews: Some(Some(true)) };
        client.call::<QueueMerge>(&payload).map_err(|e| error_text(e, FAILED))
    });
}

/// Puts a thread's changes in the queue, or takes them out.
pub fn queue(s: &mut State, thread_id: String, on: bool) {
    change(s, move |client, _| {
        let payload = QueueMergePayload { thread_id, on, after_reviews: None };
        client.call::<QueueMerge>(&payload).map_err(|e| error_text(e, FAILED))
    });
}

pub fn answer(s: &mut State, record_id: String, answer: AnswerBrokenMergePayloadAnswer) {
    change(s, move |client, project_id| {
        let payload = AnswerBrokenMergePayload { project_id, record_id, answer };
        client.call::<AnswerBrokenMerge>(&payload).map_err(|e| error_text(e, FAILED))
    });
}

/// A merge that broke the default branch, and nothing fixed it yet (`isBroken`).
pub fn is_broken(record: &MergeRecord) -> bool {
    record.after == MergeRecordAfter::Failed && !record.dismissed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::contract::Num;

    #[test]
    fn says_a_rule_in_the_words_of_the_web_app() {
        let paths = |count: usize| (0..count).map(|index| format!("{index}/**")).collect::<Vec<_>>();
        let rule = |mode, max_lines, ask_paths| MergeRule {
            mode,
            needs_checks: false,
            needs_proof: false,
            max_lines,
            ask_paths,
        };
        assert_eq!(rule_text(&rule(MergeRuleMode::Ask, None, paths(5))), "You say yes to each merge.");
        let text = rule_text(&rule(MergeRuleMode::Auto, Some(Num(1000.0)), paths(5)));
        assert!(
            text.ends_with(
                "It still asks you when it changes more than 1000 lines, or changes 0/**, 1/**, 2/** and 2 more."
            ),
            "{text}"
        );
        assert!(rule_text(&rule(MergeRuleMode::Auto, None, paths(0))).ends_with("finding."));
    }
}
