//! Auto-update. A build from CI knows its number (`FARSTEP_BUILD`). On launch it reads
//! `{api}/mac/latest.json`, else the public feed's; when that names a newer build, it downloads the zip, checks its
//! SHA-256, unpacks it beside the running app, and the sidebar offers Restart to update.
//! Restart swaps the bundles and opens the new one. The app downloads the zip itself, so
//! macOS adds no quarantine flag and shows no prompt; the build is notarized either way.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

use rune::Waker;
use serde::Deserialize;

use crate::config;

/// This build's number from CI; `None` for a local build, which never updates.
pub const BUILD: Option<&str> = option_env!("FARSTEP_BUILD");

/// The public feed of Farstep's own releases (the MacReleases bucket's r2.dev address). A
/// self-hosted server has no releases of its own, so the app falls back to this.
pub const PUBLIC_FEED: &str = "https://pub-e168cc3b072647f4b76d030549553fb8.r2.dev";

/// The largest zip the app downloads.
const MAX_ZIP_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Deserialize)]
struct Latest {
    build: u64,
    file: String,
    sha256: String,
}

/// A newer build unpacked and ready: the new bundle, and the build number.
#[derive(Clone, Debug)]
pub struct Ready {
    pub app: PathBuf,
    pub build: u64,
}

/// Shared with the check's thread; the sidebar reads it each frame.
pub type Slot = Arc<Mutex<Option<Ready>>>;

/// The running `.app` bundle, when the binary is inside one.
fn running_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bundle = exe.parent()?.parent()?.parent()?.to_path_buf();
    bundle.extension().is_some_and(|ext| ext == "app").then_some(bundle)
}

/// Where releases come from: the server the app talks to, or the public feed.
#[derive(Clone, Copy)]
enum Source {
    Server,
    Public,
}

fn get(source: Source, path: &str) -> Option<ureq::http::Response<ureq::Body>> {
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
    let response = match source {
        Source::Server => {
            let mut request = agent.get(format!("{}/mac/{path}", config::api_url()));
            for (name, value) in config::access_headers() {
                request = request.header(name, value);
            }
            let token = config::token().unwrap_or_default();
            request.header("authorization", format!("Bearer {token}")).call().ok()?
        }
        Source::Public => agent.get(format!("{PUBLIC_FEED}/{path}")).call().ok()?,
    };
    response.status().is_success().then_some(response)
}

/// The newest release the server lists, else the public feed's.
fn latest() -> Option<(Source, Latest)> {
    [Source::Server, Source::Public].into_iter().find_map(|source| {
        let text = get(source, "latest.json")?.body_mut().read_to_string().ok()?;
        serde_json::from_str(&text).ok().map(|latest| (source, latest))
    })
}

/// Runs a command; true when it exits with success.
fn run(program: &str, args: &[&str]) -> bool {
    Command::new(program).args(args).status().is_ok_and(|status| status.success())
}

/// The hex SHA-256 of a file, by the system's `shasum`.
fn sha256(path: &Path) -> Option<String> {
    let out = Command::new("shasum").args(["-a", "256"]).arg(path).output().ok()?;
    let text = String::from_utf8(out.stdout).ok()?;
    text.split_whitespace().next().map(str::to_owned)
}

/// Downloads and unpacks a newer build, or returns `None`.
fn fetch(current: u64, bundle: &Path) -> Option<Ready> {
    let (source, latest) = latest()?;
    if latest.build <= current
        || !latest.file.contains("-mac-")
        || !latest.file.ends_with(".zip")
        || latest.file.contains('/')
    {
        return None;
    }
    let bytes = get(source, &latest.file)?.body_mut().with_config().limit(MAX_ZIP_BYTES).read_to_vec().ok()?;
    let dir = bundle.parent()?.join(format!(".farstep-update-{}", latest.build));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).ok()?;
    let zip = dir.join(&latest.file);
    std::fs::write(&zip, bytes).ok()?;
    if sha256(&zip)? != latest.sha256 {
        let _ = std::fs::remove_dir_all(&dir);
        return None;
    }
    let (zip_arg, dir_arg) = (zip.to_str()?, dir.to_str()?);
    if !run("ditto", &["-x", "-k", zip_arg, dir_arg]) {
        let _ = std::fs::remove_dir_all(&dir);
        return None;
    }
    // The zip holds one bundle, whatever its name.
    let app = std::fs::read_dir(&dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|ext| ext == "app"))?;
    let fine = run("codesign", &["--verify", "--deep", "--strict", app.to_str()?]);
    if !fine {
        let _ = std::fs::remove_dir_all(&dir);
        return None;
    }
    Some(Ready { app, build: latest.build })
}

/// Starts the launch check in the background; wakes the UI when an update is ready.
pub fn check(slot: Slot, waker: Waker) {
    let (Some(current), Some(bundle)) = (BUILD.and_then(|build| build.parse::<u64>().ok()), running_bundle()) else {
        return;
    };
    std::thread::spawn(move || {
        if let Some(ready) = fetch(current, &bundle)
            && let Ok(mut held) = slot.lock()
        {
            *held = Some(ready);
            drop(held);
            waker();
        }
    });
}

/// Swaps the running bundle for the new one, opens it, and quits.
pub fn restart(ready: &Ready) {
    let Some(bundle) = running_bundle() else { return };
    let Some(parent) = bundle.parent() else { return };
    let old = parent.join(format!(".farstep-old-{}", std::process::id()));
    if std::fs::rename(&bundle, &old).is_err() {
        return;
    }
    if std::fs::rename(&ready.app, &bundle).is_err() {
        let _ = std::fs::rename(&old, &bundle);
        return;
    }
    let _ = std::fs::remove_dir_all(&old);
    if let Some(dir) = ready.app.parent() {
        let _ = std::fs::remove_dir_all(dir);
    }
    if Command::new("open").arg("-n").arg(&bundle).spawn().is_ok() {
        std::process::exit(0);
    }
}
