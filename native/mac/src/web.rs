//! Agent steps as the web app reads them: which tool is a web search or a page read, the
//! sources in a search step's output (`packages/contract/src/Web.ts`), and how a block of
//! steps is named and folded (`packages/web/src/ui/Steps.ts`). Keep the two in step.

use serde::Deserialize;

/// One search result: a page title and its address.
#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    pub title: String,
    pub url: String,
}

/// The last `__` part of a tool name, lower case (`mcp__linear__list_issues` is `list_issues`).
fn short_name(name: &str) -> String {
    name.rsplit("__").next().unwrap_or(name).to_lowercase()
}

/// Tool names that search the web, in any run mode.
pub fn is_search_tool(name: &str) -> bool {
    matches!(short_name(name).as_str(), "websearch" | "web_search" | "google_web_search" | "search_web")
}

/// Tool names that fetch one page.
pub fn is_fetch_tool(name: &str) -> bool {
    matches!(short_name(name).as_str(), "webfetch" | "web_fetch" | "fetch" | "read_url_content" | "fetch_url")
}

/// The length of `http://` or `https://` at the start of `text`, when `text` starts with one.
fn scheme_len(text: &str, any_case: bool) -> Option<usize> {
    ["https://", "http://"].into_iter().find_map(|scheme| {
        let head = text.get(..scheme.len())?;
        let same = if any_case { head.eq_ignore_ascii_case(scheme) } else { head == scheme };
        same.then_some(scheme.len())
    })
}

/// The host of a URL without `www.`, or the text itself when it is not a URL.
pub fn host_of(url: &str) -> String {
    let host = match scheme_len(url, true) {
        Some(start) => {
            let rest = &url[start..];
            let end = rest.find(['/', '?', '#', ':']).unwrap_or(rest.len());
            if end == 0 { url } else { &rest[..end] }
        }
        None => url,
    };
    match host.get(..4) {
        Some(head) if head.eq_ignore_ascii_case("www.") => host[4..].to_owned(),
        _ => host.to_owned(),
    }
}

fn dedupe(sources: Vec<Source>) -> Vec<Source> {
    let mut seen = std::collections::HashSet::new();
    sources.into_iter().filter(|source| seen.insert(source.url.clone())).collect()
}

#[derive(Deserialize)]
struct Link {
    #[serde(default)]
    title: Option<String>,
    url: String,
}

/// `[title](https://…)` links: a title of 1 to 200 characters on one line.
fn markdown_links(output: &str) -> Vec<Source> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = output[at..].find('[').map(|index| at + index) {
        at = open + 1;
        let Some(close) = output[at..].find([']', '\n']).map(|index| at + index) else { break };
        let title = &output[at..close];
        if !output[close..].starts_with("](") || title.is_empty() || title.chars().count() > 200 {
            continue;
        }
        let rest = &output[close + 2..];
        let Some(scheme) = scheme_len(rest, false) else { continue };
        let end = rest.find(|c: char| c.is_whitespace() || c == ')').unwrap_or(rest.len());
        if end > scheme && rest[end..].starts_with(')') {
            found.push(Source { title: title.to_owned(), url: rest[..end].to_owned() });
            at = close + 2 + end + 1;
        }
    }
    found
}

/// Bare `https://…` addresses, titled by their host.
fn bare_links(output: &str) -> Vec<Source> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(start) = output[at..].find("http").map(|index| at + index) {
        let rest = &output[start..];
        let Some(scheme) = scheme_len(rest, false) else {
            at = start + 4;
            continue;
        };
        let stop = |c: char| c.is_whitespace() || matches!(c, ')' | '"' | '\'' | '<' | '>' | ']');
        let end = rest.find(stop).unwrap_or(rest.len());
        if end > scheme {
            found.push(Source { title: host_of(&rest[..end]), url: rest[..end].to_owned() });
        }
        at = start + end.max(scheme);
    }
    found
}

/// The sources in a search step's output: Claude Code `Links: [...]` lines first, then
/// markdown links, then bare URLs (other CLIs print sources as text).
pub fn sources_of(output: &str) -> Vec<Source> {
    let linked: Vec<Source> = output
        .split('\n')
        .filter_map(|line| line.strip_prefix("Links: "))
        .filter_map(|json| serde_json::from_str::<Vec<Link>>(json).ok())
        .flatten()
        .filter(|link| scheme_len(&link.url, true).is_some())
        .map(|link| Source { title: link.title.unwrap_or_else(|| host_of(&link.url)), url: link.url })
        .collect();
    if !linked.is_empty() {
        return dedupe(linked);
    }
    let mut all = markdown_links(output);
    all.extend(bare_links(output));
    dedupe(all)
}

/// What a step did, which names it when it is closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepKind {
    Search,
    Page,
    Command,
    File,
    Edit,
    Code,
    Plan,
    Find,
    Program,
    Subagent,
    Tool,
}

pub fn step_kind_of(name: &str) -> StepKind {
    if is_search_tool(name) {
        return StepKind::Search;
    }
    if is_fetch_tool(name) {
        return StepKind::Page;
    }
    match short_name(name).as_str() {
        "bash" | "shell" | "run" => StepKind::Command,
        "read" | "read_file" | "view" => StepKind::File,
        "write" | "write_file" | "edit" | "edit_file" | "multiedit" => StepKind::Edit,
        "grep" | "glob" | "search" | "ls" => StepKind::Code,
        "todowrite" | "taskcreate" | "taskupdate" | "update_plan" => StepKind::Plan,
        "tool_search" | "toolsearch" => StepKind::Find,
        "codemode" | "run_program" => StepKind::Program,
        "agent" | "task" => StepKind::Subagent,
        _ => StepKind::Tool,
    }
}

/// The phrase for `count` steps of one kind, in lower case.
fn done_phrase(kind: StepKind, count: usize) -> String {
    let counted = |one: &str, verb: &str, many: &str| {
        if count == 1 { one.to_owned() } else { format!("{verb} {count} {many}") }
    };
    match kind {
        StepKind::Search => "searched the web".into(),
        StepKind::Page => counted("read a page", "read", "pages"),
        StepKind::Command => counted("ran a command", "ran", "commands"),
        StepKind::File => counted("read a file", "read", "files"),
        StepKind::Edit => counted("edited a file", "made", "edits"),
        StepKind::Code => "searched the code".into(),
        StepKind::Plan => "updated the task list".into(),
        StepKind::Find => "looked for tools".into(),
        StepKind::Program => counted("ran a program", "ran", "programs"),
        StepKind::Subagent => counted("ran a subagent", "ran", "subagents"),
        StepKind::Tool => counted("used a tool", "used", "tools"),
    }
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// "Searched the web, read 2 pages": each kind once, in the order it first ran.
pub fn steps_summary<'a>(names: impl IntoIterator<Item = &'a str>) -> String {
    let mut counts: Vec<(StepKind, usize)> = Vec::new();
    for name in names {
        let kind = step_kind_of(name);
        match counts.iter_mut().find(|(known, _)| *known == kind) {
            Some((_, count)) => *count += 1,
            None => counts.push((kind, 1)),
        }
    }
    if counts.is_empty() {
        return "Thought".into();
    }
    capital(&counts.iter().map(|(kind, count)| done_phrase(*kind, *count)).collect::<Vec<_>>().join(", "))
}

/// "Ran 6 commands": the row that stands for several steps of one kind until it is opened.
pub fn step_group_label(kind: StepKind, count: usize) -> String {
    capital(&done_phrase(kind, count))
}

/// While the agent writes a page, which can take minutes: the answer shows none of it.
pub const MAKING: &str = "Making an artifact";

/// What the block says while its last step runs.
pub fn steps_live(running: Option<&str>) -> &'static str {
    match running.map(step_kind_of) {
        None => "Thinking",
        Some(StepKind::Search) => "Searching the web",
        Some(StepKind::Page) => "Reading a page",
        Some(StepKind::Command) => "Running a command",
        Some(StepKind::File) => "Reading a file",
        Some(StepKind::Edit) => "Editing a file",
        Some(StepKind::Code) => "Searching the code",
        Some(StepKind::Plan) => "Planning",
        Some(StepKind::Find) => "Looking for tools",
        Some(StepKind::Program) => "Running a program",
        Some(StepKind::Subagent) => "Running a subagent",
        Some(StepKind::Tool) => "Using a tool",
    }
}

/// "40s", "6m 19s", "1h 5m" (`duration`).
pub fn duration(ms: f64) -> String {
    let seconds = (ms / 1000.0).max(0.0) as u64;
    match (seconds / 3600, seconds / 60 % 60, seconds % 60) {
        (0, 0, seconds) => format!("{seconds}s"),
        (0, minutes, seconds) => format!("{minutes}m {seconds}s"),
        (hours, minutes, _) => format!("{hours}h {minutes}m"),
    }
}

/// Steps as the open block lists them: each web step and subagent is its own row, and a run of other
/// steps of one kind (commands, file reads, edits) is one row that opens to the single steps.
pub fn group_steps<T: Copy>(steps: &[T], name: impl Fn(T) -> String) -> Vec<(StepKind, Vec<T>)> {
    let mut groups: Vec<(StepKind, Vec<T>)> = Vec::new();
    for step in steps {
        let kind = step_kind_of(&name(*step));
        match groups.last_mut() {
            Some((last, list))
                if *last == kind && !matches!(kind, StepKind::Search | StepKind::Page | StepKind::Subagent) =>
            {
                list.push(*step)
            }
            _ => groups.push((kind, vec![*step])),
        }
    }
    groups
}

/// "Ran" for `Bash`, "Read" for `view`: the verb of a single step in an opened group.
pub fn verb_of(name: &str) -> String {
    if is_search_tool(name) {
        return "Searched".into();
    }
    if is_fetch_tool(name) {
        return "Fetched".into();
    }
    let short = name.rsplit("__").next().unwrap_or(name);
    let verb = match short.to_lowercase().as_str() {
        "bash" | "shell" | "run" | "codemode" | "run_program" => "Ran",
        "read" | "read_file" | "view" => "Read",
        "write" | "write_file" => "Wrote",
        "edit" | "edit_file" | "multiedit" => "Edited",
        "grep" | "glob" | "search" | "websearch" => "Searched",
        "ls" => "Listed",
        "fetch" | "webfetch" => "Fetched",
        "todowrite" => "Planned",
        "tool_search" | "toolsearch" => "Looked for",
        _ => short,
    };
    verb.to_owned()
}

/// Text on one line, as `white-space: nowrap` shows it. `truncate` alone keeps the height of every
/// line of the text, so a row of it gets a gap.
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The most telling field of a tool input, on one line.
pub fn target_of(input: &str) -> String {
    let fields = serde_json::from_str::<serde_json::Value>(input).ok();
    let Some(serde_json::Value::Object(map)) = fields else { return one_line(input) };
    let keys = ["command", "file_path", "path", "pattern", "query", "url", "code"];
    // The web app's schema fails on a field of another type, and then shows the input as is.
    if keys.iter().any(|key| map.get(*key).is_some_and(|value| !value.is_string())) {
        return one_line(input);
    }
    one_line(keys.iter().find_map(|key| map.get(*key)?.as_str()).unwrap_or(input))
}

/// The `url` field of a fetch step's input, or nothing.
pub fn url_of(input: &str) -> String {
    serde_json::from_str::<serde_json::Value>(input)
        .ok()
        .and_then(|value| value.get("url")?.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// A finished step's result in a few words: its one line, or how many lines it printed.
pub fn result_of(output: &str) -> String {
    let lines: Vec<&str> = output.split('\n').filter(|line| !line.trim().is_empty()).collect();
    match lines.as_slice() {
        [] => "done".into(),
        [line] => line.chars().take(40).collect(),
        many => format!("{} lines", many.len()),
    }
}

/// A unified diff has a hunk header at the start of a line.
pub fn is_diff(text: &str) -> bool {
    text.split('\n').any(|line| line.starts_with("@@ "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_each_kind_of_step_once_in_order() {
        assert_eq!(steps_summary(["WebSearch", "WebSearch", "WebFetch"]), "Searched the web, read a page");
        assert_eq!(
            steps_summary(["Bash", "Edit", "Bash", "mcp__linear__list_issues"]),
            "Ran 2 commands, edited a file, used a tool"
        );
        assert_eq!(steps_summary([]), "Thought");
        assert_eq!(step_group_label(StepKind::Edit, 3), "Made 3 edits");
        assert_eq!(step_group_label(StepKind::Page, 2), "Read 2 pages");
        assert_eq!(steps_live(Some("web_fetch")), "Reading a page");
        assert_eq!([40e3, 379e3, 3_900e3].map(duration), ["40s", "6m 19s", "1h 5m"]);
    }

    #[test]
    fn folds_a_run_of_commands_and_keeps_each_search() {
        let names = ["Bash", "Bash", "WebSearch", "WebSearch", "Bash"];
        let groups: Vec<String> = group_steps(&names, |name| name.to_owned())
            .iter()
            .map(|(kind, steps)| format!("{kind:?}:{}", steps.len()))
            .collect();
        assert_eq!(groups, ["Command:2", "Search:1", "Search:1", "Command:1"]);
    }

    #[test]
    fn reads_sources_from_links_lines_markdown_and_bare_urls() {
        let claude = "Web search results for query: \"effect\"\n\nLinks: [{\"title\":\"Effect\",\"url\":\"https://effect.website/docs\"}]\n\nSummary [x](https://other.dev)";
        assert_eq!(sources_of(claude), [Source { title: "Effect".into(), url: "https://effect.website/docs".into() }]);

        let text = "See [the docs](https://a.dev/x) and https://www.b.dev/y, also (https://a.dev/x).";
        assert_eq!(
            sources_of(text),
            [
                Source { title: "the docs".into(), url: "https://a.dev/x".into() },
                Source { title: "b.dev".into(), url: "https://www.b.dev/y,".into() },
            ]
        );
        assert_eq!(host_of("https://WWW.Espn.com/nba?x=1"), "Espn.com");
        assert_eq!(host_of("not a url"), "not a url");
    }

    #[test]
    fn names_what_a_step_touched() {
        assert_eq!(target_of(r#"{"command":"rg -n  \"x\"\n src"}"#), "rg -n \"x\" src");
        assert_eq!(target_of(r#"{"file_path":"a.ts","old":"x"}"#), "a.ts");
        assert_eq!(target_of("plain  text"), "plain text");
        assert_eq!(result_of("a\n\nb"), "2 lines");
        assert_eq!(result_of(""), "done");
        assert!(is_diff("--- a\n@@ -1 +1 @@\n-x\n+y"));
        assert_eq!(verb_of("mcp__fs__read_file"), "Read");
        assert_eq!(verb_of("mcp__linear__list_issues"), "list_issues");
    }
}
