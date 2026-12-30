//! Project storage over HTTP (`client/Attachments.ts`): `PUT` and `GET`
//! `{api}/files/{projectId}/{path}` with the owner token. Attachments go under
//! `attachments/<threadId>/<id>-<name>` before the message that carries them is sent.

use std::panic::resume_unwind;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use crate::config;
use crate::generated::contract::Attachment;
use crate::generated::num::Num;

/// At most this many files on one message (`MAX_ATTACHMENTS`).
pub const MAX_ATTACHMENTS: usize = 10;
/// One file may be at most this large (`MAX_ATTACHMENT_BYTES`).
pub const MAX_ATTACHMENT_BYTES: u64 = 30_000_000;
/// Text pasted in the message box that is longer than this becomes a file (`PASTED_TEXT_LIMIT`).
pub const PASTED_TEXT_LIMIT: usize = 4000;
/// Types shown as thumbnails (`IMAGE_TYPES`).
pub const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// A file waiting in the composer.
#[derive(Debug, Clone, PartialEq)]
pub struct Staged {
    /// Keeps two files of one name apart in storage.
    pub id: String,
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub content_type: String,
}

impl Staged {
    pub fn is_image(&self) -> bool {
        IMAGE_TYPES.contains(&self.content_type.as_str())
    }
}

/// The type a file's extension names.
pub fn content_type(path: &Path) -> String {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "md" | "markdown" => "text/markdown",
        "txt" | "log" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "html" => "text/html",
        _ => "application/octet-stream",
    }
    .into()
}

/// A file on this Mac; `None` for a folder, or when it is gone.
pub fn on_disk(path: &Path, id: String) -> Option<Staged> {
    let meta = std::fs::metadata(path).ok().filter(|meta| meta.is_file())?;
    Some(Staged {
        id,
        path: path.to_owned(),
        name: path.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_owned(),
        size: meta.len(),
        content_type: content_type(path),
    })
}

/// Files from a dialog or a drop, within the limits; says why any were left out.
pub fn stage(paths: &[PathBuf], already: usize, now_ms: f64) -> (Vec<Staged>, Option<String>) {
    let room = MAX_ATTACHMENTS.saturating_sub(already);
    let mut kept = Vec::new();
    let mut error = None;
    for (index, path) in paths.iter().enumerate() {
        let id = format!("{:08x}", (now_ms as u64).wrapping_mul(31).wrapping_add(index as u64) & 0xffff_ffff);
        let Some(file) = on_disk(path, id) else { continue };
        if file.size > MAX_ATTACHMENT_BYTES {
            let name = &file.name;
            error.get_or_insert(format!("{name} is over {} MB.", MAX_ATTACHMENT_BYTES / 1_000_000));
            continue;
        }
        if kept.len() >= room {
            error.get_or_insert(format!("Attach at most {MAX_ATTACHMENTS} files."));
            break;
        }
        kept.push(file);
    }
    (kept, error)
}

/// "Pasted text.txt", then "Pasted text 2.txt": two pastes on one message stay apart.
fn pasted_name(waiting: &[Staged]) -> String {
    let taken = |name: &String| waiting.iter().any(|file| file.name == *name);
    let first = "Pasted text.txt".to_owned();
    if !taken(&first) {
        return first;
    }
    (2..).map(|count| format!("Pasted text {count}.txt")).find(|name| !taken(name)).unwrap_or(first)
}

/// Keeps a long pasted text as a file on this Mac, in a folder of its own.
pub fn write_pasted(text: &str, waiting: &[Staged], now_ms: f64) -> std::io::Result<PathBuf> {
    let folder = std::env::temp_dir().join(format!("farstep-pasted-{}-{}", std::process::id(), now_ms as u64));
    std::fs::create_dir_all(&folder)?;
    let path = folder.join(pasted_name(waiting));
    std::fs::write(&path, text)?;
    Ok(path)
}

/// A file name safe for a storage path and a shell (`safeFileName`).
pub fn safe_file_name(name: &str) -> String {
    let mut clean = String::new();
    let mut in_bad = false;
    for c in name.chars() {
        let bad = c.is_control() || c == '/' || c == '\\';
        if bad && !in_bad {
            clean.push('-');
        } else if !bad {
            clean.push(c);
        }
        in_bad = bad;
    }
    let clean = clean.trim();
    let clean = if clean.is_empty() || clean == "." || clean == ".." { "file" } else { clean };
    clean.chars().take(120).collect()
}

fn encode(segment: &str) -> String {
    let mut out = String::new();
    for byte in segment.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn file_url(project_id: &str, path: &str) -> String {
    let path: Vec<String> = path.split('/').map(encode).collect();
    format!("{}/files/{}/{}", config::api_url(), encode(project_id), path.join("/"))
}

pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).build().into()
}

/// Adds the Cloudflare Access service token headers, when one is set.
pub fn with_access<B>(mut request: ureq::RequestBuilder<B>) -> ureq::RequestBuilder<B> {
    for (name, value) in config::access_headers() {
        request = request.header(name, value);
    }
    request
}

/// Stores `bytes` at `path` in the project's files (`PUT /files/...`). True when the Api took them.
pub fn put(project_id: &str, path: &str, bytes: &[u8], content_type: &str) -> bool {
    let token = config::token().unwrap_or_default();
    with_access(agent().put(file_url(project_id, path)))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", content_type)
        .send(bytes)
        .is_ok_and(|response| response.status().is_success())
}

/// One file of project storage may be this large (`MAX_FILE_BYTES`).
pub const MAX_FILE_BYTES: u64 = 100_000_000;

/// Stores a file of this Mac at `place`; says why it was not stored.
pub fn put_file(project_id: &str, place: &str, path: &Path) -> Result<(), String> {
    if std::fs::metadata(path).is_ok_and(|meta| meta.len() > MAX_FILE_BYTES) {
        return Err(format!("it is over {} MB.", MAX_FILE_BYTES / 1_000_000));
    }
    let bytes = std::fs::read(path).map_err(|_| "it could not be read.".to_owned())?;
    let token = config::token().unwrap_or_default();
    let mut response = with_access(agent().put(file_url(project_id, place)))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", content_type(path))
        .send(&bytes[..])
        .map_err(|_| "it was not uploaded.".to_owned())?;
    if response.status().is_success() {
        return Ok(());
    }
    // The Api says why in one line, such as "Project storage is full."
    let why = response.body_mut().with_config().limit(500).read_to_string().unwrap_or_default();
    Err(if why.trim().is_empty() || why.contains('<') { "it was not uploaded.".into() } else { why.trim().to_owned() })
}

/// So many files of a message go up at the same time, as in the web app.
const UPLOADS: usize = 3;

/// Runs `job` on each item, `most` at a time, and gives the results in the order of the items. The
/// first failure in that order is the answer, and no further item starts after one. Blocking.
fn side_by_side<T: Sync, R: Send>(
    items: &[T],
    most: usize,
    job: impl Fn(&T) -> Result<R, String> + Sync,
) -> Result<Vec<R>, String> {
    // Each one talks to the deployment that this thread talks to.
    let here = config::here();
    let (next, failed) = (AtomicUsize::new(0), AtomicBool::new(false));
    let work = || {
        config::on(here.clone(), || {
            let mut done = Vec::new();
            while !failed.load(Ordering::SeqCst) {
                let at = next.fetch_add(1, Ordering::SeqCst);
                let Some(item) = items.get(at) else { break };
                let result = job(item);
                failed.fetch_or(result.is_err(), Ordering::SeqCst);
                done.push((at, result));
            }
            done
        })
    };
    let mut done = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..most.min(items.len())).map(|_| scope.spawn(work)).collect();
        let ended = workers.into_iter().map(|worker| worker.join().unwrap_or_else(|why| resume_unwind(why)));
        ended.flatten().collect::<Vec<_>>()
    });
    done.sort_by_key(|(at, _)| *at);
    done.into_iter().map(|(_, result)| result).collect()
}

/// Uploads the staged files into the thread's attachments folder.
pub fn upload(project_id: &str, thread_id: &str, files: &[Staged]) -> Result<Vec<Attachment>, String> {
    side_by_side(files, UPLOADS, |file| {
        let bytes = std::fs::read(&file.path).map_err(|_| format!("{} is no longer available.", file.name))?;
        let path = format!("attachments/{thread_id}/{}-{}", file.id, safe_file_name(&file.name));
        if !put(project_id, &path, &bytes, &file.content_type) {
            return Err(format!("{} was not uploaded.", file.name));
        }
        Ok(Attachment {
            path,
            name: file.name.clone(),
            content_type: file.content_type.clone(),
            size: Num(file.size as f64),
        })
    })
}

/// The bytes of a stored file: `Ok(None)` when there is none, `Err` when it could not be read.
pub fn fetch(project_id: &str, path: &str) -> Result<Option<Vec<u8>>, ()> {
    let mut response = read(&file_url(project_id, path)).map_err(drop)?;
    match response.status().as_u16() {
        404 => Ok(None),
        200..=299 => {
            response.body_mut().with_config().limit(MAX_ATTACHMENT_BYTES).read_to_vec().map(Some).map_err(drop)
        }
        _ => Err(()),
    }
}

/// The bytes of a stored file that is shown here.
pub fn download(project_id: &str, path: &str) -> Option<Vec<u8>> {
    download_up_to(project_id, path, MAX_ATTACHMENT_BYTES)
}

/// The bytes of any stored file, to save a copy.
pub fn download_whole(project_id: &str, path: &str) -> Option<Vec<u8>> {
    download_up_to(project_id, path, MAX_FILE_BYTES)
}

/// A file for the screen of an extension, with its type. The Api decides if the screen may read it.
/// `opened`: the person opened this file with the screen.
pub fn download_for_screen(project_id: &str, path: &str, screen: &str, opened: bool) -> Option<(Vec<u8>, String)> {
    let opened = if opened { "&opened=1" } else { "" };
    let url = format!("{}?screen={}{opened}", file_url(project_id, path), encode(screen));
    let mut response = read(&url).ok().filter(|response| response.status().is_success())?;
    let kind = response.headers().get("content-type").and_then(|kind| kind.to_str().ok()).unwrap_or_default();
    let kind = kind.to_owned();
    Some((response.body_mut().with_config().limit(MAX_FILE_BYTES).read_to_vec().ok()?, kind))
}

/// Keeps its connections for the next file. A server that says nothing must not hold up the files that
/// wait behind this one; the time for the file itself has room for a slow line.
static READER: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(300)))
        .build()
        .into()
});

fn read(url: &str) -> Result<ureq::http::Response<ureq::Body>, ureq::Error> {
    let token = config::token().unwrap_or_default();
    with_access(READER.get(url)).header("authorization", format!("Bearer {token}")).call()
}

fn download_up_to(project_id: &str, path: &str, limit: u64) -> Option<Vec<u8>> {
    let mut response = read(&file_url(project_id, path)).ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.body_mut().with_config().limit(limit).read_to_vec().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_go_up_side_by_side_and_keep_their_order() {
        let slow_first = |ms: &u64| {
            std::thread::sleep(Duration::from_millis(*ms));
            if *ms == 7 { Err(format!("{ms} was not uploaded.")) } else { Ok(*ms) }
        };
        assert_eq!(side_by_side(&[40, 1, 20, 2], 3, slow_first), Ok(vec![40, 1, 20, 2]));
        assert_eq!(side_by_side(&[40, 7, 20, 2], 3, slow_first), Err("7 was not uploaded.".into()));
    }

    #[test]
    fn names_and_urls() {
        assert_eq!(safe_file_name("a/b\\c\u{1}.png"), "a-b-c-.png");
        assert_eq!(safe_file_name(" .. "), "file");
        assert_eq!(encode("my file (1).png"), "my%20file%20(1).png");
    }
}
