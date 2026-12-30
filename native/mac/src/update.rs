//! Auto-update. A build from CI knows its number (`FARSTEP_BUILD`). On launch, and every half hour
//! while it is open, it reads `{api}/mac/latest.json`, else the public feed's; when that names a
//! newer build, it downloads the zip, checks its SHA-256, unpacks it beside the running app, and
//! checks that the same Apple team signed it. The build then goes in by itself: when the app
//! quits, or when nobody has used the Mac for a while (the app opens again behind the other
//! windows, on the same chat). Settings > General does it at once (`ui/version.rs`).
//! The app downloads the zip itself, so macOS adds no quarantine flag and shows no prompt.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, OnceLock};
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

/// A press on Restart first looks for a build that came out after the one that is ready. It goes on
/// with the one it has when that takes longer.
const LOOK_FOR: Duration = Duration::from_secs(5);
const DOWNLOAD_FOR: Duration = Duration::from_secs(60);

/// So long after an update restart, the sidebar does not ask for the next one (`CALM_MS` on the server).
const CALM: Duration = Duration::from_secs(3 * 60 * 60);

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

/// A build that can go in at once.
#[derive(Clone, Debug)]
pub struct Ready {
    /// Its bundle, alone in a folder of its own; `None` when it already is where it goes.
    app: Option<PathBuf>,
    pub build: u64,
}

impl Ready {
    /// Deletes the unpacked bundle, with its folder.
    fn discard(&self) {
        if let Some(dir) = self.app.as_ref().and_then(|app| app.parent()) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// Where builds go.
#[derive(Clone, Debug, PartialEq)]
struct Home {
    bundle: PathBuf,
    /// The app runs from a place it cannot change, such as its disk image: `bundle` is where it
    /// belongs, in Applications. It goes there only when the person says so.
    away: bool,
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
    home: Option<Home>,
    /// Asks the check's thread to look now.
    ask: Option<Sender<()>>,
    /// When the Mac was last seen idle, with a build ready.
    idle: Option<Instant>,
    /// When the person pressed Restart, until the app does it.
    pressed: Option<Instant>,
}

/// Shared with the check's thread; the sidebar reads it each frame.
pub type Slot = Arc<Mutex<Updates>>;

/// The running `.app` bundle, when the binary is inside one.
fn running_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bundle = exe.parent()?.parent()?.parent()?.to_path_buf();
    bundle.extension().is_some_and(|ext| ext == "app").then_some(bundle)
}

/// Whether new files can go beside `bundle`.
fn writable(bundle: &Path) -> bool {
    let probe = beside(bundle, &format!("probe-{}", std::process::id()));
    probe.is_some_and(|probe| std::fs::create_dir(&probe).is_ok() && std::fs::remove_dir(&probe).is_ok())
}

/// The place for the builds of the app that runs as `running`.
fn home_of(running: &Path) -> Home {
    let applications = Path::new("/Applications");
    if running.parent() == Some(applications) || writable(running) {
        return Home { bundle: running.to_path_buf(), away: false };
    }
    Home { bundle: applications.join("Farstep.app"), away: true }
}

/// The disk image a bundle runs from (`/Volumes/Farstep 2`), to eject once the app has left it.
fn image_of(running: &Path) -> Option<&Path> {
    let volume = running.parent().filter(|volume| volume.parent() == Some(Path::new("/Volumes")))?;
    volume.file_name()?.to_str()?.starts_with("Farstep").then_some(volume)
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
    let signed = run("codesign", &["--verify", "--deep", "--strict", "-R", &rule, app.to_str()?]);
    Some(signed && number(app)? == build)
}

/// The build number of a bundle.
fn number(app: &Path) -> Option<u64> {
    let plist = app.join("Contents/Info.plist");
    read("plutil", &["-extract", "CFBundleVersion", "raw", "-o", "-", plist.to_str()?])?.trim().parse().ok()
}

/// For an app that is away from home: what puts it there. That is a copy of `running`, or
/// nothing when the build in Applications is as new. The error is for the person.
fn bring_home(running: &Path, current: u64, home: &Path) -> Result<Ready, String> {
    if home.exists() {
        if team(home).is_none() || team(home) != team(running) {
            return Err("Applications has another app with the name Farstep. Move that one away first.".into());
        }
        if let Some(build) = number(home).filter(|build| *build >= current) {
            return Ok(Ready { app: None, build });
        }
    }
    let copy = || {
        let dir = beside(home, "update-copy")?;
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).ok()?;
        let app = dir.join("Farstep.app");
        // The person already let this app open. A copy with the download's quarantine flag
        // would run from a hidden read-only place, and could not update either.
        let copied = run("ditto", &["--noqtn", running.to_str()?, app.to_str()?]);
        let ready = Ready { app: Some(app.clone()), build: current };
        if copied && genuine(running, &app, current) == Some(true) {
            return Some(ready);
        }
        ready.discard();
        None
    };
    copy().ok_or_else(|| "Farstep could not copy itself to Applications. Drag it there from its disk image.".into())
}

/// Downloads and unpacks a build above `newest`; `Ok(None)` when none is out. `on_download` hears
/// the build's number before the download starts. It goes beside `home`; `running` says who signs.
fn fetch(newest: u64, running: &Path, home: &Path, on_download: impl FnOnce(u64)) -> Result<Option<Ready>, String> {
    let (source, latest) = latest().map_err(|why| format!("Could not reach the update server ({why})."))?;
    let build = latest.build;
    let named = latest.file.contains("-mac-") && latest.file.ends_with(".zip") && !latest.file.contains('/');
    if build <= newest || !named {
        return Ok(None);
    }
    let dir = beside(home, &format!("update-{build}")).ok_or("The app has no name to update under.")?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|_| {
        let place = home.parent().unwrap_or(home).display();
        format!("Build {build} is out, but your Mac account can't change the apps in {place}.")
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
        match genuine(running, &app, build) {
            Some(true) => Ok(Some(Ready { app: Some(app), build })),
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
    let (Some(current), Some(running)) = (BUILD.and_then(|build| build.parse::<u64>().ok()), running_bundle()) else {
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
        let home = home_of(&running);
        if let Ok(mut updates) = slot.lock() {
            updates.home = Some(home.clone());
        }
        let step = |step| {
            if let Ok(mut updates) = slot.lock() {
                updates.step = step;
            }
            waker();
        };
        let mut newest = current;
        if !home.away {
            sweep(&home.bundle);
        }
        loop {
            let mut tried = false;
            step(Step::Checking);
            // Again after a failure, or after an install that did not work.
            if home.away && slot.lock().is_ok_and(|updates| updates.ready.is_none()) {
                match bring_home(&running, current, &home.bundle) {
                    Ok(ready) => {
                        newest = ready.build;
                        if let Ok(mut updates) = slot.lock() {
                            updates.ready = Some(ready);
                        }
                    }
                    Err(why) => {
                        step(Step::Failed(why));
                        rest(&slot, &waker, &asked, CHECK_EVERY);
                        continue;
                    }
                }
            }
            // The feed of the deployment in use now, to the end of the download.
            let found = config::on(config::here(), || {
                fetch(newest, &running, &home.bundle, |build| {
                    tried = true;
                    step(Step::Downloading(build));
                })
            });
            let mut wait = CHECK_EVERY;
            match found {
                Ok(Some(ready)) => {
                    newest = ready.build;
                    if let Ok(mut updates) = slot.lock()
                        // An older one that still waits is of no more use.
                        && let Some(old) = updates.ready.replace(ready)
                    {
                        old.discard();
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

/// Check for updates: looks now. General in Settings says what comes of it.
pub fn check_now(s: &mut State) {
    if let Ok(mut updates) = s.update.lock()
        && !matches!(updates.step, Step::Checking | Step::Downloading(_))
        && updates.ask.as_ref().is_some_and(|ask| ask.send(()).is_ok())
    {
        updates.step = Step::Checking;
    }
}

/// Puts `app` where `bundle` is, or goes when there is none yet. On any failure `bundle` stays as it was.
fn swap(bundle: &Path, app: &Path) -> bool {
    let Some(old) = beside(bundle, &format!("old-{}", std::process::id())) else { return false };
    if bundle.exists() && std::fs::rename(bundle, &old).is_err() {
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

/// As the app quits: puts in the build that is ready. An app away from home goes there only on a
/// press, so its unused copy goes.
pub fn on_quit(s: &State) {
    if !away(s) {
        install(s);
    } else if let Some(ready) = s.update.lock().ok().and_then(|mut updates| updates.ready.take()) {
        ready.discard();
    }
}

/// Whether the app runs from its disk image, or another place it cannot change.
pub fn away(s: &State) -> bool {
    s.update.lock().is_ok_and(|updates| updates.home.as_ref().is_some_and(|home| home.away))
}

/// Puts the build that is ready in place; the running one goes on until it quits. Returns the
/// bundle to open next.
fn install(s: &State) -> Option<PathBuf> {
    let mut updates = s.update.lock().ok()?;
    let bundle = updates.home.as_ref()?.bundle.clone();
    let ready = updates.ready.take()?;
    let done = ready.app.as_ref().is_none_or(|app| swap(&bundle, app));
    if !done {
        updates.step = Step::Failed(format!("Could not put build {} in {}.", ready.build, bundle.display()));
    }
    done.then_some(bundle)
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

/// `farstep-mac --try-install`: from a disk image, puts the app in Applications, as Install does.
/// The macOS job runs it from each disk image it makes.
pub fn try_install() -> bool {
    let tried = || {
        let (running, build) = (running_bundle()?, BUILD?.parse().ok()?);
        let home = home_of(&running);
        let ready = bring_home(&running, build, &home.bundle).inspect_err(|why| println!("{why}")).ok()?;
        println!("{} to {}, {ready:?}", running.display(), home.bundle.display());
        Some(home.away && ready.app.is_none_or(|app| swap(&home.bundle, &app)))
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

/// Once the process `$1` has ended, ejects the disk image `$2`, if any, and opens a bundle.
const OPEN_AFTER: &str = r#"
pid="$1"; image="$2"; shift 2; i=0
while kill -0 "$pid" 2>/dev/null; do
  [ "$i" -ge 1500 ] && exit 1
  sleep 0.02; i=$((i + 1))
done
sleep 0.3
[ -n "$image" ] && /usr/bin/hdiutil detach -quiet "$image"
exec /usr/bin/open "$@"
"#;

/// Installs the build that is ready, quits, and opens it on the same chat. `behind`: without
/// taking the focus from the app in front.
fn restart(s: &mut State, tx: &mut Tx, behind: bool) {
    let Some(bundle) = install(s) else { return };
    let running = running_bundle().unwrap_or_default();
    let image = image_of(&running).unwrap_or(Path::new(""));
    // The thread beside the page, if there is one: it opens with its project's chat again.
    let page = s.under.as_deref().unwrap_or(s);
    let shown = page.beside.as_deref().filter(|_| !page.right).unwrap_or(page);
    let reopen = Reopen::of(&shown.route, PLACE.lock().ok().and_then(|held| *held));
    let mut open = Command::new("/bin/sh");
    open.args(["-c", OPEN_AFTER, "farstep-update", &std::process::id().to_string()]).arg(image).arg("-n");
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

/// The build that is ready to install.
pub fn ready(s: &State) -> Option<u64> {
    s.update.lock().ok()?.ready.as_ref().map(|ready| ready.build)
}

/// A build that is ready, for the headless scene.
pub fn pretend(s: &mut State) {
    if let Ok(mut updates) = s.update.lock() {
        updates.ready = Some(Ready { app: None, build: 202612220150 });
    }
}

/// Restart to update, and Install, on General. The build that is ready can be some hours old, and
/// the app would ask for the next one at once. So it looks first, and `when_pressed` restarts.
pub fn restart_now(s: &mut State, tx: &mut Tx) {
    if away(s) {
        restart(s, tx, false);
        return;
    }
    if restarting(s) {
        return;
    }
    check_now(s);
    if let Ok(mut updates) = s.update.lock() {
        updates.pressed = Some(Instant::now());
    }
    let waker = s.live.waker();
    std::thread::spawn(move || {
        for wait in [Duration::ZERO, LOOK_FOR, DOWNLOAD_FOR] {
            std::thread::sleep(wait);
            if let Some(wake) = &waker {
                wake();
            }
        }
    });
}

/// Restart was pressed, and the app looks for the newest build first.
pub fn restarting(s: &State) -> bool {
    s.update.lock().is_ok_and(|updates| updates.pressed.is_some())
}

/// Whether the look for the newest build is over, or took too long.
fn looked(step: &Step, waited: Duration) -> bool {
    match step {
        Step::Checking => waited >= LOOK_FOR,
        Step::Downloading(_) => waited >= DOWNLOAD_FOR,
        Step::Newest | Step::Failed(_) => true,
    }
}

/// Each poll: restarts after a press, once the newest build is there.
pub fn when_pressed(s: &mut State, tx: &mut Tx) {
    let go = s.update.lock().is_ok_and(|mut updates| {
        let go = updates.pressed.is_some_and(|at| looked(&updates.step, at.elapsed()));
        if go {
            updates.pressed = None;
        }
        go
    });
    if go {
        restart(s, tx, false);
    }
}

/// Whether an update restart opened this app some hours ago or less.
pub fn calm() -> bool {
    static OPENED: OnceLock<(bool, Instant)> = OnceLock::new();
    let (by_update, at) = OPENED.get_or_init(|| (reopened().is_some(), Instant::now()));
    *by_update && at.elapsed() < CALM
}

/// Whether a restart would lose nothing: a chat on show, with nothing open over it and nothing
/// under way that a new process could not pick up. Typed text is kept (`drafts.rs`, `forms.rs`).
fn at_rest(s: &State) -> bool {
    s.beside.as_deref().is_none_or(side_at_rest)
        && side_at_rest(s)
        && !s.forms.hold()
        && !crate::thread_window::any()
        && !crate::sending::any_closed()
}

/// `at_rest`, for the page or for the thread beside it.
fn side_at_rest(s: &State) -> bool {
    matches!(s.route, Route::Home | Route::Project(_) | Route::Thread(..))
        && s.layer.is_none()
        && s.share.is_none()
        && s.chat_name.is_none()
        && s.renaming.is_none()
        && s.thread_name.is_none()
        && s.editing.is_none()
        && s.own_answer.as_ref().is_none_or(|(_, text)| text.text.trim().is_empty())
        && !s.prompts.values().any(|prompt| prompt.saving || prompt.form.has_value())
        && matches!(s.voice, Voice::Idle)
        && s.connect.is_empty()
        && s.browser_sign_in.is_none()
        && s.staged.is_empty()
        && !s.drafts.hold_files()
        && s.parked.values().all(|page| page.connect.is_empty() && page.staged.is_empty() && !page.drafts.hold_files())
}

/// Each poll: installs the build that is ready when nobody is using the Mac.
pub fn when_idle(s: &mut State, tx: &mut Tx) {
    let idle = s.update.lock().ok().and_then(|mut updates| updates.idle.take());
    if idle.is_some_and(|at| at.elapsed() < IDLE_FRESH) && !away(s) && at_rest(s) {
        restart(s, tx, true);
    }
}

/// Where this app is with its own update, for General.
pub enum Own {
    /// It never updates.
    Local,
    /// A build that goes in when the app restarts.
    Ready(u64),
    /// It runs from its disk image, and can go to Applications.
    Away,
    Checking,
    Downloading(u64),
    Newest(&'static str),
    /// Why it could not update, for the person.
    Failed(String),
}

pub fn own(s: &State) -> Own {
    let Some(build) = BUILD else { return own_of(s).unwrap_or(Own::Local) };
    own_of(s).unwrap_or_else(|| match s.update.lock().map(|updates| updates.step.clone()) {
        Ok(Step::Downloading(new)) => Own::Downloading(new),
        Ok(Step::Newest) => Own::Newest(build),
        Ok(Step::Failed(why)) => Own::Failed(why),
        Ok(Step::Checking) | Err(_) => Own::Checking,
    })
}

/// A build that can go in now.
fn own_of(s: &State) -> Option<Own> {
    let build = ready(s)?;
    Some(if away(s) { Own::Away } else { Own::Ready(build) })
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
        write(&staged.join("Farstep.app"), "1");
        assert!(swap(&bundle, &staged.join("Farstep.app")), "a first install has nothing to replace");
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
    fn ejects_only_its_own_disk_image() {
        let image = |path| image_of(Path::new(path)).map(|image| image.to_str().unwrap().to_owned());
        assert_eq!(image("/Volumes/Farstep 2/Farstep.app").as_deref(), Some("/Volumes/Farstep 2"));
        assert_eq!(image("/Volumes/Backup/Farstep.app"), None);
        assert_eq!(image("/Volumes/Farstep/apps/Farstep.app"), None);
        assert_eq!(image("/Applications/Farstep.app"), None);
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
    fn a_press_waits_for_the_newest_build_but_not_for_ever() {
        let at = Duration::from_secs;
        assert!(!looked(&Step::Checking, at(1)));
        assert!(looked(&Step::Checking, at(5)));
        assert!(!looked(&Step::Downloading(2), at(30)));
        assert!(looked(&Step::Downloading(2), at(60)));
        assert!(looked(&Step::Newest, at(0)));
        assert!(looked(&Step::Failed(String::new()), at(0)));
    }

    #[test]
    fn reads_how_long_the_mac_is_idle() {
        let text = "+-o IOHIDSystem  <class IOHIDSystem>\n    {\n      \"HIDIdleTime\" = 900000000000\n    }\n";
        assert_eq!(idle_in(text), Some(IDLE_AFTER));
        assert_eq!(idle_in("{}"), None);
    }
}
