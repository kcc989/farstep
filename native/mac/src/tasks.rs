//! The agent's own task list, read from the tool calls that keep it (`ui/Tasks.ts`). Claude
//! Code sends the whole list (TodoWrite) or one task at a time (TaskCreate, TaskUpdate); Codex
//! and the agents that run in Farstep send the whole list (update_plan).

use serde_json::Value;

use crate::generated::contract::Entry;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    Waiting,
    Working,
    Done,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Task {
    pub title: String,
    pub state: Progress,
}

fn state_of(status: &str) -> Progress {
    match status {
        "completed" | "done" => Progress::Done,
        "in_progress" => Progress::Working,
        _ => Progress::Waiting,
    }
}

/// The whole list of a TodoWrite or update_plan call, or nothing while its input is not complete.
fn list_of(input: &str) -> Option<Vec<Task>> {
    let input: Value = serde_json::from_str(input).ok()?;
    let items = input.get("todos").or_else(|| input.get("plan"))?.as_array()?;
    items
        .iter()
        .map(|item| {
            let text = |key: &str| item.get(key).and_then(Value::as_str);
            let state = state_of(text("status")?);
            let now = text("activeForm").filter(|_| state == Progress::Working);
            Some(Task { title: now.or_else(|| text("content")).or_else(|| text("step"))?.to_owned(), state })
        })
        .collect()
}

/// The tasks as they are now, for the turn that runs since the owner's last message.
pub fn tasks_of(entries: &[Entry]) -> Vec<Task> {
    let from = entries.iter().rposition(|entry| matches!(entry, Entry::User { .. }));
    let mut whole = Vec::new();
    // Single tasks go by the number the tool gave them, over the whole conversation.
    let mut single: Vec<Option<Task>> = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        // A subagent has a list of its own.
        let Entry::ToolCall { name, input, parent: None, .. } = entry else { continue };
        match name.as_str() {
            "TaskCreate" => {
                let input: Value = serde_json::from_str(input).unwrap_or_default();
                let title = input.get("subject").and_then(Value::as_str).unwrap_or("Task").to_owned();
                single.push(Some(Task { title, state: Progress::Waiting }));
            }
            "TaskUpdate" => {
                let input: Value = serde_json::from_str(input).unwrap_or_default();
                let text = |key: &str| input.get(key).and_then(Value::as_str);
                let number = text("taskId").and_then(|id| id.parse::<usize>().ok()).unwrap_or(0);
                let Some(slot) = number.checked_sub(1).and_then(|at| single.get_mut(at)) else { continue };
                if text("status") == Some("deleted") {
                    *slot = None;
                } else if let Some(task) = slot {
                    task.state = text("status").map_or(task.state, state_of);
                    if let Some(title) = text("subject") {
                        task.title = title.to_owned();
                    }
                }
            }
            "TodoWrite" | "update_plan" if from.is_none_or(|from| index > from) => {
                whole = list_of(input).unwrap_or(whole);
            }
            _ => {}
        }
    }
    if !whole.is_empty() {
        return whole;
    }
    let left: Vec<Task> = single.into_iter().flatten().collect();
    // A list that was finished before is not news.
    if left.iter().all(|task| task.state == Progress::Done) { Vec::new() } else { left }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(name: &str, input: &str) -> Entry {
        let entry = serde_json::json!({
            "_tag": "ToolCall", "id": "1", "at": 0, "callId": "c", "name": name, "input": input,
        });
        serde_json::from_value(entry).unwrap()
    }

    fn shown(entries: &[Entry]) -> Vec<String> {
        tasks_of(entries).iter().map(|task| format!("{:?} {}", task.state, task.title)).collect()
    }

    #[test]
    fn reads_whole_lists_and_single_tasks() {
        let todos = r#"{"todos":[{"content":"Read","status":"completed"},{"content":"Fix","status":"in_progress","activeForm":"Fixing"}]}"#;
        assert_eq!(
            shown(&[call("TodoWrite", todos), call("TodoWrite", "{\"todos\":[")]),
            ["Done Read", "Working Fixing"]
        );
        assert_eq!(shown(&[call("update_plan", r#"{"plan":[{"step":"One","status":"pending"}]}"#)]), ["Waiting One"]);
        let single = [
            call("TaskCreate", r#"{"subject":"A"}"#),
            call("TaskCreate", r#"{"subject":"B"}"#),
            call("TaskUpdate", r#"{"taskId":"1","status":"deleted"}"#),
            call("TaskUpdate", r#"{"taskId":"2","status":"in_progress"}"#),
        ];
        assert_eq!(shown(&single), ["Working B"]);
    }
}
