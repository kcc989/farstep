//! Thread exports (`Export.ts`): Markdown with or without tools, and JSON, built from the
//! entries the thread already shows.

use serde::Serialize;

use crate::generated::contract::{Attachment, Entry, EntryMessageDirection, EntryRoutedAction};

/// Longest tool input or output that a full export keeps, in characters.
const TOOL_TEXT_LIMIT: usize = 4000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Detail {
    Messages,
    Full,
}

fn clip(text: &str) -> String {
    let count = text.chars().count();
    if count <= TOOL_TEXT_LIMIT {
        return text.to_owned();
    }
    let kept: String = text.chars().take(TOOL_TEXT_LIMIT).collect();
    format!("{kept}\n… ({} more characters)", count - TOOL_TEXT_LIMIT)
}

/// A code fence longer than any run of backticks in the text.
fn fenced(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0).max(2);
    let fence = "`".repeat(longest + 1);
    format!("{fence}\n{text}\n{fence}")
}

fn quoted(text: &str) -> String {
    text.split('\n')
        .map(|line| if line.is_empty() { ">".to_owned() } else { format!("> {line}") })
        .collect::<Vec<_>>()
        .join("\n")
}

/// "2026-12-20 21:05 UTC".
fn stamp(at: f64) -> String {
    jiff::Timestamp::from_millisecond(at as i64)
        .map(|t| t.strftime("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default()
}

/// A value's wire name, such as `approved`.
fn wire<T: Serialize>(value: &T) -> String {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

fn files_list(files: Option<&[Attachment]>) -> String {
    let names: Vec<String> = files.unwrap_or_default().iter().map(|file| format!("- {}", file.name)).collect();
    if names.is_empty() { String::new() } else { format!("\n\nFiles:\n{}", names.join("\n")) }
}

fn entry_markdown(entry: &Entry, detail: Detail) -> Option<String> {
    let full = detail == Detail::Full;
    match entry {
        Entry::User { at, text, attachments, .. } => {
            Some(format!("## You · {}\n\n{text}{}", stamp(at.0), files_list(attachments.as_deref())))
        }
        Entry::Assistant { at, text, attachments, .. } => {
            Some(format!("## Agent · {}\n\n{text}{}", stamp(at.0), files_list(attachments.as_deref())))
        }
        Entry::Thinking { text, .. } => {
            full.then(|| format!("<details><summary>Thinking</summary>\n\n{text}\n\n</details>"))
        }
        Entry::ToolCall { name, input, .. } => full.then(|| format!("**Tool: {name}**\n\n{}", fenced(&clip(input)))),
        Entry::ToolResult { output, is_error, .. } => full.then(|| {
            format!("**{}**\n\n{}", if *is_error { "Tool error" } else { "Tool result" }, fenced(&clip(output)))
        }),
        Entry::Routed { title, action, .. } => Some(format!(
            "_{} thread: {title}_",
            if *action == EntryRoutedAction::Started { "Started" } else { "Followed up in" }
        )),
        Entry::Report { at, report, .. } => {
            Some(format!("## Report from a thread · {}\n\n{}", stamp(at.0), report.summary))
        }
        Entry::Message { at, direction, title, text, .. } => Some(format!(
            "## {} {title} · {}\n\n{text}",
            if *direction == EntryMessageDirection::In { "Message from" } else { "Message to" },
            stamp(at.0)
        )),
        Entry::StateChanged { .. } | Entry::McpApp { .. } => None,
        Entry::Artifact { title, version, .. } => Some(format!("_Artifact: {title} (version {})_", version.0)),
        Entry::Notice { text, .. } => Some(quoted(text)),
        Entry::McpInput { server, tool, .. } => full.then(|| format!("_{server} asked for input for {tool}_")),
        Entry::Approval { tool, .. } => full.then(|| format!("_Approval asked for {tool}_")),
        Entry::ApprovalDone { at, said: Some(said), .. } | Entry::McpInputDone { at, said: Some(said), .. } => {
            Some(format!("## You · {}\n\n{said}", stamp(at.0)))
        }
        Entry::McpInputDone { .. } => None,
        Entry::ApprovalDone { over: Some(over), .. } => full.then(|| format!("_Approval: {over}_")),
        Entry::ApprovalDone { withdrawn: Some(true), .. } => full.then(|| "_Approval: no longer needed_".to_owned()),
        Entry::ApprovalDone { decision, .. } => full.then(|| format!("_Approval: {}_", wire(decision))),
    }
}

/// A thread as one Markdown document.
pub fn markdown(title: &str, exported_at: f64, entries: &[Entry], detail: Detail) -> String {
    let mut parts = vec![format!("# {title}"), format!("_Exported from Farstep on {}._", stamp(exported_at))];
    parts.extend(entries.iter().filter_map(|entry| entry_markdown(entry, detail)));
    parts.join("\n\n") + "\n"
}

/// A thread as JSON: every entry as the Api sends it.
pub fn json(title: &str, exported_at: f64, entries: &[Entry]) -> String {
    let at = jiff::Timestamp::from_millisecond(exported_at as i64)
        .map(|t| t.strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default();
    let value = serde_json::json!({ "title": title, "exportedAt": at, "entries": entries });
    serde_json::to_string_pretty(&value).unwrap_or_default()
}

/// A safe file name: the title in lowercase words, at most 60 characters, and the extension.
pub fn file_name(title: &str, extension: &str) -> String {
    let mut base = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            base.push(c);
        } else if !base.ends_with('-') {
            base.push('-');
        }
    }
    let base: String = base.trim_matches('-').chars().take(60).collect();
    format!("{}.{extension}", if base.is_empty() { "thread" } else { &base })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::contract::Num;

    #[test]
    fn exports_match_the_web() {
        assert_eq!(file_name("Fix Safari export button!", "md"), "fix-safari-export-button.md");
        assert_eq!(file_name("***", "json"), "thread.json");
        let entries = [
            Entry::User {
                id: "1".into(),
                at: Num(0.0),
                text: "Hi".into(),
                attachments: None,
                author: None,
                unanswered: None,
                forwarded: None,
                reply_to: None,
                comments: None,
                request_id: None,
                reactions: None,
                relayed: None,
            },
            Entry::ToolCall {
                id: "2".into(),
                at: Num(0.0),
                call_id: "c".into(),
                name: "bash".into(),
                input: "a ``` b".into(),
                parent: None,
            },
        ];
        let short = markdown("T", 0.0, &entries, Detail::Messages);
        assert_eq!(
            short,
            "# T\n\n_Exported from Farstep on 1970-01-01 00:00 UTC._\n\n## You · 1970-01-01 00:00 UTC\n\nHi\n"
        );
        assert!(markdown("T", 0.0, &entries, Detail::Full).contains("**Tool: bash**\n\n````\na ``` b\n````"));
    }
}
