//! Where the app reaches the Api, kept between runs (the web app's localStorage):
//! `~/Library/Application Support/farstep/config.json` on macOS, `$XDG_CONFIG_HOME/farstep`
//! (or `~/.config/farstep`) elsewhere. A build for a renamed deployment (`FARSTEP_LEGACY_NAME`
//! at build time) also reads the file in the old name's folder until it saves a new one.
//! `FARSTEP_API_URL`, `FARSTEP_TOKEN` and `FARSTEP_ACCESS_CLIENT_ID` /
//! `FARSTEP_ACCESS_CLIENT_SECRET` win over it.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

pub const DEFAULT_API: &str = "http://localhost:8787";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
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
    /// The person turned off "Suggest the next message" on this Mac.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_suggestions: Option<bool>,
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

/// The saved file (the legacy folder's when there is no new one yet), or nothing saved.
pub fn read() -> Config {
    let load = |path: PathBuf| std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let legacy = LEGACY.filter(|name| !name.is_empty() && *name != "farstep");
    path().and_then(load).or_else(|| legacy.and_then(path_in).and_then(load)).unwrap_or_default()
}

pub fn write(config: &Config) -> std::io::Result<()> {
    let path = path().ok_or_else(|| std::io::Error::other("no home folder"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(config).map_err(std::io::Error::other)?)
}

/// `drafts.json` beside the config: the text of each message that is not sent, by chat.
pub fn read_drafts() -> BTreeMap<String, String> {
    let bytes = path().and_then(|path| std::fs::read(path.with_file_name("drafts.json")).ok());
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn write_drafts(drafts: &BTreeMap<String, String>) -> std::io::Result<()> {
    let path = path().ok_or_else(|| std::io::Error::other("no home folder"))?.with_file_name("drafts.json");
    if drafts.is_empty() && !path.exists() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec_pretty(drafts).map_err(std::io::Error::other)?)
}

/// `cache.json` beside the config (`cache.rs`).
fn cache_path() -> Option<PathBuf> {
    Some(path()?.with_file_name("cache.json"))
}

pub fn read_cache() -> Option<Vec<u8>> {
    std::fs::read(cache_path()?).ok()
}

/// Puts the new file in place at once, so that a quit in the middle leaves the old one whole.
pub fn write_cache(bytes: &[u8]) -> std::io::Result<()> {
    let path = cache_path().ok_or_else(|| std::io::Error::other("no home folder"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let new = path.with_extension("json.new");
    std::fs::write(&new, bytes)?;
    std::fs::rename(new, path)
}

/// The folder `transcripts` beside the config (`transcripts.rs`).
pub fn transcripts_dir() -> Option<PathBuf> {
    Some(path()?.with_file_name("transcripts"))
}

pub fn remove_cache() {
    if let Some(dir) = transcripts_dir() {
        let _gone = std::fs::remove_dir_all(dir);
    }
    if let Some(path) = cache_path() {
        let _gone = std::fs::remove_file(path);
    }
}

/// The Api's base URL.
pub fn api_url() -> String {
    env("API_URL").or_else(|| read().api_url).unwrap_or_else(|| DEFAULT_API.into())
}

/// Cloudflare Access service token headers for every Api request; empty when none is set.
pub fn access_headers() -> Vec<(&'static str, String)> {
    let saved = read();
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
    let exp = access_expiry(read().access_token.as_deref()?)?;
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
        .or_else(|| read().web_url)
        .or_else(|| (api_url() == DEFAULT_API).then(|| "http://localhost:5173".into()))
}

/// The owner token. The local dev Api takes `devtoken`, so that is the fallback there.
pub fn token() -> Option<String> {
    env("TOKEN").or_else(|| read().token).or_else(|| (api_url() == DEFAULT_API).then(|| "devtoken".into()))
}
