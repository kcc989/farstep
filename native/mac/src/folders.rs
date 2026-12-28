//! Folders on this Mac that the person opened to a chat (docs/mac-folders.md).
//!
//! The agent runs in the deployment, and its calls of the `folder` tools wait there. This app takes
//! them, runs each one behind the wall of its folder (`folder_sandbox.rs`) and brings the answer. The
//! grants here decide what a chat reaches: the server names a call and a chat, never a path.
//!
//! All that a command can write is outside the app's trust. The app reads no file of the folder or
//! of the scratch: the file tools run behind the wall, and what a command prints goes to a file that
//! only the app can open.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use rune::{PopupItem, PopupMenu};

use crate::app::{Route, State, client, report};
use crate::config::{self, Deployment};
use crate::files::Staged;
use crate::folder_sandbox::{self, Place};
use crate::generated::contract::{
    AnswerFolderCall, AnswerFolderCallPayload, ApiFailure, ConnectFolder, ConnectFolderPayload, DisconnectFolder,
    DisconnectFolderPayload, FolderAnswer, FolderCall, ListFolders, StartFolderThread, StartFolderThreadPayload,
    TakeFolderCall, TakeFolderCallPayload, ThreadFolder, ThreadSummary,
};
use crate::layer::{Layer, is_chat};
use crate::rpc::{Client, RpcError};

/// How often the app looks whether a chat has a call for this Mac, or lost its folder.
const EVERY: Duration = Duration::from_secs(5);
/// The server holds one look for 20 seconds at most.
const LOOK: Duration = Duration::from_secs(40);
/// A call is answered within this, also while its command goes on (`ANSWERED_WITHIN` in FolderMcp.ts).
const ANSWER: Duration = Duration::from_secs(22);
/// The look for repositories comes before the call, in the time that the server gives for both.
const LOOKED_WITHIN: Duration = Duration::from_secs(5);
/// How long a command may run (`COMMAND_SECONDS` in WorkspaceTools.ts).
const USUAL: f64 = 300.0;
const MOST: f64 = 1800.0;
/// What the agent gets of a long output: its start says what ran, its end how it went.
const FIRST: u64 = 6000;
const LAST: u64 = 22_000;
/// More than any answer of the file tools: a picture of 1 MB as text.
const LARGEST_ANSWER: u64 = 4_000_000;

/// The person's yes for one folder and one chat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub thread: String,
    pub id: String,
    /// What this app shows to get the calls of the chat.
    pub key: String,
    pub name: String,
    /// With no link in it when the person said yes.
    pub path: PathBuf,
    /// Taken away here, and the server does not know it yet. Nothing runs any more.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended: bool,
}

/// A folder that the person chose, for a chat that does not have it yet.
#[derive(Debug, Clone, PartialEq)]
pub struct Chosen {
    pub folder: ThreadFolder,
    key: String,
}

/// 32 hex digits for each 16 bytes from the system.
fn random(bytes: usize) -> Option<String> {
    let mut from = vec![0u8; bytes];
    File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut from)).ok()?;
    Some(from.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)?.canonicalize().ok()
}

fn mac_name() -> String {
    static NAME: OnceLock<String> = OnceLock::new();
    let ask = |program: &str, args: &[&str]| {
        let out = Command::new(program).args(args).output().ok().filter(|out| out.status.success())?;
        let name = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        (!name.is_empty()).then_some(name)
    };
    NAME.get_or_init(|| {
        ask("/usr/sbin/scutil", &["--get", "ComputerName"]).or_else(|| ask("uname", &["-n"])).unwrap_or("Mac".into())
    })
    .clone()
}

/// The folder that the person picked, or why no chat can have it.
pub fn choose(picked: &Path) -> Result<Chosen, String> {
    let home = home().ok_or("Your home folder was not found.")?;
    let path = folder_sandbox::allowed(picked, &home)?;
    let name = path.file_name().map_or_else(|| path.to_string_lossy(), |name| name.to_string_lossy()).into_owned();
    let (Some(id), Some(key)) = (random(8), random(32)) else { return Err("This folder cannot be used now.".into()) };
    let folder =
        ThreadFolder { id: format!("fld_{id}"), name, path: path.to_string_lossy().into_owned(), mac: mac_name() };
    Ok(Chosen { folder, key })
}

/// A folder for the scenes of `main.rs`.
pub fn sample() -> Chosen {
    let text = String::from;
    let folder = ThreadFolder {
        id: text("fld_photos"),
        name: text("Photos"),
        path: text("/Users/kim/Pictures/Photos"),
        mac: text("Kim's MacBook"),
    };
    Chosen { folder, key: "0".repeat(64) }
}

pub fn start_sample() {
    let chosen = sample();
    let payload = StartFolderThreadPayload {
        project_id: "proj_farstep".into(),
        text: String::new(),
        request_id: String::new(),
        attachments: None,
        folder: chosen.folder,
        key: chosen.key,
    };
    let _started = client().call::<StartFolderThread>(&payload);
}

/// A path as the person knows it: `~` for their home folder.
pub fn short(path: &str) -> String {
    match home().and_then(|home| Path::new(path).strip_prefix(home).ok().map(|rest| rest.display().to_string())) {
        Some(rest) => format!("~/{rest}"),
        None => path.to_owned(),
    }
}

/* ---------- the grants ---------- */

/// Held while a grant changes, and from the look at a grant until its command has started. So no
/// command starts after its folder was taken away.
static GATE: Mutex<()> = Mutex::new(());

/// The chats whose calls a thread of this app takes now, by grant.
static LISTENING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Until when the app looks more often: the person just wrote to a chat with a folder. In ms.
static SOON: AtomicU64 = AtomicU64::new(0);

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(|broken| broken.into_inner())
}

fn change(act: impl FnOnce(&mut Vec<Grant>)) {
    let _gate = locked(&GATE);
    let mut grants = config::read_folders();
    act(&mut grants);
    if let Err(error) = config::write_folders(&grants) {
        eprintln!("folder: not saved: {error}");
    }
}

/// The folders of this deployment's chats, for Settings.
pub fn list() -> Vec<Grant> {
    config::read_folders().into_iter().filter(|grant| !grant.ended).collect()
}

/// Whether this Mac holds the folder of a chat, and not another one.
pub fn is_here(folder: &ThreadFolder) -> bool {
    list().iter().any(|grant| grant.id == folder.id)
}

fn keep(chosen: &Chosen, thread: &str) {
    let grant = Grant {
        thread: thread.to_owned(),
        id: chosen.folder.id.clone(),
        key: chosen.key.clone(),
        name: chosen.folder.name.clone(),
        path: PathBuf::from(&chosen.folder.path),
        ended: false,
    };
    let mut replaced = Vec::new();
    change(|grants| {
        replaced = grants.extract_if(.., |old| old.thread == thread && old.id != grant.id).collect();
        grants.retain(|old| old.id != grant.id);
        grants.push(grant);
    });
    for old in &replaced {
        clear(old);
    }
    look_soon();
}

const NOT_OPENED: &str = "The folder could not be opened to this chat. Try again.";

/// Gives a chat outside a project the folder. Blocking: runs off the UI thread.
pub fn connect(client: &Client, chosen: &Chosen, thread: &str) -> Result<(), String> {
    let payload =
        ConnectFolderPayload { thread_id: thread.to_owned(), folder: chosen.folder.clone(), key: chosen.key.clone() };
    match client.call::<ConnectFolder>(&payload) {
        Ok(_) => {
            keep(chosen, thread);
            Ok(())
        }
        Err(RpcError::Api(ApiFailure::Invalid { message })) => Err(message),
        Err(_) => Err(NOT_OPENED.into()),
    }
}

/// Starts a thread of a project in the folder, with its first message, and gives its id. Blocking.
pub fn start(
    client: &Client,
    chosen: &Chosen,
    project_id: &str,
    chat: &str,
    request_id: &str,
    text: &str,
    files: &[Staged],
) -> Result<String, String> {
    let attachments = if files.is_empty() { None } else { Some(crate::files::upload(project_id, chat, files)?) };
    let payload = StartFolderThreadPayload {
        project_id: project_id.to_owned(),
        text: text.to_owned(),
        request_id: request_id.to_owned(),
        attachments,
        folder: chosen.folder.clone(),
        key: chosen.key.clone(),
    };
    // The connection can be dead, and the same id twice is one thread.
    let started = match client.call::<StartFolderThread>(&payload) {
        Err(RpcError::Transport(_)) => client.clone().fresh().call::<StartFolderThread>(&payload),
        answer => answer,
    };
    match started {
        Ok(thread) => {
            keep(chosen, &thread.id);
            Ok(thread.id)
        }
        Err(RpcError::Api(ApiFailure::Invalid { message })) => Err(message),
        Err(_) => Err("The thread could not be started.".into()),
    }
}

/// Takes a folder away from its chat: at once on this Mac, then on the server. Blocking.
pub fn end(id: &str) {
    let mut ended = None;
    change(|grants| {
        if let Some(grant) = grants.iter_mut().find(|grant| grant.id == id) {
            grant.ended = true;
            ended = Some(grant.clone());
        }
    });
    if let Some(grant) = ended {
        clear(&grant);
        tell_ended(&grant);
    }
}

/// Tells the server that a folder is gone. Until it knows, the grant stays in the file, ended.
fn tell_ended(grant: &Grant) {
    let payload = DisconnectFolderPayload { thread_id: grant.thread.clone(), folder_id: grant.id.clone() };
    match client().call::<DisconnectFolder>(&payload) {
        Ok(()) | Err(RpcError::Api(ApiFailure::NotFound { .. })) => {
            change(|grants| grants.retain(|old| old.id != grant.id));
        }
        Err(_) => {}
    }
}

/// Takes all folders of this thread's deployment away, before this Mac forgets its sign-in.
pub fn end_deployment() {
    let ended = list();
    change(|grants| grants.iter_mut().for_each(|grant| grant.ended = true));
    for grant in ended {
        clear(&grant);
        config::spawn(move || tell_ended(&grant));
    }
}

/* ---------- choosing one ---------- */

/// Whether the next message of the chat on show can take a folder. A thread keeps the workspace that
/// it began in, and a shared project is not for one person's Mac.
pub fn offers(s: &State) -> bool {
    if s.right {
        return false;
    }
    match (&s.route, &s.data.project) {
        (Route::Home, _) => true,
        (Route::Project(_), Some(project)) if is_chat(project) => {
            !crate::first::unmade(s) && s.data.thread.as_ref().is_some_and(|thread| thread.folder.is_none())
        }
        (Route::Project(_), Some(project)) => !crate::plugins::shared(project),
        _ => false,
    }
}

/// Opens the folder dialog of the system. What the person picks there opens nothing yet.
pub fn pick(tx: &mut rune::Tx) {
    let options = rune::FileDialogOptions {
        title: "Choose a folder for this chat".into(),
        directory: home(),
        ..Default::default()
    };
    tx.open_folder(options, |s: &mut State, result, _| match result {
        Ok(Some(path)) => match choose(&path) {
            Ok(chosen) => s.layer = Some(Layer::Folder(Box::new(chosen))),
            Err(reason) => s.send_error = Some(reason),
        },
        Ok(None) => {}
        Err(error) => s.send_error = Some(format!("Could not open the folder dialog: {error}")),
    });
}

/// The person's yes. A chat gets the folder now; elsewhere the next message takes it along.
pub fn allow(s: &mut State) {
    let Some(Layer::Folder(chosen)) = s.layer.take() else { return };
    if !offers(s) {
        return;
    }
    s.send_error = None;
    let chat = s.data.project.as_ref().filter(|project| s.route != Route::Home && is_chat(project));
    let Some(thread) = chat.map(|project| project.orchestrator_id.clone()) else {
        s.folder = Some((s.route.clone(), *chosen));
        return;
    };
    report(s, NOT_OPENED, move |client| connect(client, &chosen, &thread).map(|()| None).map_err(drop));
}

/// The folder that waits in the message box on show.
pub fn waiting(s: &State) -> Option<&Chosen> {
    s.folder.as_ref().filter(|(route, _)| !s.right && *route == s.route).map(|(_, chosen)| chosen)
}

/// Takes the folder out of the message box on show, for the message that goes now.
pub fn take(s: &mut State) -> Option<Chosen> {
    waiting(s)?;
    s.folder.take().map(|(_, chosen)| chosen)
}

/// A message was not sent: its folder waits in the box of `route` again.
pub fn put_back(s: &mut State, route: &Route, folder: Option<Chosen>) {
    if let Some(chosen) = folder {
        s.folder = Some((route.clone(), chosen));
    }
}

/// The menu of the folder that a chat works in.
pub fn menu(tx: &mut rune::Tx, anchor: String, thread: &ThreadSummary) {
    let Some(folder) = thread.folder.clone() else { return };
    let here = is_here(&folder);
    let place = if here { short(&folder.path) } else { format!("{} on {}", folder.path, folder.mac) };
    let menu = PopupMenu::new()
        .item(PopupItem::new("place", place).enabled(false))
        .separator()
        .item(PopupItem::new("end", "Disconnect").destructive(true));
    let thread = thread.id.clone();
    tx.popup_menu(menu, anchor, move |s: &mut State, picked, _| {
        if picked == Some("end") {
            disconnect(s, thread, folder.id);
        }
    });
}

/// Takes a folder away, also one of another Mac.
fn disconnect(s: &State, thread_id: String, folder_id: String) {
    report(s, "The folder could not be disconnected. Try again.", move |client| {
        if config::read_folders().iter().any(|grant| grant.id == folder_id) {
            end(&folder_id);
            return Ok(None);
        }
        client.call::<DisconnectFolder>(&DisconnectFolderPayload { thread_id, folder_id }).map(|()| None).map_err(drop)
    });
}

/// Takes a folder away in Settings, where its chat is not on show.
pub fn remove(id: String) {
    // At once in the file, so that the list does not show it any more.
    change(|grants| grants.iter_mut().filter(|grant| grant.id == id).for_each(|grant| grant.ended = true));
    config::spawn(move || end(&id));
}

/* ---------- looking for calls ---------- */

fn now_ms() -> u64 {
    crate::app::now_ms() as u64
}

/// The person wrote to a chat that has a folder: its first call comes soon.
pub fn look_soon() {
    SOON.store(now_ms() + 30_000, Ordering::Relaxed);
}

/// Serves the calls of all chats with a folder on this Mac for as long as the app runs.
pub fn follow() {
    std::thread::spawn(|| {
        // What an app that ended without its goodbye left behind.
        end_processes();
        loop {
            for deployment in crate::deployments::list() {
                config::on(deployment.clone(), || look(&deployment));
            }
            let from = Instant::now();
            let every = || if SOON.load(Ordering::Relaxed) > now_ms() { Duration::from_secs(1) } else { EVERY };
            while from.elapsed() < every() {
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    });
}

fn look(deployment: &Deployment) {
    // Read before the server's list: a folder that comes in between is not missed in it.
    let grants = config::read_folders();
    if grants.is_empty() || config::token().is_none() {
        return;
    }
    for grant in grants.iter().filter(|grant| grant.ended) {
        tell_ended(grant);
    }
    let Ok(open) = client().within(LOOK).call::<ListFolders>(&()) else { return };
    for grant in grants.into_iter().filter(|grant| !grant.ended) {
        match open.iter().find(|open| open.folder_id == grant.id && open.thread_id == grant.thread) {
            Some(open) if open.waiting => listen(deployment.clone(), grant),
            Some(_) => {}
            // Taken away in the web app or on another Mac, or its chat is gone.
            None => {
                change(|grants| grants.retain(|old| old.id != grant.id));
                clear(&grant);
            }
        }
    }
}

type Look = Arc<Mutex<Option<Result<(), String>>>>;
static LOOKS: Mutex<Option<HashMap<String, Look>>> = Mutex::new(None);

fn forget_look(id: &str, only_done: bool) {
    if let Some(looks) = locked(&LOOKS).as_mut()
        && (!only_done || looks.get(id).is_some_and(|look| locked(look).is_some()))
    {
        looks.remove(id);
    }
}

/// Takes the calls of one chat until its turn ends.
fn listen(deployment: Deployment, grant: Grant) {
    if !locked(&LISTENING).get_or_insert_default().insert(grant.id.clone()) {
        return;
    }
    // The person can have added a repository between two turns.
    forget_look(&grant.id, true);
    std::thread::spawn(move || {
        config::on(deployment.clone(), || {
            let payload = TakeFolderCallPayload {
                thread_id: grant.thread.clone(),
                folder_id: grant.id.clone(),
                key: grant.key.clone(),
            };
            while let Ok(taken) = client().within(LOOK).call::<TakeFolderCall>(&payload) {
                match taken.call {
                    Some(call) => {
                        let (deployment, grant) = (deployment.clone(), grant.clone());
                        std::thread::spawn(move || config::on(deployment, || serve(&grant, &call)));
                    }
                    None if taken.working => {}
                    None => break,
                }
            }
        });
        locked(&LISTENING).get_or_insert_default().remove(&grant.id);
    });
}

fn serve(grant: &Grant, call: &FolderCall) {
    let payload = AnswerFolderCallPayload {
        thread_id: grant.thread.clone(),
        folder_id: grant.id.clone(),
        key: grant.key.clone(),
        call_id: call.id.clone(),
        answer: run(grant, call),
    };
    if client().within(LOOK).call::<AnswerFolderCall>(&payload).is_err() {
        // One that waited too long, or a connection that ended: once more on a new one.
        let _lost = client().fresh().within(LOOK).call::<AnswerFolderCall>(&payload);
    }
}

/* ---------- running a call ---------- */

/// A command that `bash` started.
struct Job {
    grant: String,
    /// Its process group.
    group: u32,
    output: Mutex<File>,
    /// Its process while it runs, so its group number cannot belong to another program yet.
    state: Mutex<JobState>,
}

enum JobState {
    Running(Child),
    Ended(End),
}

#[derive(Clone, Copy)]
struct End {
    code: i32,
    /// After how many seconds the app ended it.
    late: Option<u64>,
}

static JOBS: Mutex<Option<HashMap<String, Arc<Job>>>> = Mutex::new(None);

fn failed(text: impl Into<String>) -> FolderAnswer {
    FolderAnswer { text: text.into(), is_error: true, image: None }
}

fn run(grant: &Grant, call: &FolderCall) -> FolderAnswer {
    #[derive(Deserialize)]
    struct Bash {
        command: String,
        timeout_seconds: Option<f64>,
    }
    #[derive(Deserialize)]
    struct Named {
        id: String,
    }
    if let Err(why) = check_repositories(grant) {
        return failed(why);
    }
    let done = match call.tool.as_str() {
        "bash" => serde_json::from_str::<Bash>(&call.input)
            .map_err(|error| error.to_string())
            .and_then(|asked| bash(grant, &asked.command, asked.timeout_seconds.unwrap_or(USUAL).clamp(1.0, MOST))),
        "wait" | "stop" => {
            serde_json::from_str::<Named>(&call.input).map_err(|error| error.to_string()).and_then(|asked| {
                let known = locked(&JOBS).as_ref().and_then(|jobs| jobs.get(&asked.id).cloned());
                let job = known
                    .filter(|job| job.grant == grant.id)
                    .ok_or("There is no such command. Its result was given already, or Farstep started again.")?;
                if call.tool == "stop" {
                    stop_job(&job);
                }
                Ok(result(&asked.id, &job))
            })
        }
        tool if crate::folder_tools::has(tool) => file_tool(grant, tool, &call.input),
        tool => Err(format!("This version of Farstep for Mac has no tool {tool}. The owner can update it.")),
    };
    done.unwrap_or_else(failed)
}

/// Where the files of a grant are: `scratch` for its commands, and what they printed beside it.
fn own_place(id: &str) -> Option<PathBuf> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') {
        return None;
    }
    // No space in the path: many scripts put `$TMPDIR` in no quotes.
    Some(
        home()?
            .join(if cfg!(target_os = "macos") { "Library/Caches" } else { ".cache" })
            .join("farstep-folders")
            .join(id),
    )
}

/// The place of a grant, ready for a command. An error when the folder is not what the person opened.
fn place_of(grant: &Grant) -> Result<Place, String> {
    use std::os::unix::fs::PermissionsExt;
    let home = home().ok_or("The home folder was not found.")?;
    if folder_sandbox::allowed(&grant.path, &home).as_ref() != Ok(&grant.path) {
        return Err(format!(
            "{} is not there any more, or it moved. The owner can choose the folder again.",
            grant.path.display()
        ));
    }
    let own = own_place(&grant.id).ok_or("No place for temporary files.")?;
    let scratch = own.join("scratch");
    for dir in ["home", "tmp"] {
        std::fs::create_dir_all(scratch.join(dir)).map_err(|error| format!("No place for temporary files: {error}"))?;
    }
    let _private = std::fs::set_permissions(&own, std::fs::Permissions::from_mode(0o700));
    let scratch = scratch.canonicalize().map_err(|error| format!("No place for temporary files: {error}"))?;
    if scratch.to_str().is_none() || !folder_sandbox::fits_depth(&scratch) {
        return Err("No place for temporary files: its path is too long.".into());
    }
    Ok(Place { folder: grant.path.clone(), scratch })
}

/// Starts a program behind the wall, if the person did not take the folder away since.
fn start_in(grant: &Grant, prepare: impl FnOnce(&Place) -> std::io::Result<Command>) -> Result<Child, String> {
    let _gate = locked(&GATE);
    if !config::read_folders().iter().any(|now| now.id == grant.id && !now.ended) {
        return Err("The owner took the folder away. End your turn.".into());
    }
    let place = place_of(grant)?;
    prepare(&place).and_then(|mut command| command.spawn()).map_err(|error| format!("Nothing ran: {error}"))
}

/// Whether the folder has a repository that the wall does not know (`folder_sandbox::REPOSITORIES`).
/// It looks once for each turn of a folder. A large folder can take longer than one call.
fn check_repositories(grant: &Grant) -> Result<(), String> {
    let known = locked(&LOOKS).get_or_insert_default().get(&grant.id).cloned();
    let look = match known {
        Some(look) => look,
        None => {
            let child = start_in(grant, |place| {
                let mut command = folder_sandbox::command(place, "/bin/bash");
                command.args(["-c", folder_sandbox::REPOSITORIES]).stdout(Stdio::piped()).stderr(Stdio::null());
                Ok(command)
            })?;
            let look = Look::default();
            locked(&LOOKS).get_or_insert_default().insert(grant.id.clone(), look.clone());
            let result = look.clone();
            std::thread::spawn(move || {
                let found = child.wait_with_output();
                *locked(&result) = Some(match found {
                    Ok(out) if !out.stdout.is_empty() => Err(format!(
                        "Nothing ran: {} is a Git repository with an unusual name, and Farstep cannot protect its settings. The owner can choose another folder, or move it out of this one.",
                        String::from_utf8_lossy(&out.stdout)
                    )),
                    Ok(out) if out.status.success() => Ok(()),
                    _ => Err("Nothing ran: Farstep could not look through the folder.".into()),
                });
            });
            look
        }
    };
    let from = Instant::now();
    loop {
        let done = locked(&look).clone();
        if let Some(done) = done {
            if done.is_err() {
                // The owner can have moved it by the next call.
                locked(&LOOKS).get_or_insert_default().remove(&grant.id);
            }
            return done;
        }
        if from.elapsed() > LOOKED_WITHIN {
            return Err(
                "Nothing ran yet: Farstep still looks through the folder, which is large. Make the same call again."
                    .into(),
            );
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Who a commit is from, as in the person's own git. Their settings are outside the folder.
fn author() -> &'static [(&'static str, String)] {
    static AUTHOR: OnceLock<Vec<(&str, String)>> = OnceLock::new();
    AUTHOR.get_or_init(|| {
        let Some(git) = folder_sandbox::git() else { return Vec::new() };
        let ask = |name: &str| {
            let out = Command::new(&git).args(["config", "--global", "--get", name]).current_dir("/").output().ok()?;
            let value = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            (!value.is_empty()).then_some(value)
        };
        let (Some(name), Some(email)) = (ask("user.name"), ask("user.email")) else { return Vec::new() };
        vec![
            ("GIT_AUTHOR_NAME", name.clone()),
            ("GIT_COMMITTER_NAME", name),
            ("GIT_AUTHOR_EMAIL", email.clone()),
            ("GIT_COMMITTER_EMAIL", email),
        ]
    })
}

fn bash(grant: &Grant, script: &str, seconds: f64) -> Result<FolderAnswer, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = format!("command-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let output = own_place(&grant.id).ok_or("No place for the output.")?.join("output");
    std::fs::create_dir_all(&output).map_err(|error| format!("No place for the output: {error}"))?;
    let path = output.join(&id);
    let file = File::options().create(true).truncate(true).read(true).write(true).open(&path);
    let file = file.map_err(|error| format!("No place for the output: {error}"))?;
    // It has no name from here on, so it is gone when the last one that holds it ends.
    let _unnamed = std::fs::remove_file(&path);
    let writes = file.try_clone().and_then(|out| Ok((out.try_clone()?, out)));
    let (out, errors) = writes.map_err(|error| format!("No place for the output: {error}"))?;
    let child = start_in(grant, |place| {
        let mut command = folder_sandbox::command(place, "/bin/bash");
        command.arg("-c").arg(script).envs(author().iter().cloned()).stdout(out).stderr(errors);
        Ok(command)
    })?;
    let group = child.id();
    let job = Arc::new(Job {
        grant: grant.id.clone(),
        group,
        output: Mutex::new(file),
        state: Mutex::new(JobState::Running(child)),
    });
    locked(&JOBS).get_or_insert_default().insert(id.clone(), job.clone());
    let running = job.clone();
    std::thread::spawn(move || {
        let from = Instant::now();
        let mut late = None;
        loop {
            {
                let mut state = locked(&running.state);
                let JobState::Running(child) = &mut *state else { return };
                match child.try_wait() {
                    Ok(None) if late.is_none() && from.elapsed().as_secs_f64() > seconds => {
                        late = Some(seconds as u64);
                        end_group(running.group);
                    }
                    Ok(None) => {}
                    Ok(Some(status)) => {
                        let code = status.code().unwrap_or(128 + status.signal().unwrap_or(0));
                        *state = JobState::Ended(End { code, late });
                        return;
                    }
                    Err(_) => {
                        *state = JobState::Ended(End { code: 1, late });
                        return;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    });
    Ok(result(&id, &job))
}

/// Ends a command with all that is still in its group, only before its leader is reaped.
fn stop_job(job: &Job) {
    if matches!(*locked(&job.state), JobState::Running(_)) {
        end_group(job.group);
    }
}

fn end_group(group: u32) {
    let _gone = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{group}")]).stderr(Stdio::null()).status();
}

/// What a command said once it ended, or that it goes on.
fn result(id: &str, job: &Job) -> FolderAnswer {
    let from = Instant::now();
    loop {
        let end = match *locked(&job.state) {
            JobState::Ended(end) => Some(end),
            JobState::Running(_) => None,
        };
        if let Some(End { code, late }) = end {
            if let Some(jobs) = locked(&JOBS).as_mut() {
                jobs.remove(id);
            }
            let said = said(&job.output);
            let text = match late {
                None => format!("exit {code}\n{said}"),
                Some(seconds) => format!(
                    "exit 124\n{said}\n[Stopped after {seconds} seconds. Start a server in the background with \"&\", and give longer work a higher timeout_seconds.]"
                ),
            };
            return FolderAnswer { text, is_error: code != 0 || late.is_some(), image: None };
        }
        if from.elapsed() > ANSWER {
            let text = format!(
                "It still runs. Its id is {id}: call `wait` with it for the result.\nSo far:\n{}",
                said(&job.output)
            );
            return FolderAnswer { text, is_error: false, image: None };
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The output of a command, without the middle of a long one.
fn said(output: &Mutex<File>) -> String {
    // Its own place in the file is the command's too, so each read says where it is (`read_at`).
    use std::os::unix::fs::FileExt;
    let file = locked(output);
    let part = |at: u64, length: u64| {
        let mut bytes = vec![0; usize::try_from(length).unwrap_or(0)];
        let read = file.read_at(&mut bytes, at).unwrap_or(0);
        bytes.truncate(read);
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let size = file.metadata().map_or(0, |about| about.len());
    if size <= FIRST + LAST {
        return part(0, size);
    }
    let left = size - FIRST - LAST;
    format!(
        "{}\n\n[{left} bytes left out here. To see all, write the output to a file in $TMPDIR and read that.]\n\n{}",
        part(0, FIRST),
        part(size - LAST, LAST)
    )
}

fn file_tool(grant: &Grant, tool: &str, input: &str) -> Result<FolderAnswer, String> {
    let input: serde_json::Value = serde_json::from_str(input).map_err(|error| error.to_string())?;
    let asked = serde_json::json!({ "tool": tool, "input": input }).to_string();
    let app = std::env::current_exe().and_then(|path| path.canonicalize()).map_err(|error| error.to_string())?;
    let mut child = start_in(grant, |place| {
        let mut command = folder_sandbox::command(place, &app);
        command.arg("--in-folder").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        Ok(command)
    })?;
    let group = child.id();
    if let Some(mut to) = child.stdin.take() {
        std::thread::spawn(move || to.write_all(asked.as_bytes()));
    }
    let done = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
    let watched = done.clone();
    std::thread::spawn(move || {
        let (lock, cvar) = &*watched;
        let guard = locked(lock);
        let (guard, _) = cvar.wait_timeout_while(guard, ANSWER, |ended| !*ended).unwrap_or_else(|e| e.into_inner());
        if !*guard {
            end_group(group);
        }
    });
    let mut text = String::new();
    if let Some(out) = child.stdout.take() {
        let _read = out.take(LARGEST_ANSWER).read_to_string(&mut text);
    }
    {
        let (lock, cvar) = &*done;
        *locked(lock) = true;
        cvar.notify_all();
    }
    if child.try_wait().ok().flatten().is_none() {
        end_group(group);
    }
    let _ended = child.wait();
    serde_json::from_str(&text).map_err(|_| "The tool gave no answer, or it took too long. Use a command.".to_owned())
}

/* ---------- ending ---------- */

fn place_named(grant: &Grant) -> Option<Place> {
    let scratch = own_place(&grant.id)?.join("scratch").canonicalize().ok()?;
    Some(Place { folder: grant.path.clone(), scratch })
}

/// Ends all that a chat started, and deletes what is kept for it. The folder itself stays as it is.
fn clear(grant: &Grant) {
    forget_look(&grant.id, false);
    if let Some(place) = place_named(grant) {
        folder_sandbox::end_all(&place);
    }
    if let Some(jobs) = locked(&JOBS).as_mut() {
        for (_, job) in jobs.extract_if(|_, job| job.grant == grant.id) {
            stop_job(&job);
        }
    }
    if let Some(own) = own_place(&grant.id) {
        let _gone = std::fs::remove_dir_all(own);
    }
}

/// Ends what the commands of all chats left running: the app starts, or it quits.
pub fn end_processes() {
    let _gate = locked(&GATE);
    for deployment in crate::deployments::list() {
        for grant in config::on(deployment, config::read_folders) {
            if let Some(place) = place_named(&grant) {
                folder_sandbox::end_all(&place);
            }
        }
    }
}
