//! Where the app reaches the Api, kept between runs (the web app's localStorage):
//! `~/Library/Application Support/farstep/config.json` on macOS, `$XDG_CONFIG_HOME/farstep`
//! (or `~/.config/farstep`) elsewhere. A build for a renamed deployment (`FARSTEP_LEGACY_NAME`
//! at build time) also reads the file in the old name's folder until it saves a new one.
//!
//! The Mac can be signed in to several deployments. The one in use is at the top of the file, as
//! when there was only one, and the rest are under `others`. Each keeps its drafts, cache and
//! messages in a folder of its own (`Deployment::id`). `deployments.rs` changes between them.
//!
//! `FARSTEP_API_URL`, `FARSTEP_TOKEN` and `FARSTEP_ACCESS_CLIENT_ID` /
//! `FARSTEP_ACCESS_CLIENT_SECRET` win over it.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

pub const DEFAULT_API: &str = "http://localhost:8787";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    /// Names the folder that holds what is kept of it. The first one has none: its files are
    /// beside the config, where they were before there could be more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// What the person calls it; without a name it goes by its address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// A Cloudflare Access service token, for a server behind Access.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_client_secret: Option<String>,
    /// The Cloudflare Access sign-in (a JWT) from Sign in with browser, sent as `cf-access-token`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    /// The web app's address, for share links (`{webUrl}/s/{token}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_url: Option<String>,
    /// The model a new chat starts on, as `credentialId|model`: the last pick on Home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_chat_model: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// The deployment in use.
    #[serde(flatten)]
    pub here: Deployment,
    /// The other deployments that this Mac knows.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub others: Vec<Deployment>,
    /// The person turned off "Suggest the next message" on this Mac.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_suggestions: Option<bool>,
    /// The person turned off the notifications of this kind on this Mac.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_waiting_notices: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_review_notices: Option<bool>,
    /// The person wants every step of the agent's work open on this Mac.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub all_steps: Option<bool>,
    /// The widths the person gave the sidebar and the side panel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widths: Option<crate::sizes::Widths>,
}

/// `FARSTEP_<name>` from the environment.
fn env(name: &str) -> Option<String> {
    std::env::var(format!("FARSTEP_{name}")).ok()
}

/// The folder name a renamed deployment's app used before, set at build time.
const LEGACY: Option<&str> = option_env!("FARSTEP_LEGACY_NAME");

/// The config file in the app's folder named `folder`.
fn path_in(folder: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let dir = if cfg!(target_os = "macos") {
        home?.join("Library/Application Support").join(folder)
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| home.map(|h| h.join(".config")))?.join(folder)
    };
    Some(dir.join("config.json"))
}

fn path() -> Option<PathBuf> {
    path_in("farstep")
}

/// A file as it was read last, with what tells it from the one that a save puts in its place.
struct Read {
    path: PathBuf,
    mark: (u64, i64, i64, u64),
    config: Option<Config>,
}

/// Reads the file only when it is another one than last time: each poll asks for the deployment.
fn load(path: &Path) -> Option<Config> {
    use std::os::unix::fs::MetadataExt;
    static LAST: Mutex<Option<Read>> = Mutex::new(None);
    let about = std::fs::metadata(path).ok()?;
    let mark = (about.ino(), about.mtime(), about.mtime_nsec(), about.size());
    let mut last = LAST.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some(known) = last.as_ref().filter(|known| known.path == path && known.mark == mark) {
        return known.config.clone();
    }
    let config = std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    *last = Some(Read { path: path.to_owned(), mark, config: config.clone() });
    config
}

/// The saved file (the legacy folder's when there is no new one yet), or nothing saved.
pub fn read() -> Config {
    let load = |path: PathBuf| load(&path);
    let legacy = LEGACY.filter(|name| !name.is_empty() && *name != "farstep");
    path().and_then(load).or_else(|| legacy.and_then(path_in).and_then(load)).unwrap_or_default()
}

pub fn write(config: &Config) -> std::io::Result<()> {
    put(path(), &serde_json::to_vec_pretty(config).map_err(std::io::Error::other)?)
}

/// Puts the new file in place at once, so that a quit in the middle leaves the old one whole.
fn put(path: Option<PathBuf>, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let path = path.ok_or_else(|| std::io::Error::other("no home folder"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let new = path.with_extension("json.new");
    let _old = std::fs::remove_file(&new);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&new)?;
    file.write_all(bytes)?;
    std::fs::rename(new, path)
}

thread_local! {
    /// The deployment that a job off the UI thread was started for.
    static PINNED: RefCell<Option<Deployment>> = const { RefCell::new(None) };
}

/// The deployment that this thread talks to: the one its job was started for, else the one in use.
pub fn here() -> Deployment {
    PINNED.with_borrow(Clone::clone).unwrap_or_else(|| read().here)
}

/// Runs `job` off the UI thread. All it sends goes to the deployment in use now, also when the
/// person changes to another one before it ends.
pub fn spawn(job: impl FnOnce() + Send + 'static) {
    let here = here();
    std::thread::spawn(move || {
        PINNED.set(Some(here));
        job();
    });
}

/// Runs `act` for `deployment`, whichever is in use.
pub fn on<T>(deployment: Deployment, act: impl FnOnce() -> T) -> T {
    let before = PINNED.replace(Some(deployment));
    let done = act();
    PINNED.set(before);
    done
}

/// This thread's deployment as the file has it now: other than `here` once the person signed out.
/// `None` when it is gone from this Mac.
pub fn saved_here() -> Option<Deployment> {
    let (id, saved) = (here().id, read());
    std::iter::once(saved.here).chain(saved.others).find(|deployment| deployment.id == id)
}

/// The folder of what is kept of this thread's deployment.
fn folder() -> Option<PathBuf> {
    let beside = path()?.parent()?.to_path_buf();
    Some(match here().id {
        Some(id) => beside.join("deployments").join(id),
        None => beside,
    })
}

/// `drafts.json` in the deployment's folder: the text of each message that is not sent, by chat.
pub fn read_drafts() -> BTreeMap<String, String> {
    let bytes = drafts_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn drafts_path() -> Option<PathBuf> {
    Some(folder()?.join("drafts.json"))
}

pub fn write_drafts(drafts: &BTreeMap<String, String>) -> std::io::Result<()> {
    let path = drafts_path();
    if drafts.is_empty() && !path.as_ref().is_some_and(|path| path.exists()) {
        return Ok(());
    }
    put(path, &serde_json::to_vec_pretty(drafts).map_err(std::io::Error::other)?)
}

/// `forms.json` in the deployment's folder: what is typed in a window and not saved, by form
/// (`forms.rs`).
fn forms_path() -> Option<PathBuf> {
    Some(folder()?.join("forms.json"))
}

pub fn read_forms() -> BTreeMap<String, String> {
    let bytes = forms_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_forms(forms: &BTreeMap<String, String>) -> std::io::Result<()> {
    let path = forms_path();
    if forms.is_empty() && !path.as_ref().is_some_and(|path| path.exists()) {
        return Ok(());
    }
    put(path, &serde_json::to_vec_pretty(forms).map_err(std::io::Error::other)?)
}

/// `reviews.json` in the deployment's folder: the comments that wait to be sent, by change.
fn reviews_path() -> Option<PathBuf> {
    Some(folder()?.join("reviews.json"))
}

pub fn read_reviews() -> BTreeMap<String, crate::review::Waiting> {
    let bytes = reviews_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_reviews(reviews: &BTreeMap<String, crate::review::Waiting>) -> std::io::Result<()> {
    put(reviews_path(), &serde_json::to_vec_pretty(reviews).map_err(std::io::Error::other)?)
}

/// `hidden-comments.json` in the deployment's folder: the documents and changes whose comments the
/// person hid.
fn hidden_comments_path() -> Option<PathBuf> {
    Some(folder()?.join("hidden-comments.json"))
}

fn read_hidden_comments() -> BTreeSet<String> {
    let bytes = hidden_comments_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn are_comments_hidden(place: &str) -> bool {
    read_hidden_comments().contains(place)
}

pub fn hide_comments(place: String, hidden: bool) {
    let mut all = read_hidden_comments();
    let is_new = if hidden { all.insert(place) } else { all.remove(&place) };
    if !is_new {
        return;
    }
    let bytes = serde_json::to_vec_pretty(&all).map_err(std::io::Error::other);
    if let Err(e) = bytes.and_then(|bytes| put(hidden_comments_path(), &bytes)) {
        eprintln!("Farstep: could not keep which comments are hidden: {e}");
    }
}

/// `browser-comments.json` in the deployment's folder: the comments on pages that wait, by thread.
fn browser_comments_path() -> Option<PathBuf> {
    Some(folder()?.join("browser-comments.json"))
}

type BrowserComments = BTreeMap<String, Vec<crate::generated::contract::BrowserComment>>;

pub fn read_browser_comments() -> BrowserComments {
    let bytes = browser_comments_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_browser_comments(comments: &BrowserComments) -> std::io::Result<()> {
    put(browser_comments_path(), &serde_json::to_vec_pretty(comments).map_err(std::io::Error::other)?)
}

/// `folders.json` in the deployment's folder: the folders of this Mac that its chats may use.
fn folders_path() -> Option<PathBuf> {
    Some(folder()?.join("folders.json"))
}

pub fn read_folders() -> Vec<crate::folders::Grant> {
    let bytes = folders_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_folders(grants: &[crate::folders::Grant]) -> std::io::Result<()> {
    let path = folders_path();
    if grants.is_empty() && !path.as_ref().is_some_and(|path| path.exists()) {
        return Ok(());
    }
    put(path, &serde_json::to_vec_pretty(grants).map_err(std::io::Error::other)?)
}

/// `documents.json` in the deployment's folder: the edits of documents that are not saved yet.
fn documents_path() -> Option<PathBuf> {
    Some(folder()?.join("documents.json"))
}

pub fn read_documents() -> BTreeMap<String, crate::document::Draft> {
    let bytes = documents_path().and_then(|path| std::fs::read(path).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_documents(documents: &BTreeMap<String, crate::document::Draft>) -> std::io::Result<()> {
    put(documents_path(), &serde_json::to_vec_pretty(documents).map_err(std::io::Error::other)?)
}

/// `cache.json` in the deployment's folder (`cache.rs`).
fn cache_path() -> Option<PathBuf> {
    Some(folder()?.join("cache.json"))
}

pub fn read_cache() -> Option<Vec<u8>> {
    std::fs::read(cache_path()?).ok()
}

pub fn write_cache(bytes: &[u8]) -> std::io::Result<()> {
    put(cache_path(), bytes)
}

/// The folder `transcripts` in the deployment's folder (`transcripts.rs`).
pub fn transcripts_dir() -> Option<PathBuf> {
    Some(folder()?.join("transcripts"))
}

fn remove_cache() {
    if let Some(dir) = transcripts_dir() {
        let _gone = std::fs::remove_dir_all(dir);
    }
    if let Some(path) = cache_path() {
        let _gone = std::fs::remove_file(path);
    }
}

/// Deletes all that is kept of this thread's deployment, the drafts too.
pub fn remove_kept() {
    remove_cache();
    for path in [drafts_path(), forms_path(), reviews_path(), documents_path()].into_iter().flatten() {
        let _gone = std::fs::remove_file(path);
    }
    if here().id.is_some()
        && let Some(dir) = folder()
    {
        let _gone = std::fs::remove_dir_all(dir);
    }
}

/// Whether this Mac has no deployment saved and none given: a new install, or one that was reset.
pub fn nothing_saved() -> bool {
    let saved = read();
    let given = env("API_URL").is_some() || env("TOKEN").is_some();
    !given && saved.here.api_url.is_none() && saved.here.token.is_none() && saved.others.is_empty()
}

/// The Api's base URL.
pub fn api_url() -> String {
    env("API_URL").or_else(|| here().api_url).unwrap_or_else(|| DEFAULT_API.into())
}

/// Cloudflare Access service token headers for every Api request; empty when none is set.
pub fn access_headers() -> Vec<(&'static str, String)> {
    let saved = here();
    let id = env("ACCESS_CLIENT_ID").or(saved.access_client_id).unwrap_or_default();
    let secret = env("ACCESS_CLIENT_SECRET").or(saved.access_client_secret).unwrap_or_default();
    if !id.is_empty() && !secret.is_empty() {
        return vec![("cf-access-client-id", id), ("cf-access-client-secret", secret)];
    }
    match saved.access_token {
        Some(token) if access_expiry(&token).is_some_and(|exp| exp > now_s()) => vec![("cf-access-token", token)],
        _ => Vec::new(),
    }
}

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// When an Access sign-in (JWT) runs out, in Unix seconds; `None` when it can't be read.
pub fn access_expiry(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let json: serde_json::Value = serde_json::from_slice(&base64url(payload)?).ok()?;
    json.get("exp")?.as_i64()
}

/// The saved Access sign-in: whether it still lasts, and when it runs out (Unix seconds).
pub fn access_signed_in() -> Option<(bool, i64)> {
    let exp = access_expiry(here().access_token.as_deref()?)?;
    Some((exp > now_s(), exp))
}

/// Decodes unpadded base64url (a JWT part).
fn base64url(text: &str) -> Option<Vec<u8>> {
    let mut bits = 0u32;
    let mut count = 0;
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        bits = (bits << 6) | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    Some(out)
}

/// The web app's address: `FARSTEP_WEB_URL`, the saved one, or the dev web app beside the
/// dev Api. The Api does not know it, so other servers need it saved once.
pub fn web_url() -> Option<String> {
    env("WEB_URL")
        .or_else(|| here().web_url)
        .or_else(|| (api_url() == DEFAULT_API).then(|| "http://localhost:5173".into()))
}

/// The owner token. The local dev Api takes `devtoken`, so that is the fallback there.
pub fn token() -> Option<String> {
    env("TOKEN").or_else(|| here().token).or_else(|| (api_url() == DEFAULT_API).then(|| "devtoken".into()))
}
