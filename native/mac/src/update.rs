//! Auto-update. A build from CI knows its number (`FARSTEP_BUILD`). On launch, and every half hour
//! while it is open, it reads `{api}/mac/latest.json`, else the public feed's; when that names a
//! newer build, it downloads the zip, checks its SHA-256, unpacks it beside the running app, and
//! checks that the same Apple team signed it. The build then goes in by itself: when the app
//! quits, or when nobody has used the Mac for a while (the app opens again behind the other
//! windows, on the same chat). Restart in the sidebar does it at once.
//! The app downloads the zip itself, so macOS adds no quarantine flag and shows no prompt.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rune::{Tx, Waker, WindowPlacement};
use serde::{Deserialize, Serialize};

use crate::app::{Route, State, Voice};
use crate::config;

/// This build's number from CI; `None` for a local build, which never updates.
pub const BUILD: Option<&str> = option_env!("FARSTEP_BUILD");

/// The public feed of Farstep's own releases (the MacReleases bucket's r2.dev address). A
/// self-hosted server has no releases of its own, so the app falls back to this.
pub const PUBLIC_FEED: &str = "https://pub-e168cc3b072647f4b76d030549553fb8.r2.dev";

/// The largest zip the app downloads.
const MAX_ZIP_BYTES: u64 = 200 * 1024 * 1024;

/// How often an open app looks for a newer build.
const CHECK_EVERY: Duration = Duration::from_secs(30 * 60);

/// How long it waits after a build that it downloaded but could not install.
const FAILED_EVERY: Duration = Duration::from_secs(4 * 60 * 60);

/// How often it looks whether the Mac is idle, once a build is ready.
const IDLE_EVERY: Duration = Duration::from_secs(60);

/// With no key press or pointer move for this long, nobody is using the Mac.
const IDLE_AFTER: Duration = Duration::from_secs(15 * 60);

/// An idle reading older than this no longer counts: the person may be back.
const IDLE_FRESH: Duration = Duration::from_secs(5);

/// What an update restart hands to the build it opens: the chat and the window's place.
const REOPEN: &str = "FARSTEP_REOPEN";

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

/// Where the check is.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Step {
    #[default]
    Checking,
    /// The build it downloads.
    Downloading(u64),
    /// No newer build is out.
    Newest,
    /// Why there is no update, for the person.
    Failed(String),
}

#[derive(Default)]
pub struct Updates {
    pub ready: Option<Ready>,
    /// What the last look came to, or how far this one is.
    pub step: Step,
    /// The build the person put off with Later: the prompt does not come back for it.
    later: Option<u64>,
    /// Asks the check's thread to look now.
    ask: Option<Sender<()>>,
    /// When the Mac was last seen idle, with a build ready.
    idle: Option<Instant>,
}

/// Shared with the check's thread; the sidebar reads it each frame.
pub type Slot = Arc<Mutex<Updates>>;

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

/// Reads a file of the feed. The error says why not, in a few words.
fn get(source: Source, path: &str) -> Result<ureq::http::Response<ureq::Body>, String> {
    // Without a limit, one dead connection would end the checks until the next launch.
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_global(Some(Duration::from_secs(10 * 60)))
        .build()
        .into();
    let response = match source {
        Source::Server => {
            let mut request = agent.get(format!("{}/mac/{path}", config::api_url()));
            for (name, value) in config::access_headers() {
                request = request.header(name, value);
            }
            let token = config::token().unwrap_or_default();
            request.header("authorization", format!("Bearer {token}")).call()
        }
        Source::Public => agent.get(format!("{PUBLIC_FEED}/{path}")).call(),
    }
    .map_err(|error| error.to_string())?;
    if response.status().is_success() { Ok(response) } else { Err(format!("status {}", response.status().as_u16())) }
}

/// The newest release the server lists, else the public feed's. The error is the public feed's:
/// a self-hosted server has no releases, which is no fault.
fn latest() -> Result<(Source, Latest), String> {
    let read = |source| {
        let text = get(source, "latest.json")?.body_mut().read_to_string().map_err(|error| error.to_string())?;
        serde_json::from_str(&text).map(|latest| (source, latest)).map_err(|_| "an answer it can't read".to_owned())
    };
    read(Source::Server).or_else(|_| read(Source::Public))
}

/// Runs a command; true when it exits with success.
fn run(program: &str, args: &[&str]) -> bool {
    let quiet = Command::new(program).args(args).stdout(Stdio::null()).stderr(Stdio::null()).status();
    quiet.is_ok_and(|status| status.success())
}

/// What a command prints, on both outputs; `None` when it fails.
fn read(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().ok().filter(|out| out.status.success())?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr))
}

/// The hex SHA-256 of a file, by the system's `shasum`.
fn sha256(path: &Path) -> Option<String> {
    read("shasum", &["-a", "256", path.to_str()?])?.split_whitespace().next().map(str::to_owned)
}

/// A hidden name beside `bundle` for its updates: `.Farstep-update-…` for `Farstep.app`.
/// Beside it, so that the swap is a rename on one disk.
fn beside(bundle: &Path, what: &str) -> Option<PathBuf> {
    Some(bundle.with_file_name(format!(".{}-{what}", bundle.file_stem()?.to_str()?)))
}

/// Deletes what an earlier run left: an update it did not install, or the app it replaced.
fn sweep(bundle: &Path) {
    let names = ["update-", "old-"].map(|what| beside(bundle, what).and_then(|path| path.file_name().map(Into::into)));
    let names: Vec<PathBuf> = names.into_iter().flatten().collect();
    let entries = bundle.parent().and_then(|parent| std::fs::read_dir(parent).ok());
    for entry in entries.into_iter().flatten().filter_map(Result::ok) {
        let name = entry.file_name();
        if names.iter().any(|start| name.to_string_lossy().starts_with(&*start.to_string_lossy())) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Unpacks the zip in `dir`. The zip holds one bundle, whatever its name.
fn unpack(zip: &Path, dir: &Path) -> Option<PathBuf> {
    if !run("ditto", &["-x", "-k", zip.to_str()?, dir.to_str()?]) {
        return None;
    }
    let mut entries = std::fs::read_dir(dir).ok()?.filter_map(Result::ok).map(|entry| entry.path());
    entries.find(|path| path.extension().is_some_and(|ext| ext == "app"))
}

/// The Apple team that signed a bundle; `None` for an ad hoc signature.
fn team(bundle: &Path) -> Option<String> {
    let text = read("codesign", &["-dv", bundle.to_str()?])?;
    let team = text.lines().find_map(|line| line.strip_prefix("TeamIdentifier="))?;
    (!team.is_empty() && team.chars().all(|c| c.is_ascii_alphanumeric())).then(|| team.to_owned())
}

/// Whether `app` is build `build`, whole, and signed by the team that signed `bundle`. The feed
/// alone is not proof: an app that installs by itself must not run what someone else put there.
/// The number must be right too, or the app would install the same build again and again.
fn genuine(bundle: &Path, app: &Path, build: u64) -> Option<bool> {
    let rule = format!("=anchor apple generic and certificate leaf[subject.OU] = \"{}\"", team(bundle)?);
    let plist = app.join("Contents/Info.plist");
    let number = read("plutil", &["-extract", "CFBundleVersion", "raw", "-o", "-", plist.to_str()?])?;
    let signed = run("codesign", &["--verify", "--deep", "--strict", "-R", &rule, app.to_str()?]);
    Some(signed && number.trim().parse() == Ok(build))
}

/// Downloads and unpacks a build above `newest`; `Ok(None)` when none is out. `on_download` hears
/// the build's number before the download starts.
fn fetch(newest: u64, bundle: &Path, on_download: impl FnOnce(u64)) -> Result<Option<Ready>, String> {
    let (source, latest) = latest().map_err(|why| format!("Could not reach the update server ({why})."))?;
    let build = latest.build;
    let named = latest.file.contains("-mac-") && latest.file.ends_with(".zip") && !latest.file.contains('/');
    if build <= newest || !named {
        return Ok(None);
    }
    let dir = beside(bundle, &format!("update-{build}")).ok_or("The app has no name to update under.")?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|error| {
        let place = bundle.parent().unwrap_or(bundle).display();
        format!("Build {build} is out, but Farstep can't write to {place} ({error}). Move Farstep to Applications.")
    })?;
    on_download(build);
    let unpacked = || {
        let zip = dir.join(&latest.file);
        let bytes = get(source, &latest.file)
            .and_then(|mut response| {
                let body = response.body_mut().with_config().limit(MAX_ZIP_BYTES).read_to_vec();
                body.map_err(|error| error.to_string())
            })
            .map_err(|why| format!("Could not download build {build} ({why})."))?;
        std::fs::write(&zip, bytes).map_err(|error| format!("Could not save build {build} ({error})."))?;
        if sha256(&zip).is_none_or(|sum| sum != latest.sha256) {
            return Err(format!("The download of build {build} is damaged."));
        }
        let app = unpack(&zip, &dir).ok_or_else(|| format!("Could not unpack build {build}."))?;
        let _ = std::fs::remove_file(&zip);
        match genuine(bundle, &app, build) {
            Some(true) => Ok(Some(Ready { app, build })),
            Some(false) => Err(format!("Build {build} is not signed by the maker of this app.")),
            None => Err(format!("Could not check the signature of build {build}.")),
        }
    };
    unpacked().inspect_err(|_| {
        let _ = std::fs::remove_dir_all(&dir);
    })
}

/// How long nobody has touched the keyboard or the pointer.
fn idle_for() -> Option<Duration> {
    idle_in(&read("ioreg", &["-r", "-d", "1", "-k", "HIDIdleTime", "-c", "IOHIDSystem"])?)
}

/// The `"HIDIdleTime" = <nanoseconds>` line of `ioreg`.
fn idle_in(text: &str) -> Option<Duration> {
    let value = text.lines().find_map(|line| line.trim().strip_prefix("\"HIDIdleTime\" ="))?;
    value.trim().parse().ok().map(Duration::from_nanos)
}

/// Looks for newer builds in the background for as long as the app is open; wakes the UI at each
/// step, and again when a build is ready and the Mac is idle.
pub fn watch(slot: Slot, waker: Waker) {
    let (Some(current), Some(bundle)) = (BUILD.and_then(|build| build.parse::<u64>().ok()), running_bundle()) else {
        if let Ok(mut updates) = slot.lock() {
            updates.step = Step::Failed("It does not run from an app, so it can't update.".into());
        }
        return;
    };
    let (ask, asked) = channel();
    if let Ok(mut updates) = slot.lock() {
        updates.ask = Some(ask);
    }
    std::thread::spawn(move || {
        sweep(&bundle);
        let step = |step| {
            if let Ok(mut updates) = slot.lock() {
                updates.step = step;
            }
            waker();
        };
        let mut newest = current;
        loop {
            let mut tried = false;
            step(Step::Checking);
            let found = fetch(newest, &bundle, |build| {
                tried = true;
                step(Step::Downloading(build));
            });
            let mut wait = CHECK_EVERY;
            match found {
                Ok(Some(ready)) => {
                    newest = ready.build;
                    if let Ok(mut updates) = slot.lock()
                        // An older one that still waits is of no more use.
                        && let Some(dir) = updates.ready.replace(ready).as_ref().and_then(|old| old.app.parent())
                    {
                        let _ = std::fs::remove_dir_all(dir);
                    }
                    step(Step::Newest);
                }
                Ok(None) => step(Step::Newest),
                Err(why) => {
                    if tried {
                        wait = FAILED_EVERY;
                    }
                    step(Step::Failed(why));
                }
            }
            rest(&slot, &waker, &asked, wait);
        }
    });
}

/// Waits for the next look: `wait`, or until the person asks. Meanwhile it says when the Mac is
/// idle, if a build is ready.
fn rest(slot: &Slot, waker: &Waker, asked: &Receiver<()>, wait: Duration) {
    let next = Instant::now() + wait;
    while Instant::now() < next {
        match asked.recv_timeout(IDLE_EVERY) {
            Err(RecvTimeoutError::Timeout) => {}
            _ => return,
        }
        let waits = slot.lock().is_ok_and(|updates| updates.ready.is_some());
        if waits
            && idle_for().is_some_and(|idle| idle >= IDLE_AFTER)
            && let Ok(mut updates) = slot.lock()
        {
            updates.idle = Some(Instant::now());
            drop(updates);
            waker();
        }
    }
}

/// Check for updates: looks now. This device says what comes of it.
pub fn check_now(s: &mut State) {
    if let Ok(mut updates) = s.update.lock()
        && !matches!(updates.step, Step::Checking | Step::Downloading(_))
        && updates.ask.as_ref().is_some_and(|ask| ask.send(()).is_ok())
    {
        updates.step = Step::Checking;
    }
}

/// Puts `app` where `bundle` is. On any failure `bundle` stays as it was.
fn swap(bundle: &Path, app: &Path) -> bool {
    let Some(old) = beside(bundle, &format!("old-{}", std::process::id())) else { return false };
    if std::fs::rename(bundle, &old).is_err() {
        return false;
    }
    if std::fs::rename(app, bundle).is_err() {
        let _ = std::fs::rename(&old, bundle);
        return false;
    }
    let _ = std::fs::remove_dir_all(&old);
    if let Some(dir) = app.parent() {
        let _ = std::fs::remove_dir_all(dir);
    }
    true
}

/// Puts the build that is ready in place of the running one, which goes on until it quits.
pub fn install(s: &State) -> bool {
    let (Some(bundle), Ok(mut updates)) = (running_bundle(), s.update.lock()) else { return false };
    let Some(ready) = updates.ready.take() else { return false };
    let done = swap(&bundle, &ready.app);
    if !done {
        updates.step = Step::Failed(format!("Could not put build {} in place of this one.", ready.build));
    }
    done
}

/// `farstep-mac --try-update <zip> <build>`: unpacks, checks and swaps the bundle it runs from,
/// as an update does. The macOS job runs it on each build before the build is published.
pub fn try_update(zip: &str, build: &str) -> bool {
    let tried = || {
        let (bundle, build) = (running_bundle()?, build.parse().ok()?);
        let dir = beside(&bundle, "update-try")?;
        std::fs::create_dir_all(&dir).ok()?;
        let app = unpack(Path::new(zip), &dir)?;
        println!("Unpacked {}; idle for {:?}", app.display(), idle_for()?);
        Some(genuine(&bundle, &app, build)? && swap(&bundle, &app))
    };
    tried().unwrap_or(false)
}

/// Where the window is, kept for an update restart.
static PLACE: Mutex<Option<WindowPlacement>> = Mutex::new(None);

/// `App::on_placement`.
pub fn moved(_: &mut State, place: WindowPlacement, _: &mut Tx) -> bool {
    if let Ok(mut held) = PLACE.lock() {
        *held = Some(place);
    }
    false
}

/// The value of `REOPEN`.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Reopen {
    project: Option<String>,
    thread: Option<String>,
    position: (i32, i32),
    size: (u32, u32),
    scale: f64,
    maximized: bool,
    full_screen: bool,
}

impl Reopen {
    fn of(route: &Route, place: Option<WindowPlacement>) -> Self {
        let place = place.unwrap_or_default();
        let (project, thread) = match route {
            Route::Project(project) => (Some(project.clone()), None),
            Route::Thread(project, thread) => (Some(project.clone()), Some(thread.clone())),
            _ => (None, None),
        };
        Self {
            project,
            thread,
            position: place.position,
            size: place.content_size,
            scale: place.scale,
            maximized: place.maximized,
            full_screen: place.full_screen,
        }
    }

    fn route(self) -> Route {
        match (self.project, self.thread) {
            (Some(project), Some(thread)) => Route::Thread(project, thread),
            (Some(project), None) => Route::Project(project),
            _ => Route::Home,
        }
    }

    fn place(&self) -> Option<WindowPlacement> {
        (self.scale > 0.0 && self.size.0 > 0 && self.size.1 > 0).then(|| WindowPlacement {
            position: self.position,
            content_size: self.size,
            scale: self.scale,
            maximized: self.maximized,
            full_screen: self.full_screen,
            ..WindowPlacement::default()
        })
    }
}

/// What the build before this one left, when an update restart opened this one.
fn reopened() -> Option<Reopen> {
    serde_json::from_str(&std::env::var(REOPEN).ok()?).ok()
}

/// The chat to open first.
pub fn first_route() -> Route {
    reopened().map_or(Route::Home, Reopen::route)
}

/// Where to open the window.
pub fn first_place() -> Option<WindowPlacement> {
    reopened()?.place()
}

/// Opens a bundle once the process `$1` has ended.
const OPEN_AFTER: &str = r#"
pid="$1"; shift; i=0
while kill -0 "$pid" 2>/dev/null; do
  [ "$i" -ge 1500 ] && exit 1
  sleep 0.02; i=$((i + 1))
done
sleep 0.3
exec /usr/bin/open "$@"
"#;

/// Installs the build that is ready, quits, and opens it on the same chat. `behind`: without
/// taking the focus from the app in front.
fn restart(s: &mut State, tx: &mut Tx, behind: bool) {
    let Some(bundle) = running_bundle() else { return };
    if !install(s) {
        return;
    }
    let route = if s.right { s.beside.as_ref().map_or(&s.route, |page| &page.route) } else { &s.route };
    let reopen = Reopen::of(route, PLACE.lock().ok().and_then(|held| *held));
    let mut open = Command::new("/bin/sh");
    open.args(["-c", OPEN_AFTER, "farstep-update", &std::process::id().to_string(), "-n"]);
    if behind {
        open.args(["-g", "--env", "RUNE_OPEN_INACTIVE=1"]);
    }
    if let Ok(reopen) = serde_json::to_string(&reopen) {
        open.args(["--env", &format!("{REOPEN}={reopen}")]);
    }
    let open = open.arg(&bundle).current_dir("/").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if std::os::unix::process::CommandExt::process_group(open, 0).spawn().is_ok() {
        // `on_quit` saves the drafts.
        tx.quit();
    }
}

/// The build to prompt for: one that is ready and that the person has not put off.
pub fn prompt(s: &State) -> Option<u64> {
    let updates = s.update.lock().ok()?;
    updates.ready.as_ref().map(|ready| ready.build).filter(|build| updates.later != Some(*build))
}

/// A build that is ready, for the headless scene.
pub fn pretend(s: &mut State) {
    if let Ok(mut updates) = s.update.lock() {
        updates.ready = Some(Ready { app: PathBuf::new(), build: 202612220150 });
    }
}

/// Later in the prompt: the sidebar keeps the offer.
pub fn put_off(s: &mut State) {
    if let Ok(mut updates) = s.update.lock() {
        updates.later = updates.ready.as_ref().map(|ready| ready.build);
    }
}

/// Restart in the prompt, the sidebar and This device.
pub fn restart_now(s: &mut State, tx: &mut Tx) {
    restart(s, tx, false);
}

/// Whether a restart would lose nothing: a chat on show, with nothing open over it and nothing
/// under way that a new process could not pick up. Typed text is kept (`drafts.rs`).
fn at_rest(s: &State) -> bool {
    matches!(s.route, Route::Home | Route::Project(_) | Route::Thread(..))
        && s.beside.is_none()
        && s.layer.is_none()
        && s.share.is_none()
        && s.chat_name.is_none()
        && s.renaming.is_none()
        && s.editing.is_none()
        && s.denying.is_none()
        && matches!(s.voice, Voice::Idle)
        && s.connect.is_empty()
        && s.browser_sign_in.is_none()
        && s.staged.is_empty()
        && !s.drafts.hold_files()
}

/// Each poll: installs the build that is ready when nobody is using the Mac.
pub fn when_idle(s: &mut State, tx: &mut Tx) {
    let idle = s.update.lock().ok().and_then(|mut updates| updates.idle.take());
    if idle.is_some_and(|at| at.elapsed() < IDLE_FRESH) && at_rest(s) {
        restart(s, tx, true);
    }
}

/// What This device says about updates, and the button beside it.
pub fn status(s: &State) -> (String, Option<Offer>) {
    let Some(build) = BUILD else { return ("This is a local build. It does not update by itself.".into(), None) };
    let Ok(updates) = s.update.lock() else { return (format!("Build {build}."), None) };
    if let Some(ready) = &updates.ready {
        let text = format!(
            "Build {build}. Build {} is ready: it installs when you quit or leave the Mac, or now.",
            ready.build
        );
        return (text, Some(Offer::Restart));
    }
    match &updates.step {
        Step::Checking => (format!("Build {build}. Looking for a newer build…"), None),
        Step::Downloading(new) => (format!("Build {build}. Downloading build {new}…"), None),
        Step::Newest => (format!("Build {build} is the newest. New builds install by themselves."), Some(Offer::Check)),
        Step::Failed(why) => (format!("Build {build}. {why}"), Some(Offer::Check)),
    }
}

/// The button beside the update status.
pub enum Offer {
    Check,
    Restart,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swaps_the_bundle_and_leaves_nothing_behind() {
        let root = std::env::temp_dir().join(format!("farstep-swap-{}", std::process::id()));
        let bundle = root.join("Farstep.app");
        let staged = root.join(".Farstep-update-2");
        let write = |app: &Path, text: &str| {
            std::fs::create_dir_all(app).unwrap();
            std::fs::write(app.join("build"), text).unwrap();
        };
        write(&bundle, "1");
        // Another copy of the app has its own updates.
        write(&root.join(".Other-update-2"), "");
        assert!(!swap(&bundle, &staged.join("Farstep.app")), "there is nothing to put in place");
        assert_eq!(std::fs::read_to_string(bundle.join("build")).unwrap(), "1");
        write(&staged.join("old-name.app"), "2");
        assert!(swap(&bundle, &staged.join("old-name.app")));
        assert_eq!(std::fs::read_to_string(bundle.join("build")).unwrap(), "2");
        write(&staged, "");
        sweep(&bundle);
        let mut left: Vec<_> = std::fs::read_dir(&root).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        left.sort();
        assert_eq!(left, [".Other-update-2", "Farstep.app"]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_update_restart_keeps_the_chat_and_the_window() {
        let route = Route::Thread("p1".into(), "t1".into());
        let place =
            WindowPlacement { position: (-40, 9), content_size: (2560, 1640), scale: 2.0, ..Default::default() };
        let text = serde_json::to_string(&Reopen::of(&route, Some(place))).unwrap();
        let back: Reopen = serde_json::from_str(&text).unwrap();
        assert_eq!(back.place(), Some(place));
        assert!(back.route() == route);
        assert_eq!(Reopen::of(&Route::Usage, None).place(), None);
    }

    #[test]
    fn reads_how_long_the_mac_is_idle() {
        let text = "+-o IOHIDSystem  <class IOHIDSystem>\n    {\n      \"HIDIdleTime\" = 900000000000\n    }\n";
        assert_eq!(idle_in(text), Some(IDLE_AFTER));
        assert_eq!(idle_in("{}"), None);
    }
}
