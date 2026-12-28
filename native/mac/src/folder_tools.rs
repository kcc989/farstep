//! The file tools of a chat that works in a folder on this Mac: read, write, edit, glob and grep.
//!
//! They run in a process of their own (`farstep-mac --in-folder`) behind the wall of the folder
//! (`folder_sandbox.rs`), never in the app. So a path that leads out, also through a link, is refused
//! by macOS and not by a check here. Their answers read like those of the tools in a cloud workspace
//! (`WorkspaceTools.ts`).

use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;

use crate::generated::contract::{FolderAnswer, FolderAnswerImage};

/// How much of a file one read gives.
const LINES: usize = 2000;
const CHARACTERS: usize = 60_000;
const LINE_LENGTH: usize = 2000;
/// A larger file is for a command.
const LARGEST: u64 = 20_000_000;
const LARGEST_PICTURE: u64 = 1_000_000;
const NAMES: usize = 300;
const FOUND: usize = 500;
const MATCHES: usize = 300;
const MATCH_LENGTH: usize = 400;

#[derive(Deserialize)]
#[serde(tag = "tool", content = "input", rename_all = "lowercase")]
enum Call {
    Read {
        path: String,
        offset: Option<f64>,
        limit: Option<f64>,
    },
    Write {
        path: String,
        content: String,
    },
    Edit {
        path: String,
        old_text: String,
        new_text: String,
        #[serde(default)]
        replace_all: bool,
    },
    Glob {
        pattern: String,
        path: Option<String>,
    },
    Grep {
        pattern: String,
        path: Option<String>,
        glob: Option<String>,
    },
}

/// Whether this file has the tool.
pub fn has(tool: &str) -> bool {
    ["read", "write", "edit", "glob", "grep"].contains(&tool)
}

/// `farstep-mac --in-folder`: one call from the input, and its answer on the output.
pub fn main() {
    let mut asked = String::new();
    let _read = std::io::stdin().read_to_string(&mut asked);
    let answer = run(Path::new("."), &asked);
    if let Ok(text) = serde_json::to_string(&answer) {
        let _told = std::io::stdout().write_all(text.as_bytes());
    }
}

fn run(folder: &Path, asked: &str) -> FolderAnswer {
    let done = match serde_json::from_str(asked) {
        Ok(Call::Read { path, offset, limit }) => read(folder, &path, whole(offset, 1), whole(limit, LINES)),
        Ok(Call::Write { path, content }) => write(folder, &path, &content),
        Ok(Call::Edit { path, old_text, new_text, replace_all }) => {
            edit(folder, &path, &old_text, &new_text, replace_all)
        }
        Ok(Call::Glob { pattern, path }) => glob(folder, &pattern, path.as_deref().unwrap_or(".")),
        Ok(Call::Grep { pattern, path, glob }) => grep(folder, &pattern, path.as_deref().unwrap_or("."), glob),
        Err(error) => Err(format!("The arguments are not right: {error}")),
    };
    done.unwrap_or_else(|text| FolderAnswer { text, is_error: true, image: None })
}

type Done = Result<FolderAnswer, String>;

fn says(text: String) -> Done {
    Ok(FolderAnswer { text, is_error: false, image: None })
}

fn whole(asked: Option<f64>, usual: usize) -> usize {
    asked.map_or(usual, |number| number.max(1.0) as usize)
}

fn why(path: &str, error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => format!("There is no file {path}."),
        std::io::ErrorKind::PermissionDenied => format!(
            "macOS refused {path}. It is outside the folder, or it is a file of git that this chat may not change."
        ),
        _ => format!("{path}: {error}"),
    }
}

fn denied(path: &str) -> String {
    why(path, &std::io::Error::from(std::io::ErrorKind::PermissionDenied))
}

/// Resolves an existing path inside `folder`. System files that `folder.sb` lets commands run are
/// still outside the folder's own file tools.
fn existing_in(folder: &Path, path: &str) -> Result<PathBuf, String> {
    let root = folder.canonicalize().map_err(|error| why(path, &error))?;
    let real = folder.join(path).canonicalize().map_err(|error| why(path, &error))?;
    if !real.starts_with(&root) {
        return Err(denied(path));
    }
    Ok(real)
}

/// Resolves a path to write inside `root`, also when some of its directories or a broken link are there.
fn write_at(root: &Path, target: &Path, shown: &str, depth: usize) -> Result<PathBuf, String> {
    if depth > 8 {
        return Err(denied(shown));
    }
    let mut normalized = if target.is_absolute() { PathBuf::new() } else { root.to_path_buf() };
    for part in target.components() {
        match part {
            Component::RootDir => normalized.push("/"),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    normalized.push("/");
                }
            }
            Component::Normal(name) => normalized.push(name),
            Component::Prefix(_) => return Err(denied(shown)),
        }
    }
    let Ok(inside) = normalized.strip_prefix(root) else {
        return Err(denied(shown));
    };
    if inside.as_os_str().is_empty() {
        return Err(format!("{shown} is a folder."));
    }
    let parts: Vec<_> = inside.components().collect();
    let mut at = root.to_path_buf();
    for (index, part) in parts.iter().enumerate() {
        at.push(part);
        if std::fs::symlink_metadata(&at).is_ok() {
            match at.canonicalize() {
                Ok(real) if real.starts_with(root) => at = real,
                Ok(_) => return Err(denied(shown)),
                Err(_) => {
                    let link = std::fs::read_link(&at).map_err(|error| why(shown, &error))?;
                    let mut next = at.parent().unwrap_or(root).join(link);
                    for rest in &parts[index + 1..] {
                        next.push(rest);
                    }
                    return write_at(root, &next, shown, depth + 1);
                }
            }
        }
    }
    Ok(at)
}

/// The file, when it is one that ends: a pipe or a device would never.
fn open(at: &Path, path: &str) -> Result<Vec<u8>, String> {
    let about = std::fs::metadata(at).map_err(|error| why(path, &error))?;
    if !about.is_file() {
        return Err(format!("{path} is not a file."));
    }
    if about.len() > LARGEST {
        return Err(format!("{path} has {} bytes. Look at a part of it with a command.", about.len()));
    }
    std::fs::read(at).map_err(|error| why(path, &error))
}

fn read(folder: &Path, path: &str, start: usize, count: usize) -> Done {
    let at = existing_in(folder, path)?;
    if at.is_dir() {
        let list = std::fs::read_dir(&at).map_err(|error| why(path, &error))?;
        let mut names: Vec<String> = list
            .flatten()
            .map(|item| {
                let name = item.file_name().to_string_lossy().into_owned();
                if item.path().is_dir() { name + "/" } else { name }
            })
            .collect();
        names.sort();
        names.truncate(NAMES);
        return says(format!("{path} is a folder:\n{}", names.join("\n")));
    }
    if let Some(mime_type) = picture(path) {
        let bytes = open(&at, path)?;
        if bytes.len() as u64 > LARGEST_PICTURE {
            return Err(format!("{path} is larger than 1 MB. Make a smaller picture first, for example with sips."));
        }
        let data = crate::audio::base64(&bytes);
        let image = Some(FolderAnswerImage { data, mime_type: mime_type.into() });
        return Ok(FolderAnswer { text: path.to_owned(), is_error: false, image });
    }
    let bytes = open(&at, path)?;
    if bytes.iter().take(8000).any(|byte| *byte == 0) {
        return Err(format!("{path} is not a text file ({} bytes).", bytes.len()));
    }
    says(numbered(&String::from_utf8_lossy(&bytes), start, count))
}

fn picture(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Lines with their numbers, and how to read on when there are more.
fn numbered(text: &str, start: usize, count: usize) -> String {
    let mut lines: Vec<&str> = text.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let (mut shown, mut size, mut last) = (String::new(), 0, start - 1);
    for (index, line) in lines.iter().enumerate().skip(start - 1).take(count) {
        let cut: String = line.chars().take(LINE_LENGTH).collect();
        let mark = if cut.len() < line.len() { " [line cut]" } else { "" };
        size += cut.len() + 8;
        if size > CHARACTERS && !shown.is_empty() {
            break;
        }
        shown += &format!("{:>6}\t{cut}{mark}\n", index + 1);
        last = index + 1;
    }
    if shown.is_empty() {
        shown = "(no lines here)\n".into();
    }
    if last < lines.len() || start > 1 {
        let more = if last < lines.len() { format!(" Read on with offset {}.", last + 1) } else { String::new() };
        shown += &format!("\n[Lines {start} to {last} of {}.{more}]\n", lines.len());
    }
    shown
}

fn write(folder: &Path, path: &str, content: &str) -> Done {
    let root = folder.canonicalize().map_err(|error| why(path, &error))?;
    let at = write_at(&root, Path::new(path), path, 0)?;
    if let Some(above) = at.parent() {
        std::fs::create_dir_all(above).map_err(|error| why(path, &error))?;
    }
    std::fs::write(&at, content).map_err(|error| why(path, &error))?;
    says(format!("Wrote {path}."))
}

fn edit(folder: &Path, path: &str, old: &str, new: &str, all: bool) -> Done {
    if old.is_empty() {
        return Err("old_text is empty. To make a file, use write.".into());
    }
    let at = existing_in(folder, path)?;
    let text = String::from_utf8(open(&at, path)?).map_err(|_| format!("{path} is not a text file."))?;
    let places: Vec<usize> =
        text.match_indices(old).map(|(start, _)| text[..start].matches('\n').count() + 1).collect();
    match places.len() {
        0 => return Err(near_miss(&text, old, path)),
        1 => {}
        count if !all => {
            let lines: Vec<String> = places.iter().take(20).map(usize::to_string).collect();
            return Err(format!(
                "Not changed: old_text is there {count} times, at lines {}. Give more of the text around it, or set replace_all.",
                lines.join(", ")
            ));
        }
        _ => {}
    }
    std::fs::write(&at, text.replace(old, new)).map_err(|error| why(path, &error))?;
    says(format!("Changed {} place{}.", places.len(), if places.len() == 1 { "" } else { "s" }))
}

/// Why the text was not found. Most often only its spaces differ.
fn near_miss(text: &str, old: &str, path: &str) -> String {
    let plain = |line: &str| line.split_whitespace().collect::<Vec<_>>().join(" ");
    let lines: Vec<&str> = text.split('\n').collect();
    let wanted: Vec<String> = old.trim_matches('\n').split('\n').map(plain).collect();
    let found = lines
        .windows(wanted.len())
        .position(|part| part.iter().zip(&wanted).all(|(line, wanted)| plain(line) == *wanted));
    match found {
        Some(at) => format!(
            "Not changed: old_text differs in its spaces from lines {} to {}, which are:\n{}",
            at + 1,
            at + wanted.len(),
            lines[at..at + wanted.len()].join("\n")
        ),
        None => format!("Not changed: old_text is not in {path}. Read the file again."),
    }
}

/// Whether a path fits a glob: `*` and `?` stay in one name, `**` does not, `{a,b}` is either.
fn fits(glob: &[u8], path: &[u8]) -> bool {
    match glob {
        [] => path.is_empty(),
        [b'*', b'*', b'/', rest @ ..] => {
            fits(rest, path) || path.iter().enumerate().any(|(at, byte)| *byte == b'/' && fits(rest, &path[at + 1..]))
        }
        [b'*', b'*', rest @ ..] => (0..=path.len()).any(|at| fits(rest, &path[at..])),
        [b'*', rest @ ..] => {
            let name = path.iter().position(|byte| *byte == b'/').unwrap_or(path.len());
            (0..=name).any(|at| fits(rest, &path[at..]))
        }
        [b'?', rest @ ..] => path.first().is_some_and(|byte| *byte != b'/') && fits(rest, &path[1..]),
        [b'{', rest @ ..] if rest.contains(&b'}') => {
            let end = rest.iter().position(|byte| *byte == b'}').unwrap_or(0);
            rest[..end]
                .split(|byte| *byte == b',')
                .any(|either| path.strip_prefix(either).is_some_and(|left| fits(&rest[end + 1..], left)))
        }
        [byte, rest @ ..] => path.first() == Some(byte) && fits(rest, &path[1..]),
    }
}

/// Not `node_modules` and `.git`, and through no link: a link can lead back up.
fn files(at: &Path, name: &str, found: &mut Vec<String>) {
    let Ok(list) = std::fs::read_dir(at) else { return };
    for item in list.flatten() {
        let own = item.file_name().to_string_lossy().into_owned();
        let path = if name.is_empty() { own.clone() } else { format!("{name}/{own}") };
        match item.file_type() {
            Ok(kind) if kind.is_dir() && own != ".git" && own != "node_modules" => files(&item.path(), &path, found),
            Ok(kind) if kind.is_file() => found.push(path),
            _ => {}
        }
    }
}

fn glob(folder: &Path, pattern: &str, path: &str) -> Done {
    let at = existing_in(folder, path)?;
    std::fs::read_dir(&at).map_err(|error| why(path, &error))?;
    let pattern = if pattern.contains('/') {
        pattern.trim_start_matches("./").trim_start_matches('/').into()
    } else {
        format!("**/{pattern}")
    };
    let mut found = Vec::new();
    files(&at, "", &mut found);
    found.retain(|file| fits(pattern.as_bytes(), file.as_bytes()));
    found.sort();
    let (count, before) = (found.len(), path.trim_start_matches("./").trim_end_matches('/'));
    found.truncate(FOUND);
    let mut text = found
        .iter()
        .map(|file| if ["", "."].contains(&before) { file.clone() } else { format!("{before}/{file}") })
        .collect::<Vec<_>>()
        .join("\n");
    if count > FOUND {
        text += &format!("\n[{} more are left out.]", count - FOUND);
    }
    says(if count == 0 { "No file fits.".into() } else { text })
}

fn grep(folder: &Path, pattern: &str, path: &str, only: Option<String>) -> Done {
    existing_in(folder, path)?;
    let mut command = Command::new("grep");
    command.args(["-rnIE", "--exclude-dir=.git", "--exclude-dir=node_modules"]);
    if let Some(only) = only {
        command.arg(format!("--include={only}"));
    }
    let mut child = command
        .args(["-e", pattern, "--", path])
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("grep: {error}"))?;
    let (mut lines, mut more) = (Vec::new(), false);
    if let Some(out) = child.stdout.take() {
        let mut reader = std::io::BufReader::new(out);
        let mut line = Vec::new();
        while std::io::BufRead::read_until(&mut reader, b'\n', &mut line).is_ok_and(|size| size > 0) {
            if lines.len() == MATCHES {
                more = true;
                break;
            }
            let text = String::from_utf8_lossy(&line);
            lines.push(text.trim_end().trim_start_matches("./").chars().take(MATCH_LENGTH).collect::<String>());
            line.clear();
        }
    }
    let _ended = child.kill();
    let mut trouble = String::new();
    if let Some(mut errors) = child.stderr.take() {
        let _read = errors.read_to_string(&mut trouble);
    }
    let _done = child.wait();
    if lines.is_empty() {
        return if trouble.trim().is_empty() { says("Nothing found.".into()) } else { Err(trouble.trim().to_owned()) };
    }
    if more {
        lines.push(format!("[Only the first {MATCHES} lines are here.]"));
    }
    says(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_that_is_not_clear_leaves_the_file_as_it_is() {
        let folder = std::env::temp_dir().join(format!("farstep-tools-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("src/deep")).unwrap();
        let call = |tool: &str, input: serde_json::Value| {
            run(&folder, &serde_json::json!({ "tool": tool, "input": input }).to_string())
        };
        let text = "one\r\n  two\none\n";
        assert!(!call("write", serde_json::json!({ "path": "src/deep/a.ts", "content": text })).is_error);
        for old in ["one", "", "none", " two\none\n\n"] {
            let input = serde_json::json!({ "path": "src/deep/a.ts", "old_text": old, "new_text": "x" });
            assert!(call("edit", input).is_error, "{old}");
        }
        assert_eq!(std::fs::read_to_string(folder.join("src/deep/a.ts")).unwrap(), text);
        let input =
            serde_json::json!({ "path": "src/deep/a.ts", "old_text": "one", "new_text": "1", "replace_all": true });
        assert!(!call("edit", input).is_error);
        assert_eq!(std::fs::read_to_string(folder.join("src/deep/a.ts")).unwrap(), "1\r\n  two\n1\n");

        assert_eq!(call("glob", serde_json::json!({ "pattern": "*.{js,ts}" })).text, "src/deep/a.ts");
        assert_eq!(call("glob", serde_json::json!({ "pattern": "src/*.ts" })).text, "No file fits.");
        assert_eq!(call("grep", serde_json::json!({ "pattern": "t.o" })).text, "src/deep/a.ts:2:  two");
        assert!(
            call("read", serde_json::json!({ "path": "src/deep/a.ts", "offset": 2, "limit": 1 }))
                .text
                .starts_with("     2\t  two\n\n[Lines 2 to 2 of 3. Read on")
        );

        let outside = std::env::temp_dir().join(format!("farstep-tools-out-{}", std::process::id()));
        std::fs::write(&outside, "outside").unwrap();
        std::os::unix::fs::symlink(&outside, folder.join("out-link")).unwrap();
        std::os::unix::fs::symlink(outside.with_file_name("dangling-out"), folder.join("dangling-link")).unwrap();
        std::os::unix::fs::symlink(folder.join("src/deep/a.ts"), folder.join("in-link")).unwrap();
        assert!(!call("read", serde_json::json!({ "path": "in-link" })).is_error);
        for bad in ["out-link", "/etc/hosts", "../.."] {
            assert!(call("read", serde_json::json!({ "path": bad })).is_error, "{bad}");
            assert!(call("grep", serde_json::json!({ "pattern": ".", "path": bad })).is_error, "{bad}");
        }
        assert!(call("write", serde_json::json!({ "path": "dangling-link", "content": "x" })).is_error);
        assert!(call("write", serde_json::json!({ "path": "new/../../out", "content": "x" })).is_error);
        std::fs::remove_file(outside).unwrap();
        std::fs::remove_dir_all(folder).unwrap();
    }
}
