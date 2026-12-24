//! Merging (`Merging.ts`): the merge rule and the grant in the project's settings, and the queue in
//! the Threads panel. What they hold, and the calls that change it. The server checks all of it.

use rune::TextEdit;

use crate::app::{State, Update, run_jobs};
use crate::generated::contract::{
    AnswerBrokenMerge, AnswerBrokenMergePayload, AnswerBrokenMergePayloadAnswer, GetMerges, GetProjectPayload,
    GrantMerges, GrantMergesPayload, LandThread, MergeRecord, MergeRecordAfter, MergeRule, MergeRuleMode, Merges, Num,
    QueueMerge, QueueMergePayload, SaveMergeRule, SaveMergeRulePayload, WatchThreadPayload,
};
use crate::integrations::error_text;
use crate::rpc::Client;

const HOUR: f64 = 60.0 * 60_000.0;

pub struct Panel {
    /// The repository whose rule is on show; `None`: the rule of the project.
    pub scope: Option<String>,
    pub hours: u8,
    /// A grant also for the files that always ask.
    pub all_paths: bool,
    pub lines: TextEdit,
    pub paths: TextEdit,
    /// The last merges are on show.
    pub records: bool,
    pub notice: Option<String>,
    /// A change runs: the buttons wait.
    pub busy: bool,
}

impl Default for Panel {
    fn default() -> Self {
        Self {
            scope: None,
            hours: 3,
            all_paths: false,
            lines: TextEdit::default(),
            paths: TextEdit::default(),
            records: false,
            notice: None,
            busy: false,
        }
    }
}

/// What a job brought back: the project's merges as they are now, or why the change failed.
pub enum News {
    Listed(Merges),
    Changed(Result<Merges, String>),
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
    }
    s.data.merges = Some(now);
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route.project_id() != Some(project_id) {
        return;
    }
    match news {
        News::Listed(now) => show(s, project_id, now),
        News::Changed(result) => {
            s.merging.busy = false;
            match result {
                Ok(now) => {
                    show(s, project_id, now);
                    fill(s);
                }
                // What the person wrote stays in its field.
                Err(reason) => s.merging.notice = Some(reason),
            }
        }
    }
}

/// The rule on show. A repository without its own follows the project.
pub fn rule(s: &State) -> Option<&MergeRule> {
    let rules = &s.data.merges.as_ref()?.rules;
    let own = s.merging.scope.as_ref().and_then(|slug| rules.repositories.get(slug));
    Some(own.unwrap_or(&rules.project))
}

/// Whether the rule on show can change here: the project's, or a repository's own.
pub fn is_own(s: &State) -> bool {
    s.merging
        .scope
        .as_ref()
        .is_none_or(|slug| s.data.merges.as_ref().is_some_and(|now| now.rules.repositories.contains_key(slug)))
}

fn lines_of(rule: &MergeRule) -> String {
    rule.max_lines.map(|lines| lines.0.to_string()).unwrap_or_default()
}

/// Puts the rule on show into its text fields.
pub fn fill(s: &mut State) {
    let Some((lines, paths)) = rule(s).map(|rule| (lines_of(rule), rule.ask_paths.join("\n"))) else { return };
    s.merging.lines = TextEdit::new(lines);
    s.merging.paths = TextEdit::new(paths);
}

/// Whether the text fields hold something that is not saved.
pub fn typed(s: &State) -> bool {
    rule(s).is_some_and(|rule| {
        s.merging.lines.text.trim() != lines_of(rule) || paths_in(&s.merging.paths.text) != rule.ask_paths
    })
}

fn paths_in(text: &str) -> Vec<String> {
    let mut paths: Vec<String> = Vec::new();
    for path in text.lines().map(str::trim).filter(|path| !path.is_empty()) {
        if !paths.iter().any(|known| known == path) {
            paths.push(path.to_owned());
        }
    }
    paths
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

fn save(s: &mut State, rule: Option<MergeRule>) {
    let repository = s.merging.scope.clone();
    change(s, move |client, project_id| {
        let payload = SaveMergeRulePayload { project_id, repository, rule };
        client.call::<SaveMergeRule>(&payload).map_err(|e| error_text(e, FAILED))
    });
}

pub fn pick_scope(s: &mut State, scope: Option<String>) {
    s.merging.scope = scope;
    s.merging.notice = None;
    fill(s);
}

/// Gives the repository on show a rule of its own, or lets it follow the project again.
pub fn set_own(s: &mut State, own: bool) {
    let next = if own { rule(s).cloned() } else { None };
    if s.merging.scope.is_some() && next.is_some() == own {
        save(s, next);
    }
}

pub fn set_mode(s: &mut State, mode: MergeRuleMode) {
    if let Some(rule) = rule(s).cloned().filter(|rule| rule.mode != mode) {
        save(s, Some(MergeRule { mode, ..rule }));
    }
}

pub fn toggle_checks(s: &mut State) {
    if let Some(rule) = rule(s).cloned() {
        save(s, Some(MergeRule { needs_checks: !rule.needs_checks, ..rule }));
    }
}

pub fn toggle_proof(s: &mut State) {
    if let Some(rule) = rule(s).cloned() {
        save(s, Some(MergeRule { needs_proof: !rule.needs_proof, ..rule }));
    }
}

/// Saves the size limit and the files that always ask.
pub fn save_typed(s: &mut State) {
    let Some(rule) = rule(s).cloned() else { return };
    let text = s.merging.lines.text.trim();
    let max_lines = match text.parse::<u32>() {
        _ if text.is_empty() => None,
        Ok(lines) if lines > 0 => Some(Num(f64::from(lines))),
        _ => {
            s.merging.notice = Some("The size limit must be a whole number of lines, 1 or more.".into());
            return;
        }
    };
    let ask_paths = paths_in(&s.merging.paths.text);
    save(s, Some(MergeRule { max_lines, ask_paths, ..rule }));
}

pub fn grant(s: &mut State) {
    // A minute less: a clock that is a little ahead must not pass the limit.
    let until =
        Some(Num(jiff::Timestamp::now().as_millisecond() as f64 + f64::from(s.merging.hours) * HOUR - 60_000.0));
    let all_paths = s.merging.all_paths;
    set_grant(s, until, all_paths);
}

pub fn end_grant(s: &mut State) {
    set_grant(s, None, false);
}

fn set_grant(s: &mut State, until: Option<Num>, all_paths: bool) {
    change(s, move |client, project_id| {
        let payload = GrantMergesPayload { project_id, until, all_paths };
        client.call::<GrantMerges>(&payload).map_err(|e| error_text(e, FAILED))
    });
}

/// Merges a thread's changes, for a person who sees their checks and reviews.
pub fn merge(s: &mut State, thread_id: String) {
    change(s, move |client, project_id| {
        client.call::<LandThread>(&WatchThreadPayload { thread_id }).map_err(|e| error_text(e, FAILED))?;
        client.call::<GetMerges>(&GetProjectPayload { project_id }).map_err(|e| error_text(e, FAILED))
    });
}

/// Puts a thread's changes in the queue, or takes them out.
pub fn queue(s: &mut State, thread_id: String, on: bool) {
    change(s, move |client, _| {
        client.call::<QueueMerge>(&QueueMergePayload { thread_id, on }).map_err(|e| error_text(e, FAILED))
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
    use super::paths_in;

    #[test]
    fn reads_one_pattern_from_each_line() {
        assert_eq!(paths_in(" a/** \n\nb\na/**\n"), ["a/**", "b"]);
    }
}
