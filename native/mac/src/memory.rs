//! Memory of one scope (`Memory.ts`): general memory, or one project's. Each scope is a
//! git repository of small Markdown files; the owner sees it as topics to read, edit,
//! search and undo. This file holds the reading of files and commits, and the changes.

use std::collections::HashMap;

use rune::TextEdit;

use crate::app::{Route, State, Update, run_job};
use crate::generated::contract::{
    DeleteMemory, DeleteMemoryPayload, ListMemory, ListMemoryPayload, MemoryFile, MemoryHistory, MemoryHistoryPayload,
    MemoryVersion, ReadMemoryVersion, ReadMemoryVersionPayload, SetMemoryLearning, SetMemoryLearningPayload,
    WriteMemory, WriteMemoryPayload,
};
use crate::rpc::Client;

pub const INDEX: &str = "MEMORY.md";

/// A memory file as a topic: title, one-line description and the body to show.
#[derive(Debug, Clone, PartialEq)]
pub struct Topic {
    pub title: String,
    pub description: String,
    /// The text to show: front matter and a heading used as the title removed.
    pub body: String,
    pub is_index: bool,
}

/// `people/writing-style.md` as "Writing style".
pub fn humanize(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = if name.len() >= 3 && name[name.len() - 3..].eq_ignore_ascii_case(".md") {
        &name[..name.len() - 3]
    } else {
        name
    };
    let words: Vec<&str> = name.split(['-', '_']).filter(|word| !word.is_empty()).collect();
    let base = words.join(" ");
    let base = base.trim();
    let mut letters = base.chars();
    match letters.next() {
        None => path.to_owned(),
        Some(first) => first.to_uppercase().chain(letters).collect(),
    }
}

/// A line of Markdown as plain words: no list marker, link target or emphasis marks.
pub fn plain_line(line: &str) -> String {
    unlinked(line).replace(['*', '_', '`'], "").trim().to_owned()
}

/// The same with its emphasis marks.
pub fn unlinked(line: &str) -> String {
    let text = line.trim_start();
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    let text = if let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|mark| text.strip_prefix(mark)) {
        rest.trim_start()
    } else if digits > 0 && text[digits..].starts_with(". ") {
        text[digits + 2..].trim_start()
    } else {
        line
    };
    let mut out = String::new();
    let mut rest = text;
    // `[words](target)` keeps its words.
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        let link = after.find(']').and_then(|close| {
            let target = after[close + 1..].strip_prefix('(')?;
            let end = target.find(')')?;
            Some((&after[..close], &target[end + 1..]))
        });
        match link {
            Some((words, tail)) => {
                out.push_str(&rest[..open]);
                out.push_str(words);
                rest = tail;
            }
            None => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The front matter's lines and the text after it, when `content` starts with one.
fn front_matter(content: &str) -> Option<(&str, &str)> {
    let rest = content.strip_prefix("---\n")?;
    let end = rest.find("\n---")?;
    let after = &rest[end + 4..];
    if !(after.is_empty() || after.starts_with('\n')) {
        return None;
    }
    Some((&rest[..end], after.strip_prefix('\n').unwrap_or(after)))
}

fn field<'a>(fields: &'a str, name: &str) -> Option<&'a str> {
    fields
        .lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix(':'))
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// A first-level heading that opens `body`: its text, and the body after it.
fn heading(body: &str) -> Option<(&str, &str)> {
    let text = body.trim_start();
    let rest = text.strip_prefix('#')?;
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    let (line, after) = rest.split_once('\n').unwrap_or((rest, ""));
    let line = line.trim_start();
    if line.is_empty() {
        return None;
    }
    Some((line, after))
}

pub fn topic_of(path: &str, content: &str) -> Topic {
    let (fields, mut body) = front_matter(content).unwrap_or(("", content));
    let name = field(fields, "name");
    let description = field(fields, "description");
    let head = heading(body);
    if path == INDEX {
        return Topic {
            title: "Index".into(),
            description: "What agents read first. Each line points to a topic.".into(),
            body: head.map_or(body, |(_, after)| after).to_owned(),
            is_index: true,
        };
    }
    let mut title = name.map(str::to_owned).unwrap_or_else(|| humanize(path));
    if let Some((text, after)) = head
        && name.is_none_or(|name| name == text.trim())
    {
        title = name.unwrap_or(text.trim()).to_owned();
        body = after;
    }
    let first = body.lines().map(plain_line).find(|line| !line.is_empty() && !line.starts_with('#'));
    Topic {
        title,
        description: description.map(str::to_owned).or(first).unwrap_or_else(|| "Empty".into()),
        body: body.trim().to_owned(),
        is_index: false,
    }
}

/// A file path for a new topic, from its title, that no file uses yet.
pub fn path_for(title: &str, taken: &[String]) -> String {
    let mut slug = String::new();
    for letter in title.to_lowercase().chars() {
        if letter.is_ascii_alphanumeric() {
            slug.push(letter);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_end_matches('-').chars().take(60).collect();
    let slug = slug.trim_end_matches('-');
    let slug = if slug.is_empty() { "note" } else { slug };
    let mut path = format!("{slug}.md");
    let mut n = 2;
    while taken.contains(&path) {
        path = format!("{slug}-{n}.md");
        n += 1;
    }
    path
}

/// The index with a pointer to a new topic, or `None` when it already names it.
fn index_with(index: Option<&str>, path: &str, title: &str) -> Option<String> {
    let base = index.unwrap_or("# Memory index\n");
    if base.contains(&format!("]({path})")) {
        return None;
    }
    let newline = if base.ends_with('\n') { "" } else { "\n" };
    Some(format!("{base}{newline}- [{path}]({path}): {title}\n"))
}

/// The index without lines that point to a topic, or `None` when none does.
fn index_without(index: Option<&str>, path: &str) -> Option<String> {
    let mark = format!("]({path})");
    let index = index.filter(|text| text.contains(&mark))?;
    Some(index.split('\n').filter(|line| !line.contains(&mark)).collect::<Vec<_>>().join("\n"))
}

/// A commit as a change to one file. Messages are "<verb> <path>" or "append to <path>".
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub commit: String,
    pub at: f64,
    pub who: String,
    pub verb: &'static str,
    pub path: String,
}

pub fn change_of(version: &MemoryVersion) -> Change {
    let mut words = version.message.split(' ');
    let verb = match words.next().unwrap_or("write") {
        "write" => "Saved",
        "edit" => "Edited",
        "append" => "Added to",
        "learn" => "Learned",
        "delete" => "Deleted",
        _ => "Changed",
    };
    Change {
        commit: version.commit.clone(),
        at: version.at.0,
        who: if version.author == "Owner" { "You".into() } else { version.author.clone() },
        verb,
        path: version.message.rsplit(' ').next().unwrap_or("").to_owned(),
    }
}

/// The newest change of each file. `activity` is newest first.
pub fn latest(activity: &[Change]) -> HashMap<&str, &Change> {
    let mut out = HashMap::new();
    for change in activity {
        out.entry(change.path.as_str()).or_insert(change);
    }
    out
}

/// Whether every word of `query` is in the topic's title, path or text.
pub fn matches(file: &MemoryFile, topic: &Topic, query: &str) -> bool {
    let text = format!("{} {} {}", topic.title, file.path, file.content).to_lowercase();
    query.to_lowercase().split_whitespace().all(|word| text.contains(word))
}

/// Lines removed, then lines added, between two versions of a file: `(added, line)`.
pub fn changed_lines<'a>(previous: Option<&'a str>, next: Option<&'a str>) -> Vec<(bool, &'a str)> {
    let lines = |text: Option<&'a str>| -> Vec<&'a str> {
        text.unwrap_or("").split('\n').filter(|line| !line.trim().is_empty()).collect()
    };
    let (before, after) = (lines(previous), lines(next));
    let removed = before.iter().filter(|line| !after.contains(line)).map(|line| (false, *line));
    let added = after.iter().filter(|line| !before.contains(line)).map(|line| (true, *line));
    removed.chain(added).collect()
}

/* ---------- The browser's state and changes ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Tab {
    #[default]
    Topics,
    Activity,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Mode {
    #[default]
    Read,
    Edit,
    History,
    New,
}

/// A topic that was just deleted, kept so that Undo can put it back.
#[derive(Debug, Clone)]
pub struct Deleted {
    pub path: String,
    pub title: String,
    pub content: String,
    /// The index before the delete took the topic's pointer out.
    pub index: Option<String>,
}

#[derive(Default)]
pub struct Browser {
    pub tab: Tab,
    pub query: TextEdit,
    /// The open topic; `None` opens the first one.
    pub selected: Option<String>,
    pub mode: Mode,
    pub title: TextEdit,
    pub draft: TextEdit,
    pub deleted: Option<Deleted>,
    pub notice: Option<String>,
    /// A save is on its way.
    pub busy: bool,
    /// The new topic that it makes. Its editor stays open until it is saved.
    pub making: Option<String>,
    /// The open file's commits, newest first, in history.
    pub versions: Vec<MemoryVersion>,
    /// The version picked in history.
    pub picked: Option<String>,
    /// The picked version's text (`None`: the topic was deleted in it), by commit.
    pub version: Option<(String, Option<String>)>,
    pub history_notice: Option<&'static str>,
}

/// The project whose memory is on show: `None` on Settings, Memory (general memory).
pub fn scope(s: &State) -> Option<String> {
    match &s.route {
        Route::ProjectMemory(id) => Some(id.clone()),
        _ => None,
    }
}

pub fn files(s: &State) -> &[MemoryFile] {
    match s.route {
        Route::ProjectMemory(_) => &s.data.project_memory,
        _ => &s.data.general_memory,
    }
}

fn index_of(s: &State) -> Option<String> {
    files(s).iter().find(|file| file.path == INDEX).map(|file| file.content.clone())
}

/// A scope's files and all its commits, as the Api has them now.
pub fn read(client: &Client, project_id: Option<&str>) -> Result<(Vec<MemoryFile>, Vec<MemoryVersion>), ()> {
    let project_id = project_id.map(str::to_owned);
    let files = client.call::<ListMemory>(&ListMemoryPayload { project_id: project_id.clone() }).map_err(|_| ())?;
    let activity = client.call::<MemoryHistory>(&MemoryHistoryPayload { project_id, path: None }).map_err(|_| ())?;
    Ok((files, activity))
}

/// Writes (or, with no text, deletes) each file in order, then reads the scope again.
fn save(s: &mut State, changes: Vec<(String, Option<String>)>) {
    let project_id = scope(s);
    s.memory.busy = true;
    s.memory.notice = None;
    run_job(s, move |client| {
        for (path, content) in changes {
            let done = match content {
                Some(content) => client
                    .call::<WriteMemory>(&WriteMemoryPayload {
                        project_id: project_id.clone(),
                        file: MemoryFile { path, content },
                    })
                    .is_ok(),
                None => {
                    client.call::<DeleteMemory>(&DeleteMemoryPayload { project_id: project_id.clone(), path }).is_ok()
                }
            };
            if !done {
                return Update::Memory(Err(()));
            }
        }
        Update::Memory(read(client, project_id.as_deref()))
    });
}

/// Turns learning from threads on or off for the memory on show.
pub fn flip_learning(s: &mut State) {
    let on = !s.data.memory_learning.unwrap_or(true);
    s.data.memory_learning = Some(on);
    s.memory.notice = None;
    let project_id = scope(s);
    run_job(s, move |client| {
        if client.call::<SetMemoryLearning>(&SetMemoryLearningPayload { project_id: project_id.clone(), on }).is_err() {
            return Update::Memory(Err(()));
        }
        Update::Memory(read(client, project_id.as_deref()))
    });
}

pub fn pick_tab(s: &mut State, tab: Tab) {
    s.memory.tab = tab;
}

pub fn pick_topic(s: &mut State, path: String) {
    s.memory.selected = Some(path);
    s.memory.mode = Mode::Read;
    s.memory.notice = None;
}

/// Opens a change from Activity: the file's history, with that version on show.
pub fn pick_change(s: &mut State, path: String, commit: String) {
    s.memory.selected = Some(path.clone());
    s.memory.notice = None;
    open_history(s, path, Some(commit));
}

pub fn new_topic(s: &mut State) {
    s.memory.mode = Mode::New;
    s.memory.making = None;
    let (title, text) = crate::forms::typed_topic(s).unwrap_or_default();
    s.memory.title = TextEdit::new(title);
    s.memory.draft = TextEdit::new(text);
    s.memory.notice = None;
}

pub fn edit(s: &mut State, path: String, content: String) {
    s.memory.selected = Some(path);
    s.memory.mode = Mode::Edit;
    s.memory.draft = TextEdit::new(crate::forms::typed_topic(s).map_or(content, |(_, text)| text));
    s.memory.notice = None;
}

/// Cancel in an editor: what is typed goes away.
pub fn discard(s: &mut State) {
    crate::forms::discard_editor(s);
    cancel(s);
}

pub fn cancel(s: &mut State) {
    s.memory.making = None;
    s.memory.mode = Mode::Read;
    s.memory.notice = None;
}

/// Opens (or, when it is open, closes) the history of the topic on show.
pub fn toggle_history(s: &mut State, path: String) {
    if s.memory.mode == Mode::History {
        cancel(s);
    } else {
        s.memory.notice = None;
        open_history(s, path, None);
    }
}

fn open_history(s: &mut State, path: String, commit: Option<String>) {
    s.memory.mode = Mode::History;
    s.memory.versions.clear();
    s.memory.version = None;
    s.memory.history_notice = None;
    s.memory.picked = commit.clone();
    let project_id = scope(s);
    let (history_scope, history_path) = (project_id.clone(), path.clone());
    run_job(s, move |client| {
        let versions = client
            .call::<MemoryHistory>(&MemoryHistoryPayload {
                project_id: history_scope,
                path: Some(history_path.clone()),
            })
            .unwrap_or_default();
        Update::MemoryVersions(history_path, versions)
    });
    if let Some(commit) = commit {
        read_version(s, path, commit);
    }
}

fn read_version(s: &mut State, path: String, commit: String) {
    let project_id = scope(s);
    run_job(s, move |client| {
        let content = client
            .call::<ReadMemoryVersion>(&ReadMemoryVersionPayload { project_id, path, commit: commit.clone() })
            .unwrap_or(None);
        Update::MemoryVersion(commit, content)
    });
}

pub fn pick_version(s: &mut State, path: String, commit: String) {
    s.memory.picked = Some(commit.clone());
    s.memory.version = None;
    s.memory.history_notice = None;
    read_version(s, path, commit);
}

/// Saves an old version's text as the newest version.
pub fn restore(s: &mut State, path: String, content: String) {
    let project_id = scope(s);
    s.memory.busy = true;
    run_job(s, move |client| {
        let file = MemoryFile { path: path.clone(), content };
        if client.call::<WriteMemory>(&WriteMemoryPayload { project_id: project_id.clone(), file }).is_err() {
            return Update::MemoryRestored(Err(()));
        }
        let versions = client
            .call::<MemoryHistory>(&MemoryHistoryPayload { project_id: project_id.clone(), path: Some(path) })
            .unwrap_or_default();
        Update::MemoryRestored(read(client, project_id.as_deref()).map(|(files, activity)| (files, activity, versions)))
    });
}

/// The new topic as its file.
fn new_content(s: &State) -> String {
    let (title, body) = (s.memory.title.text.trim(), s.memory.draft.text.trim());
    if body.is_empty() { format!("# {title}\n\n") } else { format!("# {title}\n\n{body}\n") }
}

/// The paths that a new topic cannot have. A try whose answer was lost can have made the topic: the
/// next one writes the same file.
pub fn taken(s: &State) -> Vec<String> {
    let content = new_content(s);
    files(s).iter().filter(|file| file.content != content).map(|file| file.path.clone()).collect()
}

/// Save in the editor, or of a new topic (its file, then its pointer in the index).
pub fn submit(s: &mut State) {
    if s.memory.busy {
        return;
    }
    if s.memory.mode == Mode::Edit {
        if let Some(path) = s.memory.selected.clone() {
            crate::forms::sends(s);
            let content = s.memory.draft.text.clone();
            save(s, vec![(path, Some(content))]);
        }
        return;
    }
    let title = s.memory.title.text.trim().to_owned();
    if title.is_empty() {
        s.memory.notice = Some("Give it a title.".into());
        return;
    }
    let path = path_for(&title, &taken(s));
    let content = new_content(s);
    let mut changes = vec![(path.clone(), Some(content))];
    if let Some(index) = index_with(index_of(s).as_deref(), &path, &title) {
        changes.push((INDEX.into(), Some(index)));
    }
    crate::forms::sends(s);
    s.memory.making = Some(path);
    save(s, changes);
}

/// Deletes a topic and its pointer in the index. Undo puts both back.
pub fn delete(s: &mut State, path: String, title: String, content: String) {
    let index = index_of(s);
    let mut changes = vec![(path.clone(), None)];
    if let Some(next) = index_without(index.as_deref(), &path) {
        changes.push((INDEX.into(), Some(next)));
    }
    s.memory.selected = None;
    s.memory.mode = Mode::Read;
    s.memory.deleted = Some(Deleted { path, title, content, index });
    save(s, changes);
}

pub fn undo(s: &mut State) {
    let Some(deleted) = s.memory.deleted.take() else { return };
    let mut changes = vec![(deleted.path.clone(), Some(deleted.content))];
    if let Some(index) = deleted.index {
        changes.push((INDEX.into(), Some(index)));
    }
    s.memory.selected = Some(deleted.path);
    s.memory.mode = Mode::Read;
    save(s, changes);
}

/// A save ended: the scope as it is now, or the save failed.
pub fn saved(s: &mut State, result: Result<(Vec<MemoryFile>, Vec<MemoryVersion>), ()>) {
    s.memory.busy = false;
    crate::forms::sent(s, result.is_ok());
    let made = s.memory.making.take();
    match result {
        Ok((files, activity)) => {
            store(s, files, activity);
            if made.is_some() {
                s.memory.selected = made;
                s.memory.mode = Mode::Read;
            }
            if s.memory.mode == Mode::Edit {
                s.memory.mode = Mode::Read;
            }
        }
        Err(()) => s.memory.notice = Some("Could not save. Try again.".into()),
    }
}

pub fn store(s: &mut State, files: Vec<MemoryFile>, activity: Vec<MemoryVersion>) {
    match s.route {
        Route::ProjectMemory(_) => {
            s.data.memory_files = files.len();
            s.data.project_memory = files;
        }
        _ => s.data.general_memory = files,
    }
    s.data.memory_activity = activity;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topics() {
        let topic = topic_of(
            "writing-style.md",
            "---\nname: Writing style\ndescription: How to write\n---\n# Writing style\n\nBe brief.\n",
        );
        assert_eq!(
            (topic.title.as_str(), topic.description.as_str(), topic.body.as_str()),
            ("Writing style", "How to write", "Be brief.")
        );
        let plain = topic_of("git_workflow.md", "- Squash [merge](x) pull *requests*.\n");
        assert_eq!((plain.title.as_str(), plain.description.as_str()), ("Git workflow", "Squash merge pull requests."));
        assert!(topic_of(INDEX, "# Memory index\n- [a.md](a.md): A\n").is_index);
        assert_eq!(topic_of("a.md", "# A title\ntext").title, "A title");
    }

    #[test]
    fn paths_and_index() {
        assert_eq!(path_for("Writing style!", &["writing-style.md".into()]), "writing-style-2.md");
        assert_eq!(path_for("??", &[]), "note.md");
        let index = index_with(None, "a.md", "A").unwrap_or_default();
        assert_eq!(index, "# Memory index\n- [a.md](a.md): A\n");
        assert_eq!(index_with(Some(&index), "a.md", "A"), None);
        assert_eq!(index_without(Some(&index), "a.md").as_deref(), Some("# Memory index\n"));
    }

    #[test]
    fn diffs() {
        assert_eq!(changed_lines(Some("a\nb"), Some("a\nc")), [(false, "b"), (true, "c")]);
    }
}
