//! Screens of extensions (`Screen.ts` in the web app): a page that a stranger wrote, as a tab of the
//! side panel or as the viewer of a file. It runs in the sandbox of `web_view.rs`, and can only ask
//! for files. The Api gives it those that the owner allowed at the install, and the one that the
//! person opened.

use std::cell::Cell;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use rune::{NativeView, Tx, Waker};
use serde_json::{Value, json};

use crate::app::{Route, State, client};
use crate::context::{self, Kind, name_of};
use crate::files;
use crate::generated::contract::{GetScreen, GetScreenPayload, Project, ProjectFile, ProjectScreen, ScreenView};
use crate::layer::Layer;
use crate::page::{Failure, fault_of, is_escape, project, refusal, reply, tell};
use crate::preview::Preview;
use crate::rpc::Client;

/// Before the id of a screen in `page::Panel::open`: no artifact has a colon in its id.
const PREFIX: &str = "screen:";
/// Requests of one screen that run at once, and the most that wait.
const AT_ONCE: usize = 4;
const WAITING_LIMIT: usize = 200;

/// The file that the person opened with a screen.
#[derive(Debug, Clone, PartialEq)]
pub struct Opened {
    path: String,
    name: String,
    size: f64,
    content_type: String,
    updated_at: f64,
    /// Where it is on this Mac, before it is sent.
    local: Option<PathBuf>,
}

impl Opened {
    fn stored(file: &ProjectFile) -> Self {
        Self {
            path: file.path.clone(),
            name: name_of(&file.path).to_owned(),
            size: file.size.0,
            content_type: file.content_type.clone(),
            updated_at: file.updated_at.0,
            local: None,
        }
    }

    fn sent(preview: &Preview) -> Self {
        let file = &preview.file;
        Self {
            path: file.path.clone(),
            name: file.name.clone(),
            size: file.size.0,
            content_type: file.content_type.clone(),
            updated_at: 0.0,
            local: preview.local.clone(),
        }
    }

    /// A file as the screen's code sees it (`seenFile`).
    fn seen(&self) -> Value {
        json!({
            "path": self.path,
            "name": self.name,
            "size": self.size,
            "type": self.content_type,
            "updatedAt": self.updated_at,
        })
    }
}

/// What a screen asks for.
#[derive(Debug, Clone, PartialEq)]
enum Op {
    Opened,
    List,
    Read(String),
}

/// Reads one message of the screen. Nothing in it is trusted. `None`: it is no request.
fn op_of(message: &Value) -> Option<(Value, Option<Op>)> {
    if message.get("farstep") != Some(&json!(1)) {
        return None;
    }
    let id = message.get("id").filter(|id| id.is_number())?.clone();
    let path = || message.get("params")?.get("path")?.as_str().map(str::to_owned);
    let op = match message.get("op")?.as_str()? {
        "files.opened" => Some(Op::Opened),
        "files.list" => Some(Op::List),
        "files.read" => path().map(Op::Read),
        _ => None,
    };
    Some((id, op))
}

enum Answer {
    Value(Value),
    /// The bytes of a file, and its type.
    Bytes(Vec<u8>, String),
    Failed(String),
}

/// Blocking: runs off the UI thread.
fn run(project_id: &str, screen_id: &str, opened: Option<&Opened>, op: &Op) -> Answer {
    match op {
        Op::Opened => Answer::Value(opened.map_or(Value::Null, Opened::seen)),
        Op::List => match read_view(&client(), project_id, screen_id) {
            Some(view) => Answer::Value(view.files.iter().map(|file| Opened::stored(file).seen()).collect()),
            None => Answer::Failed("Farstep could not be reached.".into()),
        },
        Op::Read(path) => {
            let opened = opened.filter(|file| file.path == *path);
            let read = match opened.and_then(|file| Some((file.local.as_ref()?, file))) {
                Some((local, file)) => std::fs::read(local).ok().map(|bytes| (bytes, file.content_type.clone())),
                None => files::download_for_screen(project_id, path, screen_id, opened.is_some()),
            };
            match read {
                Some((bytes, kind)) => Answer::Bytes(bytes, kind),
                None => Answer::Failed(format!("{path} cannot be read by this screen.")),
            }
        }
    }
}

fn read_view(client: &Client, project_id: &str, screen_id: &str) -> Option<Box<ScreenView>> {
    let payload = GetScreenPayload { project_id: project_id.to_owned(), screen_id: screen_id.to_owned() };
    client.call::<GetScreen>(&payload).ok().map(Box::new)
}

/// What reaches a frame from its web view and from the threads that call the Api. The number is
/// the loading of the screen it belongs to.
enum News {
    View(Option<Box<ScreenView>>),
    #[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only a web view sends some"))]
    Page(u64, Value),
    Done(u64, Value, Answer),
    /// The process that drew the screen ended.
    #[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only a web view sends some"))]
    Gone(u64),
}

/// What a frame shows.
#[derive(Debug, Clone, PartialEq)]
struct Shown {
    project_id: String,
    screen_id: String,
    opened: Option<Opened>,
}

/// A screen on show.
pub struct Frame {
    shown: Shown,
    pub slot: NativeView,
    /// The inner `None`: it could not load.
    pub view: Option<Option<Box<ScreenView>>>,
    /// The theme the screen was drawn in last.
    pub dark: Cell<bool>,
    #[cfg(target_os = "macos")]
    page: Option<(wry::WebView, crate::web_view::Outbox)>,
    /// The theme in the web view, and how many times one was loaded.
    loaded: Option<bool>,
    epoch: u64,
    waiting: VecDeque<(Value, Op)>,
    running: usize,
    /// What failed in the screen's own code. The text comes from the screen.
    pub fault: Option<String>,
    /// Esc was pressed in the screen.
    escaped: bool,
    sender: Sender<News>,
    inbox: Receiver<News>,
    waker: Option<Waker>,
}

impl Frame {
    fn new(shown: Shown, waker: Option<Waker>) -> Self {
        let (sender, inbox) = channel();
        Self {
            shown,
            slot: NativeView::new(),
            view: None,
            dark: Cell::new(false),
            #[cfg(target_os = "macos")]
            page: None,
            loaded: None,
            epoch: 0,
            waiting: VecDeque::new(),
            running: 0,
            fault: None,
            escaped: false,
            sender,
            inbox,
            waker,
        }
    }

    fn load(&self) {
        let (sender, waker, shown) = (self.sender.clone(), self.waker.clone(), self.shown.clone());
        crate::config::spawn(move || {
            let view = read_view(&client(), &shown.project_id, &shown.screen_id);
            tell(&sender, waker.as_ref(), News::View(view));
        });
    }

    fn post(&self, id: &Value, answer: Answer) {
        #[cfg(target_os = "macos")]
        if let Some((_, outbox)) = &self.page {
            match answer {
                Answer::Value(value) => outbox.put(&reply(id, &value)),
                Answer::Bytes(bytes, kind) => {
                    // The page of ours fetches the bytes and gives them to the screen.
                    let place = outbox.keep(bytes);
                    let mut message = reply(id, &json!({ "type": kind }));
                    message["bytes"] = json!(place);
                    outbox.put(&message);
                }
                Answer::Failed(why) => outbox.put(&refusal(id, &Failure("failed", why))),
            }
        }
        #[cfg(not(target_os = "macos"))]
        match answer {
            Answer::Value(value) => drop(reply(id, &value)),
            Answer::Bytes(bytes, kind) => drop((bytes, kind)),
            Answer::Failed(why) => drop(refusal(id, &Failure("failed", why))),
        }
    }

    /// Reads what arrived, and starts what waits. `true`: the screen changed.
    fn read(&mut self) -> bool {
        let mut changed = false;
        while let Ok(news) = self.inbox.try_recv() {
            changed |= self.take(news);
        }
        self.start();
        changed
    }

    fn take(&mut self, news: News) -> bool {
        match news {
            News::View(view) => {
                self.view = Some(view);
                return true;
            }
            News::Page(epoch, message) if epoch == self.epoch => match op_of(&message) {
                Some((id, Some(op))) if self.waiting.len() < WAITING_LIMIT => self.waiting.push_back((id, op)),
                Some((id, Some(_))) => self.post(&id, Answer::Failed("Too many requests at once.".into())),
                Some((id, None)) => self.post(&id, Answer::Failed("Farstep has no such request.".into())),
                None => {
                    self.escaped |= is_escape(&message);
                    if let Some(fault) = fault_of(&message).filter(|_| self.fault.is_none()) {
                        self.fault = Some(fault);
                        return true;
                    }
                }
            },
            News::Done(epoch, id, answer) if epoch == self.epoch => {
                self.running = self.running.saturating_sub(1);
                self.post(&id, answer);
            }
            News::Gone(epoch) if epoch == self.epoch => {
                #[cfg(target_os = "macos")]
                {
                    self.page = None;
                }
                self.view = Some(None);
                return true;
            }
            News::Page(..) | News::Done(..) | News::Gone(_) => {}
        }
        false
    }

    /// Starts what waits.
    fn start(&mut self) {
        while self.running < AT_ONCE {
            let Some((id, op)) = self.waiting.pop_front() else { break };
            self.running += 1;
            let (sender, waker, epoch) = (self.sender.clone(), self.waker.clone(), self.epoch);
            let shown = self.shown.clone();
            crate::config::spawn(move || {
                let answer = run(&shown.project_id, &shown.screen_id, shown.opened.as_ref(), &op);
                tell(&sender, waker.as_ref(), News::Done(epoch, id, answer));
            });
        }
    }

    /// Makes the web view once the screen has loaded and its place is in a window, and again for
    /// another theme.
    fn mount(&mut self, tx: &mut Tx) {
        let Some(Some(view)) = &self.view else { return };
        let dark = self.dark.get();
        if self.loaded == Some(dark) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            if !self.slot.in_window() {
                tx.wake_after(Duration::from_millis(50));
                return;
            }
            self.page = None;
            self.epoch += 1;
            self.waiting.clear();
            self.running = 0;
            self.fault = None;
            let theme = if dark { "dark" } else { "light" };
            let page = json!({ "html": view.html, "theme": theme, "sources": view.sources });
            let site = crate::page::site(&page);
            let (sender, waker, epoch) = (self.sender.clone(), self.waker.clone(), self.epoch);
            let heard = move |text: &str| {
                if let Ok(message) = serde_json::from_str(text) {
                    tell(&sender, waker.as_ref(), News::Page(epoch, message));
                }
            };
            let (sender, waker) = (self.sender.clone(), self.waker.clone());
            let gone = move || tell(&sender, waker.as_ref(), News::Gone(epoch));
            match crate::web_view::open(&self.slot, site, heard, gone) {
                Ok(page) => self.page = Some(page),
                Err(error) => {
                    eprintln!("Farstep: no web view for a screen: {error}");
                    self.view = Some(None);
                    tx.wake_after(Duration::ZERO);
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (view, &tx, Duration::ZERO, self.epoch);
        self.loaded = Some(dark);
    }
}

/* ---------- Which screen is on show ---------- */

fn screens(project: Option<&Project>) -> &[ProjectScreen] {
    project.and_then(|project| project.screens.as_ref()?.as_deref()).unwrap_or(&[])
}

/// The screens that have a tab in the side panel, in their order.
pub fn tabs(s: &State) -> impl Iterator<Item = &ProjectScreen> {
    screens(project(s)).iter().filter(|screen| screen.tab.is_some())
}

/// What `page::show` takes to show the tab of a screen.
pub fn tab_id(screen: &ProjectScreen) -> String {
    format!("{PREFIX}{}", screen.id)
}

/// The screen whose tab is on show. One whose extension is gone gives its place to the app's own tabs.
pub fn on_show(s: &State) -> Option<&ProjectScreen> {
    let id = s.page.open.as_deref()?.strip_prefix(PREFIX)?;
    tabs(s).find(|screen| screen.id == id)
}

/// `glb` for `models/Chair.GLB`; "" for a name with no type (`fileTypeOf`).
fn type_of(path: &str) -> String {
    match name_of(path).rsplit_once('.') {
        Some((name, kind)) if !name.is_empty() => kind.to_lowercase(),
        _ => String::new(),
    }
}

/// The screen that shows a file (`viewerOf`).
fn viewer_of<'a>(s: &'a State, path: &str) -> Option<&'a ProjectScreen> {
    let kind = type_of(path);
    screens(project(s)).iter().find(|screen| !kind.is_empty() && screen.opens.contains(&kind))
}

/// The screen that shows the open file of the Context tab, when the app has no preview for it.
pub fn of_context(s: &State) -> Option<(&ProjectScreen, &ProjectFile)> {
    let file = context::open_file(&s.context).filter(|_| s.context.open && !s.issues.open && !s.workflows.open)?;
    let other = context::kind_of(&file.path, &file.content_type, file.size.0) == Kind::Other;
    Some((viewer_of(s, &file.path).filter(|_| other)?, file))
}

/// The screen that shows the open file of a message, when the app has no preview for it.
pub fn of_preview<'a>(s: &'a State, preview: &Preview) -> Option<&'a ProjectScreen> {
    // The name of a file that waits is not in its path.
    let path = if preview.local.is_some() { &preview.file.name } else { &preview.file.path };
    viewer_of(s, path).filter(|_| preview.kind() == Kind::Other)
}

/// What the side panel shows.
fn in_panel(s: &State) -> Option<Shown> {
    let Route::Project(project_id) = &s.route else { return None };
    if crate::app::conversation_on_show(s).is_some() || s.panel_hidden || s.beside.is_some() {
        return None;
    }
    let (screen, opened) = match (on_show(s), crate::page::on_show(s)) {
        (Some(screen), _) => (screen, None),
        (None, None) => of_context(s).map(|(screen, file)| (screen, Some(Opened::stored(file))))?,
        _ => return None,
    };
    Some(Shown { project_id: project_id.clone(), screen_id: screen.id.clone(), opened })
}

/// What the file that is open over the app shows.
fn in_layer(s: &State) -> Option<Shown> {
    let Some(Layer::File(preview)) = &s.layer else { return None };
    let screen_id = of_preview(s, preview)?.id.clone();
    Some(Shown { project_id: s.route.project_id()?.to_owned(), screen_id, opened: Some(Opened::sent(preview)) })
}

/// Keeps the frame of `wanted` and moves it on. `true`: it changed.
fn keep(frame: &mut Option<Box<Frame>>, wanted: Option<Shown>, waker: &Waker, tx: &mut Tx) -> bool {
    let Some(wanted) = wanted else {
        *frame = None;
        return false;
    };
    if frame.as_ref().is_none_or(|on| on.shown != wanted) {
        let new = Frame::new(wanted, Some(waker.clone()));
        new.load();
        *frame = Some(Box::new(new));
    }
    let Some(frame) = frame else { return false };
    let changed = frame.read();
    frame.mount(tx);
    changed
}

/// Keeps the frame of the screen in the side panel, on each side.
pub fn track_panel(s: &mut State, tx: &mut Tx) -> bool {
    // A headless picture has no window.
    let Some(waker) = s.live.waker() else { return false };
    let wanted = in_panel(s);
    keep(&mut s.screen, wanted, &waker, tx)
}

/// Keeps the frame of the screen that shows the open file. The layer belongs to the side in use.
pub fn track_layer(s: &mut State, tx: &mut Tx) -> bool {
    let Some(waker) = s.live.waker() else { return false };
    let wanted = in_layer(s);
    let mut changed = keep(&mut s.viewer, wanted, &waker, tx);
    if s.viewer.as_mut().is_some_and(|frame| std::mem::take(&mut frame.escaped)) {
        s.layer = None;
        s.viewer = None;
        changed = true;
    }
    changed
}

/// The screen on show, for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client) {
    let made = |shown: Option<Shown>| {
        let shown = shown?;
        let view = read_view(client, &shown.project_id, &shown.screen_id);
        Some(Box::new(Frame { view: Some(view), ..Frame::new(shown, None) }))
    };
    (s.screen, s.viewer) = (made(in_panel(s)), made(in_layer(s)));
}

/// The second part of `farstep-mac --try-page`: a screen that looks for ways out of its frame, and
/// reads a file.
#[cfg(target_os = "macos")]
pub struct Try(Frame);

#[cfg(target_os = "macos")]
impl Try {
    pub fn new(waker: Option<Waker>) -> std::io::Result<Self> {
        let place = std::env::temp_dir().join(format!("farstep-try-{}.bin", std::process::id()));
        std::fs::write(&place, [0, 1, 254, 255])?;
        let opened = Opened {
            path: "try.bin".into(),
            name: "try.bin".into(),
            size: 4.0,
            content_type: "application/x-try".into(),
            updated_at: 0.0,
            local: Some(place),
        };
        let shown = Shown { project_id: "project".into(), screen_id: "try".into(), opened: Some(opened) };
        let mut frame = Frame::new(shown, waker);
        let html = include_str!("../assets/try-screen.html").into();
        frame.view = Some(Some(Box::new(ScreenView { html, sources: Vec::new(), files: Vec::new() })));
        Ok(Self(frame))
    }

    pub fn slot(&self) -> &NativeView {
        &self.0.slot
    }

    /// What the screen found, once it said so. It can only ask for files, so it asks for one with
    /// that name. An error would not do: WebKit hides its text from us.
    pub fn found(&mut self, tx: &mut Tx) -> Option<Result<(), String>> {
        while let Ok(news) = self.0.inbox.try_recv() {
            if let News::Page(_, message) = &news
                && let Some((_, Some(Op::Read(path)))) = op_of(message)
                && let Some(lost) = path.strip_prefix("found:")
            {
                return Some(if lost.is_empty() { Ok(()) } else { Err(format!("did not hold: {lost}")) });
            }
            self.0.take(news);
        }
        self.0.start();
        self.0.mount(tx);
        if matches!(self.0.view, Some(None)) {
            return Some(Err("its process ended.".into()));
        }
        self.0.fault.clone().map(Err)
    }
}

/// Loads the screens on show again that did not load.
pub fn try_again(s: &mut State) {
    for frame in [&mut s.screen, &mut s.viewer].into_iter().flatten().filter(|frame| matches!(frame.view, Some(None))) {
        frame.view = None;
        frame.load();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_screen_can_only_ask_for_files() {
        let ask = |op: &str, params: Value| op_of(&json!({ "farstep": 1, "id": 7, "op": op, "params": params }));
        assert_eq!(ask("files.read", json!({ "path": "a.glb" })), Some((json!(7), Some(Op::Read("a.glb".into())))));
        for (op, params) in [("files.read", json!({})), ("data.get", json!({ "key": "a" })), ("tools.call", json!({}))]
        {
            assert_eq!(ask(op, params), Some((json!(7), None)));
        }
        assert_eq!(op_of(&json!({ "id": 7, "op": "files.list" })), None);
    }
}
