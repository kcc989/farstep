//! Pages that agents made and put in the project's side panel as tabs (`ArtifactPanel` in the
//! web app's `Artifact.ts`, and `ArtifactBridge.ts`).
//!
//! A page is an artifact: HTML that nobody checked. The web view (`web_view.rs`) loads a page of
//! ours, which frames the artifact with the web app's own sandbox and policy. The artifact can
//! only send messages. This file answers them through the Api, which knows the project and the
//! artifact from here and never from the page. Before the page calls an MCP tool for the first
//! time, the person is asked under the page.

use std::cell::Cell;
use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use rune::{NativeView, Tx, Waker};
use serde_json::{Value, json};

use crate::app::{Route, State, Update, client, now_ms, run_job};
use crate::document::{self, Pane};
use crate::generated::contract::{
    ApiFailure, ArtifactData, ArtifactDataPayload, ArtifactDataReply, ArtifactDataRequest, ArtifactDataRequestV0,
    ArtifactDataRequestV0Op, ArtifactDataRequestV1, ArtifactDataRequestV1Op, ArtifactDataRequestV2,
    ArtifactDataRequestV3, ArtifactDataRequestV3Op, ArtifactDataRequestV4, ArtifactDataRequestV4Op, ArtifactToolGrant,
    ArtifactToolReplyStatus, ArtifactView, CallArtifactTool, CallArtifactToolPayload,
    CommentChangeV3Op as ArtifactDataRequestV2Op, DeleteArtifact, DeleteArtifactPayload, DocumentComment, Entry,
    GetArtifact, GetArtifactPayload, GetProject, GetProjectPayload, Project, ProjectIcon, ProjectScreenTab, ProjectTab,
    SendMessage, SendMessagePayload, SetArtifactTab, SetArtifactTabPayload,
};
use crate::generated::num::Num;
use crate::rpc::{Client, RpcError};

/// The most tabs one project may add (`PROJECT_TAB_LIMIT`).
const TAB_LIMIT: usize = 5;
/// The longest arguments one call may have: the person has to be able to read them.
const ARGS_LIMIT: usize = 100_000;
/// After this many denials of one tool, the page gets no more questions until it is opened again.
const DENIAL_LIMIT: u32 = 3;
/// The longest message a page may send: the person has to be able to read it.
const MESSAGE_LIMIT: usize = 4000;
/// Requests of one page that run at once, and the most that wait.
const AT_ONCE: usize = 6;
const WAITING_LIMIT: usize = 1000;
/// The most characters of a page's fault that are shown and sent.
const FAULT_LIMIT: usize = 300;
/// The longest name of a tab (`PROJECT_TAB_NAME_LIMIT`).
const TAB_NAME_LIMIT: usize = 24;
/// Threads save new versions while the page is open.
const READ_AGAIN_MS: f64 = 60_000.0;

/// The pages of the side panel.
#[derive(Default)]
pub struct Panel {
    /// The artifact on show, or none: then a tab of the app itself is.
    pub open: Option<String>,
    /// The page was opened from the Context tab, so it needs no tab of its own.
    pub listed: bool,
    /// The page beside a chat has the place of all chats.
    pub full: bool,
    /// The passage of the document that the person came for, from a comment in the chat.
    pub sought: Option<Sought>,
    /// The page whose Delete was pressed once; a second press deletes it.
    pub confirm: Option<String>,
    pub frame: Option<Frame>,
    /// The newest artifact card of the chat, once the chat was read.
    seen: Option<Option<String>>,
    /// How many comments the agents of the chat answered.
    answers: usize,
}

/// Some words of the document on show, to go to and to mark.
pub struct Sought {
    pub quote: String,
    pub nth: usize,
    /// The text did not go there yet: the document is read first.
    waits: bool,
}

/// An MCP tool call of the page, or a message it wants to send.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    id: Value,
    pub server: String,
    pub tool: String,
    pub args_json: String,
    /// Set when the page wants to send this to the project chat, not to call a tool.
    pub message: Option<String>,
}

/// What the page asks for.
#[derive(Debug, Clone, PartialEq)]
enum Job {
    Data { id: Value, request: ArtifactDataRequest },
    Tools { id: Value },
    Call { call: Call, grant: ArtifactToolGrant },
}

impl Job {
    /// Changes go one after the other, so the last one the page made is the one that stays.
    fn writes(&self) -> bool {
        matches!(self, Job::Data { request: ArtifactDataRequest::V1(_) | ArtifactDataRequest::V2(_), .. })
    }

    fn id(&self) -> &Value {
        match self {
            Job::Data { id, .. } | Job::Tools { id } => id,
            Job::Call { call, .. } => &call.id,
        }
    }
}

/// Why a request failed, as the page's `error.code` and `error.message`.
#[derive(Debug, Clone, PartialEq)]
pub struct Failure(pub &'static str, pub String);

enum Outcome {
    Value(Value),
    Failed(Failure),
    /// The person has not allowed this page to call the tool.
    Ask,
}

/// What reaches a frame from its web view and from the threads that call the Api. The number is
/// the loading of the page it belongs to.
enum News {
    /// The page, its comments when it is a document, and how many changes of them were made before.
    View(Option<Box<ArtifactView>>, Option<Vec<DocumentComment>>, u64),
    #[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only a web view sends some"))]
    Page(u64, Value),
    /// There is no such artifact any more.
    Deleted,
    Done(u64, Job, Outcome),
    /// The message that asks for a fix was sent, or not.
    Asked(u64, bool),
    /// The process that drew the page ended.
    #[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only a web view sends some"))]
    Gone(u64),
}

/// Whether the agent was asked to correct the page.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Asked {
    #[default]
    No,
    Sent,
    Failed,
}

/// The page on show.
pub struct Frame {
    project_id: String,
    artifact_id: String,
    pub slot: NativeView,
    /// The page as the Api has it. The inner `None`: it could not load.
    pub view: Option<Option<Box<ArtifactView>>>,
    /// It could not load because it is deleted.
    pub gone: bool,
    asked_at: f64,
    /// The theme the panel was drawn in last.
    pub dark: Cell<bool>,
    #[cfg(target_os = "macos")]
    page: Option<(wry::WebView, crate::web_view::Outbox)>,
    /// The version and the theme in the web view, and how many times one was loaded.
    loaded: Option<(f64, bool)>,
    epoch: u64,
    work: Work,
    /// What failed in the page's own code. The text comes from the page.
    pub fault: Option<String>,
    pub asked: Asked,
    /// Esc was pressed in the page. The page can say so by itself: it may only end full screen.
    escaped: bool,
    /// The comments and the edit, when the page is a document.
    pub document: Pane,
    sender: Sender<News>,
    inbox: Receiver<News>,
    waker: Option<Waker>,
}

/// The requests of one loading of the page.
#[derive(Default)]
struct Work {
    waiting: VecDeque<Job>,
    running: usize,
    writing: bool,
    /// The call the person is asked about.
    question: Option<Call>,
    /// The person said yes, and that call runs now.
    granted: bool,
    /// Calls that need a question too, after this one.
    unasked: VecDeque<Call>,
    denials: HashMap<String, u32>,
}

impl Work {
    /// The next job that may start now.
    fn next(&mut self) -> Option<Job> {
        if self.running >= AT_ONCE {
            return None;
        }
        let at = self.waiting.iter().position(|job| !(self.writing && job.writes()))?;
        let job = self.waiting.remove(at)?;
        self.running += 1;
        self.writing |= job.writes();
        Some(job)
    }

    /// Takes the outcome of `job`. The message is the answer for the page, unless the person is
    /// asked first.
    fn done(&mut self, job: Job, outcome: Outcome) -> Option<Value> {
        self.running = self.running.saturating_sub(1);
        if job.writes() {
            self.writing = false;
        }
        if matches!(&job, Job::Call { grant, .. } if *grant != ArtifactToolGrant::None) {
            self.granted = false;
            self.ask_next();
        }
        match (outcome, job) {
            (Outcome::Value(value), job) => Some(reply(job.id(), &value)),
            (Outcome::Failed(failure), job) => Some(refusal(job.id(), &failure)),
            (Outcome::Ask, Job::Call { call, .. }) => {
                if self.denials.get(&name(&call)).is_some_and(|count| *count >= DENIAL_LIMIT) {
                    return Some(refusal(&call.id, &denied(&call)));
                }
                if self.question.is_some() || self.granted {
                    self.unasked.push_back(call);
                } else {
                    self.question = Some(call);
                }
                None
            }
            (Outcome::Ask, job) => Some(refusal(job.id(), &Failure("failed", "The request failed.".into()))),
        }
    }

    /// The person's answer to the question on show.
    fn answer(&mut self, grant: ArtifactToolGrant) -> Option<Value> {
        let call = self.question.take()?;
        if grant != ArtifactToolGrant::None {
            self.granted = true;
            self.waiting.push_front(Job::Call { call, grant });
            return None;
        }
        *self.denials.entry(name(&call)).or_default() += 1;
        self.ask_next();
        Some(refusal(&call.id, &denied(&call)))
    }

    /// The last answer can cover the next call too, so that call is tried again first.
    fn ask_next(&mut self) {
        if let Some(call) = self.unasked.pop_front() {
            self.waiting.push_front(Job::Call { call, grant: ArtifactToolGrant::None });
        }
    }
}

fn name(call: &Call) -> String {
    format!("{}/{}", call.server, call.tool)
}

fn denied(call: &Call) -> Failure {
    if call.message.is_some() {
        return Failure("denied", "The message was not sent.".into());
    }
    Failure("denied", format!("The owner did not allow {}.", name(call)))
}

pub fn reply(id: &Value, value: &Value) -> Value {
    json!({ "farstep": 1, "id": id, "ok": true, "value": value })
}

pub fn refusal(id: &Value, Failure(code, message): &Failure) -> Value {
    json!({ "farstep": 1, "id": id, "ok": false, "code": code, "message": message })
}

/// What the page says of its own failed code (`FaultMessage`).
pub fn fault_of(message: &Value) -> Option<String> {
    let fault = message.get("fault").filter(|_| message.get("farstep") == Some(&json!(1)))?;
    let text = fault.get("text")?.as_str()?;
    (fault.get("kind")?.as_str()? == "script").then(|| text.chars().take(FAULT_LIMIT).collect())
}

/// The page has the focus and passes Esc on (`EscapeMessage`).
pub fn is_escape(message: &Value) -> bool {
    message.get("farstep") == Some(&json!(1)) && message.get("key") == Some(&json!("Escape"))
}

/// What the agent is told of the fault, in the words of the web app.
fn fix_text(artifact_id: &str, version: f64, fault: &str) -> String {
    let fault = fault.replace('\n', " ");
    format!(
        "The artifact \"{artifact_id}\" (version {version}) shows this error when I use it. Please correct it.\n\n    {fault}"
    )
}

/// Reads one message of the page (`answerTo`). Nothing in it is trusted. `None`: it is no request.
fn job_of(message: &Value) -> Option<Result<Job, (Value, Failure)>> {
    let id = message.get("id").filter(|id| id.is_number())?.clone();
    let op = message.get("op")?.as_str()?;
    if message.get("farstep") != Some(&json!(1)) {
        return None;
    }
    let params = message.get("params").cloned().unwrap_or_default();
    let text = |key: &str| params.get(key).and_then(Value::as_str).map(str::to_owned);
    let request = match op {
        "data.get" => text("key")
            .map(|key| ArtifactDataRequest::V0(ArtifactDataRequestV0 { op: ArtifactDataRequestV0Op::Get, key })),
        "data.set" => text("key").zip(text("json")).map(|(key, json)| {
            ArtifactDataRequest::V1(ArtifactDataRequestV1 { op: ArtifactDataRequestV1Op::Set, key, json })
        }),
        "data.delete" => text("key")
            .map(|key| ArtifactDataRequest::V2(ArtifactDataRequestV2 { op: ArtifactDataRequestV2Op::Delete, key })),
        "data.list" => Some(ArtifactDataRequest::V3(ArtifactDataRequestV3 {
            op: ArtifactDataRequestV3Op::List,
            prefix: text("prefix").unwrap_or_default(),
            after: text("after").unwrap_or_default(),
            limit: Num(params.get("limit").and_then(Value::as_f64).unwrap_or_default()),
        })),
        "project.get" => Some(ArtifactDataRequest::V4(ArtifactDataRequestV4 { op: ArtifactDataRequestV4Op::Project })),
        "project.send" => {
            let message = text("text").map(|text| text.trim().to_owned());
            // JavaScript counts a text in UTF-16 units.
            let fits = |text: &String| !text.is_empty() && text.encode_utf16().count() <= MESSAGE_LIMIT;
            let Some(message) = message.filter(fits) else {
                let why = format!("A message has 1 to {MESSAGE_LIMIT} characters.");
                return Some(Err((id, Failure("invalid", why))));
            };
            let call =
                Call { id, server: String::new(), tool: op.into(), args_json: String::new(), message: Some(message) };
            return Some(Ok(Job::Call { call, grant: ArtifactToolGrant::None }));
        }
        "tools.list" => return Some(Ok(Job::Tools { id })),
        "tools.call" => {
            let (Some(server), Some(tool), Some(args_json)) = (text("server"), text("tool"), text("argsJson")) else {
                return Some(Err((id, Failure("invalid", "The arguments are not right.".into()))));
            };
            if args_json.len() > ARGS_LIMIT {
                let long = format!("The arguments are longer than {ARGS_LIMIT} characters.");
                return Some(Err((id, Failure("invalid", long))));
            }
            let call = Call { id, server, tool, args_json, message: None };
            return Some(Ok(Job::Call { call, grant: ArtifactToolGrant::None }));
        }
        _ => return Some(Err((id, Failure("invalid", format!("Farstep has no {op}."))))),
    };
    Some(match request {
        Some(request) => Ok(Job::Data { id, request }),
        None => Err((id, Failure("invalid", "The arguments are not right.".into()))),
    })
}

/// Asks the Api. Blocking: runs off the UI thread.
fn run(client: &Client, project_id: String, artifact_id: String, job: &Job) -> Outcome {
    let unreachable = || Outcome::Failed(Failure("failed", "Farstep could not be reached.".into()));
    let read = |json: &str| match serde_json::from_str(json) {
        Ok(value) => Outcome::Value(value),
        Err(_) => Outcome::Failed(Failure("failed", "The answer could not be read.".into())),
    };
    match job {
        Job::Data { request, .. } => {
            let payload = ArtifactDataPayload { project_id, artifact_id, request: request.clone() };
            match client.call::<ArtifactData>(&payload) {
                Ok(ArtifactDataReply::V0(done)) => read(&done.json),
                Ok(ArtifactDataReply::V1(refused)) => Outcome::Failed(Failure("refused", refused.message)),
                Err(_) => unreachable(),
            }
        }
        Job::Tools { .. } => {
            match client.call::<GetArtifact>(&GetArtifactPayload { project_id, artifact_id, version: None }) {
                Ok(view) => Outcome::Value(
                    view.tools
                        .iter()
                        .map(|tool| json!({ "server": tool.server, "tool": tool.tool, "state": tool.state }))
                        .collect(),
                ),
                Err(_) => unreachable(),
            }
        }
        Job::Call { call: Call { message: Some(text), .. }, grant } => {
            if *grant == ArtifactToolGrant::None {
                return Outcome::Ask;
            }
            let sent = client
                .call::<GetProject>(&GetProjectPayload { project_id })
                .is_ok_and(|project| crate::app::send_as_person(client, project.orchestrator_id, text.clone()));
            if sent { Outcome::Value(json!({ "sent": true })) } else { unreachable() }
        }
        Job::Call { call, grant } => {
            let payload = CallArtifactToolPayload {
                project_id,
                artifact_id,
                server: call.server.clone(),
                tool: call.tool.clone(),
                args_json: call.args_json.clone(),
                grant: *grant,
            };
            match client.call::<CallArtifactTool>(&payload) {
                Ok(done) => match done.status {
                    ArtifactToolReplyStatus::Done => read(&done.result_json),
                    ArtifactToolReplyStatus::Ask if *grant == ArtifactToolGrant::None => Outcome::Ask,
                    _ => Outcome::Failed(Failure("refused", done.message)),
                },
                Err(_) => unreachable(),
            }
        }
    }
}

pub fn tell<T>(sender: &Sender<T>, waker: Option<&Waker>, news: T) {
    if sender.send(news).is_ok()
        && let Some(wake) = waker
    {
        wake();
    }
}

fn read_page(client: &Client, project_id: &str, artifact_id: &str) -> Result<Box<ArtifactView>, RpcError> {
    let payload =
        GetArtifactPayload { project_id: project_id.to_owned(), artifact_id: artifact_id.to_owned(), version: None };
    client.call::<GetArtifact>(&payload).map(Box::new)
}

fn comments_of(client: &Client, view: &ArtifactView) -> Option<Vec<DocumentComment>> {
    document::text_of(view)?;
    document::read_comments(client, &view.summary.project_id, &view.summary.id)
}

impl Frame {
    fn new(project_id: String, artifact_id: String, waker: Option<Waker>) -> Self {
        let (sender, inbox) = channel();
        Self {
            project_id,
            artifact_id,
            slot: NativeView::new(),
            view: None,
            gone: false,
            asked_at: 0.0,
            dark: Cell::new(false),
            #[cfg(target_os = "macos")]
            page: None,
            loaded: None,
            epoch: 0,
            work: Work::default(),
            fault: None,
            asked: Asked::No,
            escaped: false,
            document: Pane::default(),
            sender,
            inbox,
            waker,
        }
    }

    /// The call the person is asked about.
    pub fn question(&self) -> Option<&Call> {
        self.work.question.as_ref()
    }

    fn load(&mut self) {
        self.asked_at = now_ms();
        let (sender, waker) = (self.sender.clone(), self.waker.clone());
        let (project_id, artifact_id) = (self.project_id.clone(), self.artifact_id.clone());
        let changes = self.document.changes;
        crate::config::spawn(move || {
            let client = client();
            let view = match read_page(&client, &project_id, &artifact_id) {
                Err(RpcError::Api(ApiFailure::NotFound { .. })) => return tell(&sender, waker.as_ref(), News::Deleted),
                read => read.ok(),
            };
            let comments = view.as_ref().and_then(|view| comments_of(&client, view));
            tell(&sender, waker.as_ref(), News::View(view, comments, changes));
        });
    }

    fn post(&self, message: &Value) {
        #[cfg(target_os = "macos")]
        if let Some((_, outbox)) = &self.page {
            outbox.put(message);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = message;
    }

    /// Reads what arrived, and starts what waits. `true`: the panel changed.
    fn read(&mut self) -> bool {
        let mut changed = false;
        while let Ok(news) = self.inbox.try_recv() {
            match news {
                // A page that is on show stays when the Api can't be reached.
                News::Deleted => {
                    self.view = Some(None);
                    self.gone = true;
                    changed = true;
                }
                News::View(None, ..) if matches!(self.view, Some(Some(_))) => {}
                News::View(view, comments, changes) => {
                    // What was read before a change of the person is old.
                    if changes == self.document.changes {
                        self.document.comments = comments.or(self.document.comments.take());
                        self.view = Some(view);
                    } else {
                        self.asked_at = 0.0;
                    }
                    if let Some(Some(view)) = &self.view {
                        self.document.show(view);
                    }
                    changed = true;
                }
                News::Page(epoch, message) if epoch == self.epoch => match job_of(&message) {
                    Some(Ok(job)) if self.work.waiting.len() < WAITING_LIMIT => self.work.waiting.push_back(job),
                    Some(Ok(job)) => {
                        self.post(&refusal(job.id(), &Failure("refused", "Too many requests at once.".into())));
                    }
                    Some(Err((id, failure))) => self.post(&refusal(&id, &failure)),
                    None => {
                        self.escaped |= is_escape(&message);
                        if let Some(fault) = fault_of(&message).filter(|_| self.fault.is_none()) {
                            self.fault = Some(fault);
                            changed = true;
                        }
                    }
                },
                News::Asked(epoch, sent) if epoch == self.epoch => {
                    self.asked = if sent { Asked::Sent } else { Asked::Failed };
                    changed = true;
                }
                News::Done(epoch, job, outcome) if epoch == self.epoch => {
                    let had = self.work.question.is_some();
                    if let Some(message) = self.work.done(job, outcome) {
                        self.post(&message);
                    }
                    changed |= had != self.work.question.is_some();
                }
                News::Gone(epoch) if epoch == self.epoch => {
                    #[cfg(target_os = "macos")]
                    {
                        self.page = None;
                    }
                    self.view = Some(None);
                    changed = true;
                }
                News::Page(..) | News::Done(..) | News::Asked(..) | News::Gone(_) => {}
            }
        }
        while let Some(job) = self.work.next() {
            let (sender, waker, epoch) = (self.sender.clone(), self.waker.clone(), self.epoch);
            let (project_id, artifact_id) = (self.project_id.clone(), self.artifact_id.clone());
            crate::config::spawn(move || {
                let outcome = run(&client(), project_id, artifact_id, &job);
                tell(&sender, waker.as_ref(), News::Done(epoch, job, outcome));
            });
        }
        changed
    }

    /// Makes the web view once the page has loaded and its place is in a window, and again for a
    /// new version or another theme.
    fn mount(&mut self, tx: &mut Tx) {
        let Some(Some(view)) = &self.view else { return };
        if document::text_of(view).is_some() {
            self.document.keep_sometimes(view, tx);
            return;
        }
        let wanted = (view.current.version.0, self.dark.get());
        if self.loaded == Some(wanted) {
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
            self.work = Work::default();
            self.fault = None;
            self.asked = Asked::No;
            let theme = if wanted.1 { "dark" } else { "light" };
            let site = site(&json!({ "html": view.current.html, "theme": theme }));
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
                    eprintln!("Farstep: no web view for a page: {error}");
                    self.view = Some(None);
                    tx.wake_after(Duration::ZERO);
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (&tx, Duration::ZERO, self.epoch);
        self.loaded = Some(wanted);
    }
}

/// The page of ours at the top of the web view. Its script (`scripts/native/artifact-host.ts`)
/// frames the artifact.
#[cfg(target_os = "macos")]
const HOST_HTML: &str = r#"<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style>
</head><body><script src="/host.js"></script></body></html>"#;

/// What the page of ours loads. `page` is what `artifact-host.ts` reads.
#[cfg(target_os = "macos")]
pub fn site(page: &Value) -> crate::web_view::Site {
    crate::web_view::Site {
        host: HOST_HTML.into(),
        files: vec![
            ("/page", "application/json", page.to_string()),
            ("/host.js", "text/javascript", crate::generated::artifact::ARTIFACT_HOST_JS.into()),
        ],
        proxy: None,
        frames: Vec::new(),
    }
}

/* ---------- The tabs ---------- */

/// The project on show, as the sidebar's list has it: that list is read again all the time.
pub fn project(s: &State) -> Option<&Project> {
    let project = s.data.project.as_ref()?;
    Some(s.data.projects.iter().find(|known| known.id == project.id).unwrap_or(project))
}

/// The pages that have a tab, in their order.
pub fn tabs(s: &State) -> &[ProjectTab] {
    project(s).and_then(|project| project.tabs.as_ref()?.as_deref()).unwrap_or(&[])
}

pub fn tab_of<'a>(s: &'a State, artifact_id: &str) -> Option<&'a ProjectTab> {
    tabs(s).iter().find(|tab| tab.artifact_id == artifact_id)
}

/// The artifact on show. A page whose tab is gone gives its place to the app's own tabs.
pub fn on_show(s: &State) -> Option<&str> {
    s.page.open.as_deref().filter(|id| s.page.listed || tab_of(s, id).is_some())
}

/// The mark of the passage that the person came for.
pub const SOUGHT_KEY: &str = "doc-sought";

/// Shows a page from the list in the Context tab, which stays open behind it, or from a card in a
/// chat. The diff gives it its place, and so does a thread beside the project's chat.
pub fn show_listed(s: &mut State, artifact_id: String) {
    crate::beside::close(s);
    crate::review::close(s);
    s.page.open = Some(artifact_id);
    s.page.listed = true;
    s.page.full = false;
    s.page.sought = None;
    s.page.confirm = None;
    s.panel_hidden = false;
}

/// Shows a document at one of its passages.
pub fn show_passage(s: &mut State, artifact_id: String, quote: String, nth: usize) {
    show_listed(s, artifact_id);
    s.page.sought = Some(Sought { quote, nth, waits: true });
}

/// The page that has the place of all chats. The diff, the browser and the side chat stand over it.
pub fn in_full(s: &State) -> Option<&str> {
    s.page.open.as_deref().filter(|_| s.page.full && s.review.is_none() && s.browser.is_none() && s.side_chat.is_none())
}

pub fn toggle_full(s: &mut State, tx: &mut Tx) {
    s.page.full = !s.page.full;
    // A message box that is no longer on show must not take what the person types.
    tx.blur();
}

/// Shows the chats again, whichever side the page belongs to. `true`: a page had their place.
pub fn leave_full(s: &mut State) -> bool {
    let mut left = false;
    for right in [false, true] {
        let side = s.side(right);
        left |= in_full(side).is_some();
        side.page.full = false;
    }
    left
}

/// Reads the page on show again.
pub fn read_again(s: &mut State) {
    if let Some(frame) = &mut s.page.frame {
        frame.load();
    }
}

/// Goes back from a page to the list it was opened from.
pub fn close(s: &mut State) {
    s.page.open = None;
    s.page.listed = false;
    s.page.full = false;
    s.page.sought = None;
    s.page.confirm = None;
}

/// Asks the thread that made the page to correct it.
pub fn ask_for_fix(s: &mut State) {
    let Some(frame) = &mut s.page.frame else { return };
    let (Some(Some(view)), Some(fault)) = (&frame.view, &frame.fault) else { return };
    let text = fix_text(&frame.artifact_id, view.current.version.0, fault);
    let thread_id = view.current.thread_id.clone();
    let (sender, waker, epoch) = (frame.sender.clone(), frame.waker.clone(), frame.epoch);
    frame.asked = Asked::Sent;
    crate::config::spawn(move || {
        let sent = crate::once::once(&(&thread_id, &text), |request_id| {
            let message = crate::app::message(thread_id.clone(), text.clone(), None);
            client().call::<SendMessage>(&SendMessagePayload { request_id, ..message })
        });
        let sent = sent.is_ok();
        tell(&sender, waker.as_ref(), News::Asked(epoch, sent));
    });
}

/// Closes the bar that shows the fault.
pub fn ignore_fault(s: &mut State) {
    if let Some(frame) = &mut s.page.frame {
        frame.fault = None;
        frame.asked = Asked::No;
    }
}

/// The name a page's tab gets from its title (`tabNameOf`).
pub fn tab_name(title: &str) -> String {
    let words = title.split_whitespace().collect::<Vec<_>>().join(" ");
    words.chars().take(TAB_NAME_LIMIT).collect::<String>().trim().to_owned()
}

/// Shows a page's tab.
pub fn show(s: &mut State, artifact_id: String) {
    s.panel_hidden = false;
    s.context.open = false;
    s.issues.open = false;
    s.workflows.open = false;
    s.page.open = Some(artifact_id);
    s.page.listed = false;
    s.page.sought = None;
    s.page.confirm = None;
}

/// `show` for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client, artifact_id: &str, fault: Option<&str>) {
    show(s, artifact_id.to_owned());
    // The sample page has a tab only in some scenes.
    s.page.listed = true;
    let Some(project_id) = s.route.project_id().map(str::to_owned) else { return };
    let mut frame = Frame::new(project_id.clone(), artifact_id.to_owned(), None);
    let view = read_page(client, &project_id, artifact_id);
    frame.gone = matches!(view, Err(RpcError::Api(ApiFailure::NotFound { .. })));
    let view = view.ok();
    frame.document.comments = view.as_ref().and_then(|view| comments_of(client, view));
    if let Some(view) = &view {
        frame.document.show(view);
    }
    frame.view = Some(view);
    frame.fault = fault.map(str::to_owned);
    s.page.frame = Some(frame);
}

/// Loads the artifact on show again after it did not load.
pub fn try_again(s: &mut State) {
    if let Some(frame) = &mut s.page.frame {
        frame.view = None;
        frame.load();
    }
}

/// Gives a page a tab, or takes it away (`SetArtifactTab`).
pub fn set_tab(s: &mut State, artifact_id: String, tab: Option<(String, ProjectIcon)>) {
    let Some(project_id) = s.route.project_id().map(str::to_owned) else { return };
    if tab.is_some() && tabs(s).len() >= TAB_LIMIT && tab_of(s, &artifact_id).is_none() {
        s.send_error = Some(format!("The side panel already has {TAB_LIMIT} added tabs. Remove one first."));
        return;
    }
    s.send_error = None;
    let payload =
        SetArtifactTabPayload { project_id, artifact_id, tab: tab.map(|(name, icon)| ProjectScreenTab { name, icon }) };
    run_job(s, move |client| Update::Tabs(client.call::<SetArtifactTab>(&payload).map(Box::new).map_err(|_| ())));
}

/// Applies the project after a change of its tabs.
pub fn take(s: &mut State, result: Result<Box<Project>, ()>) {
    let Ok(now) = result else {
        s.send_error = Some("Could not change the tab. Try again.".into());
        return;
    };
    let shown = s.data.project.as_mut().into_iter().chain(s.data.projects.iter_mut());
    for project in shown.filter(|project| project.id == now.id) {
        project.tabs = now.tabs.clone();
        project.screens = now.screens.clone();
    }
}

/// The first press asks, the second deletes the page with its versions and its data (`DeleteArtifact`).
pub fn delete(s: &mut State, artifact_id: String) {
    if s.page.confirm.as_ref() != Some(&artifact_id) {
        s.page.confirm = Some(artifact_id);
        return;
    }
    s.page.confirm = None;
    let Some(project_id) = s.route.project_id().map(str::to_owned) else { return };
    s.send_error = None;
    let payload = DeleteArtifactPayload { project_id, artifact_id };
    run_job(s, move |client| {
        let done = client.call::<DeleteArtifact>(&payload).map_err(|_| ());
        Update::PageDeleted(payload.artifact_id, done)
    });
}

/// Takes a deleted page off the screen, with its tab.
pub fn deleted(s: &mut State, artifact_id: &str, result: Result<(), ()>) {
    if result.is_err() {
        s.send_error = Some("It was not deleted. Try again.".into());
        return;
    }
    s.context.pages.retain(|page| page.id != artifact_id);
    for project in s.data.project.as_mut().into_iter().chain(s.data.projects.iter_mut()) {
        if let Some(Some(tabs)) = &mut project.tabs {
            tabs.retain(|tab| tab.artifact_id != artifact_id);
        }
    }
    if s.page.open.as_deref() == Some(artifact_id) {
        // An edit that is not saved goes with its document.
        s.page.frame = None;
        close(s);
    }
}

/// The person's answer to the question under the page.
pub fn answer(s: &mut State, grant: ArtifactToolGrant) {
    let Some(frame) = &mut s.page.frame else { return };
    if let Some(message) = frame.work.answer(grant) {
        frame.post(&message);
    }
}

/// Keeps the frame of the page on show, and moves it on.
pub fn track(s: &mut State, tx: &mut Tx) -> bool {
    // A headless picture has no window.
    let Some(waker) = s.live.waker() else { return false };
    if s.read && matches!(s.route, Route::Project(_) | Route::Thread(..)) {
        see_cards(s);
    }
    let there = match s.route {
        Route::Project(_) if crate::app::conversation_on_show(s).is_some() => true,
        // The project chat has no side panel while a thread stands beside it.
        Route::Project(_) => s.beside.is_none() && !s.panel_hidden,
        // The diff takes the same place.
        Route::Thread(..) => s.review.is_none(),
        _ => false,
    };
    let wanted = on_show(s).filter(|_| there).map(str::to_owned).zip(s.route.project_id());
    let Some((artifact_id, project_id)) = wanted else {
        document::keep(s);
        s.page.frame = None;
        return false;
    };
    let project_id = project_id.to_owned();
    if s.page.frame.as_ref().is_none_or(|on| on.artifact_id != artifact_id || on.project_id != project_id) {
        document::keep(s);
        s.page.frame = Some(Frame::new(project_id, artifact_id, Some(waker)));
    }
    let Some(frame) = &mut s.page.frame else { return false };
    if now_ms() - frame.asked_at > READ_AGAIN_MS {
        frame.load();
    }
    let changed = frame.read();
    frame.mount(tx);
    let is_read = frame.document.edit.is_some();
    let leaves = std::mem::take(&mut frame.escaped) && s.page.full;
    s.page.full &= !leaves;
    let goes = is_read && s.page.sought.as_mut().is_some_and(|sought| std::mem::take(&mut sought.waits));
    if goes {
        tx.instant();
        tx.scroll_center(s.at(SOUGHT_KEY));
    }
    changed || leaves || goes
}

/// How many comments on documents the agents of the chat answered (`dataChanges`).
fn answered_comments(entries: &[Entry]) -> usize {
    let calls = entries.iter().filter_map(|entry| match entry {
        Entry::ToolCall { call_id, name, .. } if name == "mcp__artifacts__comment_reply" => Some(call_id),
        _ => None,
    });
    let has_result =
        |id: &&String| entries.iter().any(|entry| matches!(entry, Entry::ToolResult { call_id, .. } if call_id == *id));
    calls.filter(has_result).count()
}

/// A new card says that a thread just saved a page or changed a tab: read both again.
fn see_cards(s: &mut State) {
    let newest = s.data.entries.iter().rev().find_map(|entry| match entry {
        Entry::Artifact { id, .. } => Some(id.clone()),
        _ => None,
    });
    let first = s.page.seen.is_none();
    let answers = answered_comments(&s.data.entries);
    let has_answer = std::mem::replace(&mut s.page.answers, answers) != answers && !first;
    if s.page.seen.as_ref() == Some(&newest) {
        if has_answer {
            read_again(s);
        }
        return;
    }
    s.page.seen = Some(newest);
    if first {
        return;
    }
    if let Some(frame) = &mut s.page.frame {
        frame.load();
    }
    if s.context.open {
        crate::context::load_pages(s);
    }
    if let Some(project_id) = s.route.project_id().map(str::to_owned) {
        run_job(s, move |client| {
            Update::Tabs(client.call::<GetProject>(&GetProjectPayload { project_id }).map(Box::new).map_err(|_| ()))
        });
    }
}

/// `farstep-mac --try-page`: opens a window with a page that looks for ways out of its frame, then a
/// screen of an extension that does, and ends well when they get their answers and there are none. The macOS job runs it on each build, as
/// nothing on Linux has this web view.
#[cfg(target_os = "macos")]
pub fn try_page() {
    use rune::{AppSpec, El, el};

    use crate::generated::contract::{ArtifactSummary, ArtifactVersion};

    struct Try {
        frame: Option<Frame>,
        /// The page held, and this is next.
        screen: Option<crate::screen::Try>,
        waker: Option<Waker>,
        until: std::time::Instant,
    }

    fn probe() -> ArtifactView {
        let (artifact_id, title, thread_id) = ("try".to_owned(), "Try".to_owned(), "thread".to_owned());
        ArtifactView {
            summary: ArtifactSummary {
                id: artifact_id.clone(),
                project_id: "project".into(),
                title: title.clone(),
                format: None,
                tools: None,
                version: Num(1.0),
                thread_id: thread_id.clone(),
                created_at: Num(0.0),
                updated_at: Num(0.0),
            },
            current: ArtifactVersion {
                artifact_id,
                version: Num(1.0),
                title,
                html: include_str!("../assets/try-page.html").into(),
                markdown: None,
                edited: None,
                thread_id,
                at: Num(0.0),
            },
            versions: vec![Num(1.0)],
            tools: Vec::new(),
        }
    }

    fn view(s: &Try, _: &mut rune::Cx<Try>) -> El {
        let page = s.frame.as_ref().map(|frame| &frame.slot);
        let slot = s.screen.as_ref().map(crate::screen::Try::slot).or(page);
        el().w_full().children(slot.map(|slot| el().size(480.0, 400.0).native_view(slot)))
    }

    fn poll(s: &mut Try, _: f64, tx: &mut Tx) -> bool {
        if s.until < std::time::Instant::now() {
            eprintln!("The page did not report in time.");
            std::process::exit(1);
        }
        tx.wake_after(Duration::from_millis(100));
        let waker = s.waker.clone();
        if let Some(screen) = &mut s.screen {
            match screen.found(tx) {
                None => return false,
                Some(Ok(())) => {
                    println!("The screen held.");
                    std::process::exit(0);
                }
                Some(Err(why)) => {
                    eprintln!("The screen: {why}");
                    std::process::exit(1);
                }
            }
        }
        let mut page_held = false;
        let frame = s.frame.get_or_insert_with(|| {
            let mut frame = Frame::new("project".into(), "try".into(), waker);
            frame.view = Some(Some(Box::new(probe())));
            frame.dark.set(true);
            frame
        });
        frame.mount(tx);
        // Stands in for the Api: one value to read, and the report.
        while let Ok(news) = frame.inbox.try_recv() {
            match news {
                // The probe breaks rules on purpose, and says so.
                News::Page(_, message) if message.get("fault").is_some() => {}
                News::Page(_, message) => match job_of(&message) {
                    Some(Ok(Job::Data { id, request: ArtifactDataRequest::V0(get) })) if get.key == "hello" => {
                        frame.post(&reply(&id, &json!("hi")));
                    }
                    Some(Ok(Job::Data { request: ArtifactDataRequest::V1(set), .. })) if set.key == "report" => {
                        println!("{}", set.json);
                        let held = serde_json::from_str::<serde_json::Map<String, Value>>(&set.json)
                            .is_ok_and(|found| !found.is_empty() && found.values().all(|value| value == &json!(true)));
                        if !held {
                            std::process::exit(1);
                        }
                        page_held = true;
                    }
                    other => {
                        eprintln!("The page got through: {other:?}");
                        std::process::exit(1);
                    }
                },
                _ => {
                    eprintln!("The page's process ended.");
                    std::process::exit(1);
                }
            }
        }
        if page_held {
            s.frame = None;
            s.screen = match crate::screen::Try::new(s.waker.clone()) {
                Ok(screen) => Some(screen),
                Err(error) => {
                    eprintln!("No file for the screen: {error}");
                    std::process::exit(1);
                }
            };
        }
        page_held
    }

    fn start() -> Try {
        Try { frame: None, screen: None, waker: None, until: std::time::Instant::now() + Duration::from_secs(60) }
    }

    rune::App::new(AppSpec {
        setup: Some(|s: &mut Try, waker| s.waker = Some(waker)),
        poll: Some(poll),
        ..AppSpec::new("Farstep", (640.0, 480.0), start, view)
    })
    .run();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(op: &str, params: &Value) -> Option<Result<Job, (Value, Failure)>> {
        job_of(&json!({ "farstep": 1, "id": 7, "op": op, "params": params }))
    }

    fn call(id: u32) -> Job {
        match ask("tools.call", &json!({ "server": "crm", "tool": "add", "argsJson": "{}" })) {
            Some(Ok(Job::Call { call, grant })) => Job::Call { call: Call { id: json!(id), ..call }, grant },
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_message_becomes_the_same_request_as_on_the_web() {
        let sent = |op: &str, params: Value| match ask(op, &params) {
            Some(Ok(Job::Data { request, .. })) => serde_json::to_value(request).unwrap(),
            other => panic!("{other:?}"),
        };
        assert_eq!(sent("project.get", json!({})), json!({ "op": "project" }));
        assert_eq!(
            sent("data.set", json!({ "key": "a", "json": "1", "projectId": "other" })),
            json!({ "op": "set", "key": "a", "json": "1" })
        );
        assert_eq!(sent("data.list", json!({ "after": null }))["after"], "");
        assert!(matches!(ask("data.get", &json!({})), Some(Err((_, Failure("invalid", _))))));
        assert!(matches!(ask("files.read", &json!({})), Some(Err((_, Failure("invalid", _))))));
        assert_eq!(job_of(&json!({ "id": 1, "op": "data.get", "params": {} })), None);
        assert_eq!(job_of(&json!("hello")), None);
    }

    #[test]
    fn a_page_tells_of_its_own_failed_code_only() {
        let fault = |kind: &str| json!({ "farstep": 1, "fault": { "kind": kind, "text": "x".repeat(400) } });
        assert_eq!(fault_of(&fault("script")).unwrap().len(), FAULT_LIMIT);
        assert_eq!(fault_of(&fault("load")), None);
        assert_eq!(fault_of(&json!({ "fault": { "kind": "script", "text": "x" } })), None);
        assert_eq!(job_of(&fault("script")), None);
        assert_eq!(
            fix_text("books", 2.0, "a\nb"),
            "The artifact \"books\" (version 2) shows this error when I use it. Please correct it.\n\n    a b"
        );
        assert_eq!(tab_name("  Export timing   after the fix "), "Export timing after the");
    }

    #[test]
    fn changes_wait_for_each_other_and_reads_do_not() {
        let mut work = Work::default();
        for op in ["data.set", "data.set", "data.get"] {
            work.waiting.push_back(ask(op, &json!({ "key": "a", "json": "1" })).unwrap().unwrap());
        }
        let first = work.next().unwrap();
        assert!(first.writes() && !work.next().unwrap().writes());
        assert_eq!(work.next(), None);
        assert_eq!(work.done(first, Outcome::Value(Value::Null)).unwrap()["ok"], true);
        assert!(work.next().unwrap().writes());
    }

    #[test]
    fn the_person_is_asked_one_question_at_a_time() {
        let mut work = Work::default();
        assert_eq!(work.done(call(1), Outcome::Ask), None);
        assert_eq!(work.done(call(2), Outcome::Ask), None);
        assert_eq!(work.question.as_ref().unwrap().id, 1);
        assert_eq!(work.next(), None);

        // Yes runs the call with the grant. Then the second call is tried again.
        assert_eq!(work.answer(ArtifactToolGrant::Always), None);
        let granted = work.next().unwrap();
        assert!(matches!(&granted, Job::Call { grant: ArtifactToolGrant::Always, .. }));
        assert_eq!(work.next(), None);
        assert_eq!(work.done(granted, Outcome::Value(json!({}))).unwrap()["id"], 1);
        assert_eq!(work.next().unwrap(), call(2));

        // After three denials the page can't ask for this tool again.
        for id in 3..6 {
            assert_eq!(work.done(call(id), Outcome::Ask), None);
            assert_eq!(work.answer(ArtifactToolGrant::None).unwrap()["code"], "denied");
        }
        assert_eq!(work.done(call(6), Outcome::Ask).unwrap()["code"], "denied");
        assert_eq!(work.question, None);
    }

    #[test]
    fn a_message_of_the_page_is_shown_before_it_is_sent() {
        let Some(Ok(job)) = ask("project.send", &json!({ "text": " Start #12 " })) else { panic!() };
        let client = client();
        assert!(matches!(run(&client, "p".into(), "a".into(), &job), Outcome::Ask));
        let mut work = Work::default();
        assert_eq!(work.done(job, Outcome::Ask), None);
        assert_eq!(work.question.as_ref().unwrap().message.as_deref(), Some("Start #12"));
        assert_eq!(work.answer(ArtifactToolGrant::None).unwrap()["message"], "The message was not sent.");
        for text in [json!(" "), json!("a".repeat(MESSAGE_LIMIT + 1)), json!(3)] {
            assert!(matches!(ask("project.send", &json!({ "text": text })), Some(Err((_, Failure("invalid", _))))));
        }
    }
}
