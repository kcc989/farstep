//! The lists of the message box (`Slash.ts`): `/` names commands, skills and MCP prompts, `@`
//! names files, threads and MCP resources. The rows are in `ui/slash.rs`.

use std::collections::BTreeMap;

use rune::{Key, KeyEvent, TextEdit, Tx};

use crate::app::{Route, State, Update, conversation_on_show, report, resolve_thread, stop_thread};
use crate::app::{run_job, thread_on_show};
use crate::beside::{go, on_side};
use crate::generated::contract::{
    CompleteMcpArgument, CompleteMcpArgumentPayload, Customization, CustomizationKind, GetMcpPrompt,
    GetMcpPromptPayload, GetProjectPayload, LandThread, LandThreadPayload, ListFiles, ListMcpCatalog,
    ListMcpCatalogPayload, ListRepoFiles, ListRepoFilesPayload, McpCatalog, McpCatalogPrompts,
    McpCatalogPromptsArguments, McpCompletionRef, McpCompletionRefKind, Provider, ThreadKind,
};

/// What the lists hold for the chat on show.
#[derive(Default)]
pub struct Menu {
    /// The row the arrows went to, with the text of the box then. New text starts at the first row.
    marked: (String, usize),
    /// The text of the box when Esc closed the list: it stays closed until the text changes.
    closed: Option<String>,
    /// The connections' prompts and resources; `None` until the first `/` or `@`.
    catalog: Option<Vec<McpCatalog>>,
    /// The paths in the repository and in the project's files; `None` until the first `@`.
    paths: Option<Paths>,
    pub prompt: Option<Prompt>,
}

#[derive(Default)]
pub struct Paths {
    pub repository: Vec<String>,
    pub storage: Vec<String>,
}

/// An MCP prompt that asks for its arguments before its text goes in the message box.
pub struct Prompt {
    pub server: String,
    pub name: String,
    pub arguments: Vec<McpCatalogPromptsArguments>,
    pub fields: Vec<TextEdit>,
    /// The texts of the fields that the server was last asked to complete.
    asked: Vec<String>,
    /// The field that was typed in last, and the server's values for it.
    pub values: Option<(usize, Vec<String>)>,
    pub busy: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Pick {
    Stop,
    Resolve,
    Land,
    Context,
    /// Text that takes the place of what was typed after the sign.
    Insert(String),
    Prompt(String, McpCatalogPrompts),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub group: String,
    pub label: String,
    pub detail: String,
    pub pick: Pick,
}

/// Rows of each group while nothing is typed, and the most a search shows.
const FEW: usize = 6;

const MANY: usize = 20;

/// The most rows the list has.
const LONGEST: usize = 50;

/// The sign, what is typed after it, and where the sign stands: the last word of `draft`,
/// when it starts with `/` or `@`. A second `/` makes it a path and not a command.
fn token(draft: &str) -> Option<(char, &str, usize)> {
    let start = draft.char_indices().rev().find(|(_, c)| c.is_whitespace()).map_or(0, |(at, c)| at + c.len_utf8());
    let word = &draft[start..];
    match (word.strip_prefix('/'), word.strip_prefix('@')) {
        (Some(query), _) if !query.contains('/') => Some(('/', query, start)),
        (_, Some(query)) => Some(('@', query, start)),
        _ => None,
    }
}

fn replace(draft: &str, text: &str) -> String {
    let start = token(draft).map_or(draft.len(), |(_, _, start)| start);
    format!("{}{text}", &draft[..start])
}

fn matches(query: &str, texts: &[&str]) -> bool {
    let query = query.to_lowercase();
    texts.iter().any(|text| text.to_lowercase().contains(&query))
}

/// A command name that a model reads as one word, as Claude Code writes it.
pub fn prompt_command(server: &str, name: &str) -> String {
    let plain = |c: char| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' };
    format!("mcp__{server}__{name}").chars().map(plain).collect()
}

fn customization_row(item: &Customization) -> Row {
    let hint = item.argument_hint.as_ref().map(|hint| format!(" {hint}")).unwrap_or_default();
    Row {
        group: if item.kind == CustomizationKind::Skill { "Skills" } else { "Commands" }.into(),
        label: format!("/{}{hint}", item.name),
        detail: item.description.clone(),
        pick: Pick::Insert(format!("/{} ", item.name)),
    }
}

/// The paths that fit: first those whose file name starts with the query, short ones first.
fn path_rows(query: &str, paths: &[String], group: &str) -> Vec<Row> {
    let wanted = query.to_lowercase();
    let split =
        |path: &str| path.rsplit_once('/').map_or((String::new(), path.to_owned()), |(a, b)| (a.into(), b.into()));
    let mut found: Vec<_> = (paths.iter().filter(|path| matches(query, &[path])))
        .map(|path| {
            let name = split(path).1.to_lowercase();
            let rank = if name.starts_with(&wanted) { 0 } else { usize::from(!name.contains(&wanted)) + 1 };
            (rank, path.len(), path)
        })
        .collect();
    found.sort_by_key(|(rank, length, _)| (*rank, *length));
    let rows = found.into_iter().take(if query.is_empty() { FEW } else { MANY }).map(|(_, _, path)| {
        let (detail, label) = split(path);
        Row { group: group.into(), label, detail, pick: Pick::Insert(format!("@{path} ")) }
    });
    rows.collect()
}

fn mention_rows(s: &State, query: &str) -> Vec<Row> {
    let paths = s.slash.paths.as_ref();
    let here = thread_on_show(s);
    let threads = (s.data.threads.iter())
        .filter(|thread| thread.kind == ThreadKind::Worker && Some(&thread.id) != here.as_ref())
        .filter(|thread| matches(query, &[&thread.title]))
        .take(if query.is_empty() { FEW } else { MANY })
        .map(|thread| Row {
            group: "Threads".into(),
            label: thread.title.clone(),
            detail: String::new(),
            // The agent finds the thread by its id; the title is for the reader.
            pick: Pick::Insert(format!("\"{}\" (@{}) ", thread.title, thread.id)),
        });
    let mut rows = paths.map(|paths| path_rows(query, &paths.repository, "Files")).unwrap_or_default();
    rows.extend(threads);
    rows.extend(paths.into_iter().flat_map(|paths| path_rows(query, &paths.storage, "Project files")));
    for server in s.slash.catalog.iter().flatten() {
        let row = |name: &str, detail: String, text: String| Row {
            group: server.server.clone(),
            label: name.into(),
            detail,
            pick: Pick::Insert(text),
        };
        let resources = server.resources.iter().filter(|item| matches(query, &[&item.name, &item.uri, &server.server]));
        rows.extend(
            resources.map(|item| row(&item.name, item.uri.clone(), format!("@{}:{} ", server.server, item.uri))),
        );
        let templates =
            server.templates.iter().filter(|item| matches(query, &[&item.name, &item.uri_template, &server.server]));
        rows.extend(templates.map(|item| {
            let detail = format!("{} (fill in the braces)", item.uri_template);
            row(&item.name, detail, format!("@{}:{}", server.server, item.uri_template))
        }));
    }
    rows
}

/// Whether the chat on show runs in Claude Code, on a Claude plan.
fn runs_claude_code(s: &State) -> bool {
    let here = thread_on_show(s);
    let thread = s.data.threads.iter().find(|thread| Some(&thread.id) == here.as_ref());
    let model = thread.and_then(|thread| thread.model.as_ref()).or_else(|| crate::app::inherited_model(s));
    model.is_some_and(|model| {
        (s.data.credentials.iter())
            .any(|item| item.id == model.credential_id && item.provider == Provider::ClaudeSubscription)
    })
}

fn command_rows(s: &State, query: &str) -> Vec<Row> {
    let worker = matches!(s.route, Route::Thread(..));
    let chat = matches!(s.route, Route::Project(_)) && conversation_on_show(s).is_none();
    // The project chat gives a goal to a thread. Another chat uses Claude Code's own command.
    let goal = if chat { "Goal: " } else { "/goal " };
    let has_goal = chat || runs_claude_code(s);
    let builtins = [
        ("stop", "/stop", "Stop the current turn", Pick::Stop),
        ("resolve", "/resolve", "Mark this thread resolved", Pick::Resolve),
        ("land", "/land", "Merge this thread's pull request or change", Pick::Land),
        ("context", "/context", "Open the project's context", Pick::Context),
        ("goal", "/goal [outcome]", "Work toward an outcome until it is met", Pick::Insert(goal.into())),
        (
            "compact",
            "/compact [instructions]",
            "Summarize the earlier conversation to free context",
            Pick::Insert("/compact ".into()),
        ),
    ];
    let builtins = (builtins.into_iter())
        .filter(|(name, ..)| match *name {
            "goal" => has_goal,
            "land" => worker,
            "compact" => !chat,
            _ => true,
        })
        .filter(|(name, ..)| matches(query, &[name]))
        .map(|(_, label, detail, pick)| Row {
            group: "Farstep".into(),
            label: label.into(),
            detail: detail.into(),
            pick,
        });
    let items = customizations(s)
        .filter(|item| item.kind != CustomizationKind::Agent && matches(query, &[&item.name, &item.description]))
        .map(customization_row);
    let prompts = s.slash.catalog.iter().flatten().flat_map(|server| {
        server.prompts.iter().filter_map(|prompt| {
            let command = prompt_command(&server.server, &prompt.name);
            let title = prompt.title.as_deref().unwrap_or_default();
            let about = prompt.description.as_deref().unwrap_or(title);
            matches(query, &[&command, title, about]).then(|| Row {
                group: server.server.clone(),
                label: format!("/{command}"),
                detail: about.into(),
                pick: Pick::Prompt(server.server.clone(), prompt.clone()),
            })
        })
    });
    builtins.chain(items).chain(prompts).collect()
}

fn customizations(s: &State) -> impl Iterator<Item = &Customization> {
    s.data.customization.iter().flat_map(|found| &found.items)
}

/// The rows for what is typed now; none when the list is closed.
pub fn rows(s: &State) -> Vec<Row> {
    let draft = s.draft.text.as_str();
    let Some((sign, query, start)) = token(draft) else { return Vec::new() };
    if thread_on_show(s).is_none() || s.slash.closed.as_deref() == Some(draft) {
        return Vec::new();
    }
    let mut rows = match sign {
        '@' => mention_rows(s, query),
        _ if draft[..start].trim().is_empty() => command_rows(s, query),
        // In a message only a skill has a meaning: a command is a message of its own.
        _ => customizations(s)
            .filter(|item| item.kind == CustomizationKind::Skill && matches(query, &[&item.name, &item.description]))
            .map(customization_row)
            .collect(),
    };
    rows.truncate(LONGEST);
    rows
}

/// The row that Return picks.
pub fn marked(s: &State, count: usize) -> usize {
    let (text, at) = &s.slash.marked;
    if *text == s.draft.text { (*at).min(count.saturating_sub(1)) } else { 0 }
}

/// Esc: closes the list or the form of a prompt.
pub fn close(s: &mut State, tx: &mut Tx) -> bool {
    if s.slash.prompt.take().is_some() {
        tx.focus(s.at("composer"), false);
        return true;
    }
    let open = !rows(s).is_empty();
    if open {
        s.slash.closed = Some(s.draft.text.clone());
    }
    open
}

/// The keys of the message box while the list is open.
pub fn key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if ev.mods != rune::Mods::NONE || !matches!(ev.key, Key::Up | Key::Down | Key::Enter | Key::Tab) {
        return false;
    }
    let mut rows = rows(s);
    if rows.is_empty() {
        return false;
    }
    let at = marked(s, rows.len());
    let to = match ev.key {
        Key::Up => at.saturating_sub(1),
        Key::Down => (at + 1).min(rows.len() - 1),
        _ => {
            pick(s, tx, rows.swap_remove(at).pick);
            return true;
        }
    };
    s.slash.marked = (s.draft.text.clone(), to);
    tx.scroll_into_view(s.at(&format!("slash-{to}")));
    true
}

pub fn pick(s: &mut State, tx: &mut Tx, pick: Pick) {
    tx.focus(s.at("composer"), false);
    if let Pick::Insert(text) = pick {
        s.set_draft(replace(&s.draft.text, &text));
        return;
    }
    s.set_draft(String::new());
    s.send_error = None;
    match pick {
        Pick::Insert(_) => {}
        Pick::Stop => stop_thread(s),
        Pick::Resolve => resolve_thread(s, true),
        Pick::Land => {
            let Some(thread_id) = thread_on_show(s) else { return };
            report(s, "Could not start the merge. Try again.", move |client| {
                client.call::<LandThread>(&LandThreadPayload { thread_id, force: None }).map(|_| None).map_err(|_| ())
            });
        }
        Pick::Context => {
            if let Some(id) = s.route.project_id().map(str::to_owned) {
                go(s, Route::Project(id));
                on_side(s, false, crate::context::show);
            }
        }
        Pick::Prompt(server, prompt) => {
            let blank = vec![String::new(); prompt.arguments.len()];
            let first = !blank.is_empty();
            s.slash.prompt = Some(Prompt {
                server,
                name: prompt.name,
                fields: blank.iter().map(|text| TextEdit::new(text.clone())).collect(),
                asked: blank,
                arguments: prompt.arguments,
                values: None,
                busy: false,
            });
            if first {
                tx.focus(s.at("prompt-0"), false);
            } else {
                submit(s);
            }
        }
    }
}

/// Gets the text of the prompt, once each argument that it needs is there.
pub fn submit(s: &mut State) {
    let Some(thread_id) = thread_on_show(s) else { return };
    let Some(form) = s.slash.prompt.as_mut().filter(|form| !form.busy) else { return };
    let mut filled = form.arguments.iter().zip(&form.fields);
    if let Some((missing, _)) = filled.find(|(argument, field)| argument.required && field.text.trim().is_empty()) {
        s.send_error = Some(format!("Fill in {}.", missing.name));
        return;
    }
    form.busy = true;
    form.values = None;
    s.send_error = None;
    let (server, name) = (form.server.clone(), form.name.clone());
    let payload = GetMcpPromptPayload { thread_id, server, name, arguments: arguments(form) };
    run_job(s, move |client| Update::PromptText(client.call::<GetMcpPrompt>(&payload).ok().map(|found| found.text)));
}

fn arguments(form: &Prompt) -> BTreeMap<String, String> {
    let filled = form.arguments.iter().zip(&form.fields).filter(|(_, field)| !field.text.is_empty());
    filled.map(|(argument, field)| (argument.name.clone(), field.text.clone())).collect()
}

/// The text of the prompt came, or none did.
pub fn got_prompt(s: &mut State, tx: &mut Tx, text: Option<String>) {
    let Some(form) = &mut s.slash.prompt else { return };
    match text {
        Some(text) => {
            s.slash.prompt = None;
            s.set_draft(text);
            tx.focus(s.at("composer"), false);
        }
        None => {
            form.busy = false;
            s.send_error = Some(format!("Could not get the {} prompt.", form.name));
            if form.arguments.is_empty() {
                s.slash.prompt = None;
            }
        }
    }
}

/// The server's values for a field, if its text is still the one that was asked about.
pub fn got_values(s: &mut State, at: usize, text: &str, values: Vec<String>) {
    if let Some(form) = &mut s.slash.prompt
        && form.fields.get(at).is_some_and(|field| field.text == text)
    {
        form.values = Some((at, values));
    }
}

pub fn got_catalog(s: &mut State, catalog: Vec<McpCatalog>) {
    s.slash.catalog = Some(catalog);
}

pub fn got_paths(s: &mut State, paths: Paths) {
    s.slash.paths = Some(paths);
}

/// Asks the Api for what the text needs: the lists at the first sign, and values for the
/// argument that is typed.
pub fn track(s: &mut State) {
    complete(s);
    let sign = token(&s.draft.text).map(|(sign, ..)| sign);
    let (Some(sign), Some(thread_id)) = (sign, thread_on_show(s)) else { return };
    if s.slash.catalog.is_none() {
        s.slash.catalog = Some(Vec::new());
        let payload = ListMcpCatalogPayload { thread_id: thread_id.clone() };
        run_job(s, move |client| Update::Catalog(client.call::<ListMcpCatalog>(&payload).unwrap_or_default()));
    }
    if sign == '@' && s.slash.paths.is_none() {
        s.slash.paths = Some(Paths::default());
        let chat = conversation_on_show(s).is_some();
        let project_id = s.route.project_id().unwrap_or_default().to_owned();
        run_job(s, move |client| {
            let repository = if chat {
                Vec::new()
            } else {
                client.call::<ListRepoFiles>(&ListRepoFilesPayload { thread_id }).unwrap_or_default()
            };
            let stored = client.call::<ListFiles>(&GetProjectPayload { project_id }).map(|found| found.files);
            let storage = stored.unwrap_or_default().into_iter().map(|file| file.path);
            Update::Paths(Paths {
                repository,
                storage: storage.filter(|path| !path.starts_with("attachments/")).collect(),
            })
        });
    }
}

fn complete(s: &mut State) {
    let Some(thread_id) = thread_on_show(s) else { return };
    let Some(form) = s.slash.prompt.as_mut().filter(|form| !form.busy) else { return };
    let Some(at) = form.fields.iter().zip(&form.asked).position(|(field, asked)| field.text != *asked) else { return };
    let text = form.fields[at].text.clone();
    form.asked[at].clone_from(&text);
    let payload = CompleteMcpArgumentPayload {
        thread_id,
        server: form.server.clone(),
        r#ref: McpCompletionRef { kind: McpCompletionRefKind::Prompt, name: form.name.clone() },
        argument: form.arguments[at].name.clone(),
        value: text.clone(),
        context: arguments(form),
    };
    run_job(s, move |client| {
        Update::PromptValues(at, text, client.call::<CompleteMcpArgument>(&payload).unwrap_or_default())
    });
}

impl State {
    /// The field of a prompt's argument.
    pub fn prompt_text(&mut self, at: usize) -> &mut TextEdit {
        self.slash.prompt.as_mut().and_then(|form| form.fields.get_mut(at)).unwrap_or(&mut self.unused_edit)
    }
}

#[cfg(test)]
mod tests {
    use super::{path_rows, prompt_command, replace, token};

    #[test]
    fn finds_what_a_sign_names() {
        assert_eq!(token("/res"), Some(('/', "res", 0)));
        assert_eq!(token("see @src/ma"), Some(('@', "src/ma", 4)));
        assert_eq!(token("in src/main or /usr/bin"), None);
        assert_eq!(token("/stop "), None);
        assert_eq!(replace("see @ma", "@src/main.rs "), "see @src/main.rs ");
        assert_eq!(prompt_command("my server", "to do"), "mcp__my_server__to_do");

        let paths = ["app/domain.rs", "main/other.rs", "src/ui/main.rs", "src/main.rs"].map(String::from);
        let labels: Vec<_> =
            path_rows("main", &paths, "Files").into_iter().map(|row| (row.detail, row.label)).collect();
        let wanted = [("src", "main.rs"), ("src/ui", "main.rs"), ("app", "domain.rs"), ("main", "other.rs")];
        assert_eq!(labels, wanted.map(|(folder, name)| (folder.to_owned(), name.to_owned())));
    }
}
