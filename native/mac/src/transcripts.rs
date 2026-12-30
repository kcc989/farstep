//! The messages of the last chats and threads that were open on this Mac, one file each in
//! the deployment's `transcripts` folder. One that opens shows them at once; then the server sends that
//! part again, and `place::apply_replay` puts in what is new. Only the part that a chat opens with is kept.
//!
//! Like the lists of `cache.rs` they belong to one server and token, and go at sign-out.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::app::{DRAFT_ID, Data, State, entry_id, thread_on_show};
use crate::generated::contract::Entry;
use crate::place::Part;

/// How many chats and threads are kept: those shown last.
const MOST: usize = 200;
/// The longest input or output of a tool that is kept whole. The server sends the rest.
const LONGEST: usize = 8 * 1024;
/// A thread with more than this is not kept: to read it would hold up the window.
const MAX_BYTES: usize = 3 * 1024 * 1024;

/// The threads deleted in this run. One may still be on show, and must not be kept again.
static DELETED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

#[derive(Deserialize)]
struct Kept {
    owner: String,
    entries: Vec<Entry>,
    /// Which part of the thread it is. A file from before that has all of it.
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    older: bool,
    #[serde(default)]
    above: Vec<Entry>,
    #[serde(default)]
    read_to: Option<String>,
}

#[derive(Serialize)]
struct Keeps<'a> {
    owner: &'a str,
    entries: &'a [Entry],
    from: Option<&'a str>,
    older: bool,
    above: &'a [Entry],
    read_to: Option<&'a str>,
}

/// `<project>.<thread>.json`; `None` for an id that is no plain file name.
fn file_name(project: &str, thread: &str) -> Option<String> {
    let plain = |id: &str| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    (plain(project) && plain(thread)).then(|| format!("{project}.{thread}.json"))
}

fn shorten(text: &mut String) {
    if text.len() > LONGEST {
        text.truncate(text.floor_char_boundary(LONGEST));
    }
}

/// The entries as they are kept: stored ones only, with long tool texts cut.
fn to_keep(entries: &[Entry]) -> Vec<Entry> {
    let stored = entries.iter().filter(|entry| !entry_id(entry).starts_with(DRAFT_ID));
    stored
        .cloned()
        .map(|mut entry| {
            match &mut entry {
                Entry::ToolCall { input, .. } => shorten(input),
                Entry::ToolResult { output, .. } => shorten(output),
                _ => {}
            }
            entry
        })
        .collect()
}

/// Deletes all but the `most` newest files.
fn prune(dir: &Path, most: usize) {
    let files = std::fs::read_dir(dir).into_iter().flatten().filter_map(Result::ok);
    let mut files: Vec<(SystemTime, PathBuf)> =
        files.filter_map(|file| Some((file.metadata().ok()?.modified().ok()?, file.path()))).collect();
    files.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    for (_, path) in files.into_iter().skip(most) {
        let _ = std::fs::remove_file(path);
    }
}

fn write(dir: &Path, owner: &str, project: &str, thread: &str, part: &Part, entries: &[Entry]) -> std::io::Result<()> {
    let Some(name) = file_name(project, thread) else { return Ok(()) };
    let path = dir.join(name);
    let Part { from, older, above, read_to, .. } = part;
    let (from, read_to) = (from.as_deref(), read_to.as_deref());
    let keeps = Keeps { owner, entries: &to_keep(entries), from, older: *older, above: &to_keep(above), read_to };
    let bytes = serde_json::to_vec(&keeps).map_err(std::io::Error::other)?;
    if bytes.len() > MAX_BYTES {
        // An older copy would lack what is on show now.
        let _ = std::fs::remove_file(path);
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    let new = path.with_extension("new");
    std::fs::write(&new, bytes)?;
    std::fs::rename(new, path)?;
    prune(dir, MOST);
    Ok(())
}

fn read(dir: &Path, owner: &str, project: &str, thread: &str) -> Option<(Part, Vec<Entry>)> {
    let bytes = std::fs::read(dir.join(file_name(project, thread)?)).ok()?;
    let kept: Kept = serde_json::from_slice(&bytes).ok()?;
    let Kept { from, older, above, read_to, .. } = kept;
    (kept.owner == owner).then_some((Part { from, older, above, skip: 0, read_to }, kept.entries))
}

/// The kept messages of the chat or thread on show, or none.
pub fn of_shown(s: &State) -> Option<(Part, Vec<Entry>)> {
    let (dir, thread) = (crate::config::transcripts_dir()?, thread_on_show(s)?);
    let (part, entries) = read(&dir, &crate::cache::owner_now(), s.route.project_id()?, &thread)?;
    if part.from.is_some() {
        return Some((part, entries));
    }
    // An older app kept all of the thread.
    let mut all = Data::default();
    all.set_part(part, entries);
    Some(all.opening(0))
}

/// Keeps the messages on show, once the server has sent some of them.
pub fn keep(s: &State) {
    if !s.read || s.data.entries.is_empty() {
        return;
    }
    let (Some(dir), Some(project), Some(thread)) =
        (crate::config::transcripts_dir(), s.route.project_id(), thread_on_show(s))
    else {
        return;
    };
    let gone = DELETED.lock().is_ok_and(|deleted| deleted.as_ref().is_some_and(|ids| ids.contains(&thread)));
    if gone {
        return;
    }
    let (part, entries) = s.data.opening(crate::place::read(s));
    if let Err(e) = write(&dir, &crate::cache::owner_now(), project, &thread, &part, &entries) {
        eprintln!("Farstep: could not keep the messages: {e}");
    }
}

/// Keeps what each side shows, and the page under a window.
pub fn keep_all(s: &State) {
    let under = s.under.as_deref();
    let others = [s.beside.as_deref(), under, under.and_then(|page| page.beside.as_deref())];
    for state in std::iter::once(s).chain(others.into_iter().flatten()) {
        keep(state);
    }
}

/// Forgets a thread that was deleted, for good.
pub fn deleted(id: &str) {
    if let Ok(mut deleted) = DELETED.lock() {
        deleted.get_or_insert_default().insert(id.to_owned());
    }
    forget(|_, thread| thread == id);
}

/// Forgets the chats and threads for which `gone` says so, by project and thread.
pub fn forget(gone: impl Fn(&str, &str) -> bool) {
    let dir = crate::config::transcripts_dir().and_then(|dir| std::fs::read_dir(dir).ok());
    for file in dir.into_iter().flatten().filter_map(Result::ok) {
        let name = file.file_name();
        let ids = name.to_str().and_then(|name| name.strip_suffix(".json")?.split_once('.'));
        if ids.is_some_and(|(project, thread)| gone(project, thread)) {
            let _ = std::fs::remove_file(file.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{LONGEST, prune, read, write};
    use crate::app::DRAFT_ID;
    use crate::generated::contract::Entry;
    use crate::generated::num::Num;
    use crate::place::Part;

    #[test]
    fn keeps_stored_messages_for_their_owner() {
        let dir = std::env::temp_dir().join(format!("farstep-transcripts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let said = |id: &str| Entry::Assistant {
            id: id.into(),
            at: Num(1.0),
            text: "Hello".into(),
            attachments: None,
            note: None,
            reactions: None,
            shell: None,
        };
        let part = Part { from: Some("1".into()), older: true, read_to: Some("2".into()), ..Part::default() };
        let output = "é".repeat(LONGEST);
        let result = Entry::ToolResult { id: "2".into(), at: Num(1.0), call_id: "c".into(), output, is_error: false };
        write(&dir, "me", "p", "t", &part, &[said("1"), result, said(&format!("{DRAFT_ID}3"))]).unwrap();

        let (part, kept) = read(&dir, "me", "p", "t").unwrap();
        assert_eq!((part.from.as_deref(), part.older, part.read_to.as_deref()), (Some("1"), true, Some("2")));
        assert_eq!((kept.len(), &kept[0]), (2, &said("1")));
        assert!(matches!(&kept[1], Entry::ToolResult { output, .. } if output.len() == LONGEST));
        assert!(read(&dir, "someone else", "p", "t").is_none());
        assert!(read(&dir, "me", "..", "t").is_none());

        prune(&dir, 0);
        assert!(read(&dir, "me", "p", "t").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
