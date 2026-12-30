//! MCP Apps: pages that an MCP server sends with a tool result, shown in the transcript
//! (`McpAppFrame` in the web app's `McpThread.ts`).
//!
//! The pages come from other people's servers, so each one runs behind the same walls as on the
//! web. A web view of its own loads a small page of ours, which frames the sandbox proxy (the
//! page the Api serves to the web app), which frames the App with no origin and the Content
//! Security Policy its server declared. The App can only send JSON-RPC messages, which `answer`
//! reads here. The web view itself (`web_view.rs`) refuses windows, downloads and navigation.

use std::cell::Cell;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use rune::{NativeView, Tx, Waker};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::app::State;
use crate::generated::contract::{
    GetMcpApp, GetMcpAppPayload, McpAppRequest, McpAppRequestPayload, McpAppRequestPayloadMethod, McpAppView,
    SendMcpAppMessage, SendMcpAppMessagePayload,
};

/// The tallest an App can make itself (`MAX_APP_HEIGHT`).
const MAX_HEIGHT: f64 = 720.0;
/// The height of an App that has not said its own (`.mcp-app-frame`).
const FIRST_HEIGHT: f32 = 240.0;

/// The longest message an App may send: the person has to be able to read it (`MCP_APP_MESSAGE_LIMIT`).
const MESSAGE_LIMIT: usize = 4000;
/// After this many cancels, the App gets no more questions until it is opened again.
const DENIAL_LIMIT: u32 = 3;

/// What our page says around each message of the App.
#[derive(Debug, Deserialize)]
struct Envelope {
    /// The person clicked or typed in the App a moment ago.
    active: bool,
    locale: String,
    message: Value,
}

/// What reaches a frame from its web view and from the threads that call the Api.
#[cfg_attr(not(target_os = "macos"), expect(dead_code, reason = "only a web view sends some"))]
enum News {
    View(Option<Box<McpAppView>>),
    Page(Envelope),
    /// The result for the App's request with this id, or none came.
    Answer(Value, Option<Value>),
    /// The process that drew the page ended.
    Gone,
}

/// What the App's message asks of the host.
#[derive(Debug, PartialEq)]
enum Act {
    Post(Value),
    Call {
        id: Value,
        method: McpAppRequestPayloadMethod,
        params: Value,
    },
    Open(String),
    /// The App wants to send this message. The person reads it first.
    Ask {
        id: Value,
        text: String,
    },
    Height(f32),
}

/// A message that the App wants to send.
#[derive(Debug, PartialEq)]
pub struct Question {
    id: Value,
    pub text: String,
}

/// One App on show.
pub struct Frame {
    thread_id: String,
    app_id: String,
    pub slot: NativeView,
    /// The App as the Api has it. The inner `None`: it could not load.
    pub view: Option<Option<Box<McpAppView>>>,
    pub height: f32,
    /// The message that the person is asked about.
    pub question: Option<Question>,
    denials: u32,
    /// The theme the card was drawn in last.
    pub dark: Cell<bool>,
    #[cfg(target_os = "macos")]
    page: Option<(wry::WebView, crate::web_view::Outbox)>,
    sender: Sender<News>,
    inbox: Receiver<News>,
    waker: Option<Waker>,
}

impl Frame {
    pub fn new(thread_id: String, app_id: String, waker: Option<Waker>) -> Self {
        let (sender, inbox) = channel();
        Self {
            thread_id,
            app_id,
            slot: NativeView::new(),
            view: None,
            height: FIRST_HEIGHT,
            question: None,
            denials: 0,
            dark: Cell::new(false),
            #[cfg(target_os = "macos")]
            page: None,
            sender,
            inbox,
            waker,
        }
    }

    /// Runs `job` off the UI thread. Its news is dropped if the frame is gone by then.
    fn spawn(&self, job: impl FnOnce() -> News + Send + 'static) {
        let (sender, waker) = (self.sender.clone(), self.waker.clone());
        crate::config::spawn(move || tell(&sender, waker.as_ref(), job()));
    }

    fn load(&self) {
        let payload = GetMcpAppPayload { thread_id: self.thread_id.clone(), app_id: self.app_id.clone() };
        self.spawn(move || News::View(crate::app::client().call::<GetMcpApp>(&payload).ok().map(Box::new)));
    }

    fn post(&self, message: &Value) {
        #[cfg(target_os = "macos")]
        if let Some((_, outbox)) = &self.page {
            outbox.put(message);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = message;
    }

    /// Reads what arrived, and does what needs no more than the frame. The rest goes back to
    /// the caller. `true`: the card changed.
    fn read(&mut self) -> (Vec<Act>, bool) {
        let (mut rest, mut changed) = (Vec::new(), false);
        while let Ok(news) = self.inbox.try_recv() {
            match news {
                News::View(view) => {
                    self.view = Some(view);
                    changed = true;
                }
                News::Gone => {
                    #[cfg(target_os = "macos")]
                    {
                        self.page = None;
                    }
                    self.view = Some(None);
                    self.question = None;
                    changed = true;
                }
                News::Answer(id, Some(result)) => self.post(&reply(&id, &result)),
                News::Answer(id, None) => self.post(&refusal(&id, -32603, "The request failed.")),
                News::Page(envelope) => {
                    let Some(Some(view)) = &self.view else { continue };
                    for act in answer(view, self.dark.get(), &envelope) {
                        match act {
                            Act::Post(message) => self.post(&message),
                            Act::Height(height) => {
                                changed |= self.height != height;
                                self.height = height;
                            }
                            Act::Ask { id, text } => {
                                self.ask(id, text);
                                changed = true;
                            }
                            act => rest.push(act),
                        }
                    }
                }
            }
        }
        (rest, changed)
    }

    /// Asks the person about a message of the App, one at a time.
    fn ask(&mut self, id: Value, text: String) {
        if self.question.is_some() || self.denials >= DENIAL_LIMIT {
            self.post(&not_sent(&id));
        } else {
            self.question = Some(Question { id, text });
        }
    }

    /// Takes the person's answer to the question on show. The message to send, if they agreed.
    fn answered(&mut self, send: bool) -> Option<Question> {
        let question = self.question.take()?;
        if send {
            return Some(question);
        }
        self.denials += 1;
        self.post(&not_sent(&question.id));
        None
    }

    /// Makes the web view once the App has loaded and its place is in a window.
    fn mount(&mut self, tx: &mut Tx) {
        #[cfg(target_os = "macos")]
        if let Some(Some(view)) = &self.view
            && self.page.is_none()
        {
            if !self.slot.in_window() {
                tx.wake_after(Duration::from_millis(50));
                return;
            }
            let site = crate::web_view::Site {
                host: HOST_HTML.into(),
                files: Vec::new(),
                proxy: Some(crate::generated::sandbox::MCP_SANDBOX_HTML),
                frames: view.csp.frame_domains.clone(),
            };
            let (sender, waker) = (self.sender.clone(), self.waker.clone());
            let heard = move |text: &str| {
                if let Ok(envelope) = serde_json::from_str(text) {
                    tell(&sender, waker.as_ref(), News::Page(envelope));
                }
            };
            let (sender, waker) = (self.sender.clone(), self.waker.clone());
            let gone = move || tell(&sender, waker.as_ref(), News::Gone);
            match crate::web_view::open(&self.slot, site, heard, gone) {
                Ok(page) => self.page = Some(page),
                Err(error) => {
                    eprintln!("Farstep: no web view for an MCP App: {error}");
                    self.view = Some(None);
                    tx.wake_after(Duration::ZERO);
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (tx, Duration::ZERO);
    }
}

fn tell(sender: &Sender<News>, waker: Option<&Waker>, news: News) {
    if sender.send(news).is_ok()
        && let Some(wake) = waker
    {
        wake();
    }
}

/// Keeps a frame for each App of the transcript on show, and moves each one on.
pub fn track(s: &mut State, tx: &mut Tx) -> bool {
    // A headless run has no window to put a web view in.
    let Some(waker) = s.live.waker() else { return false };
    let thread = crate::app::thread_on_show(s);
    s.apps.retain(|_, frame| Some(&frame.thread_id) == thread.as_ref());
    if let Some(thread_id) = thread
        && s.read
    {
        let ids = &s.data.entries.facts().apps;
        s.apps.retain(|id, _| ids.contains(id));
        for id in ids {
            s.apps.entry(id.clone()).or_insert_with_key(|id| {
                let frame = Frame::new(thread_id.clone(), id.clone(), Some(waker.clone()));
                frame.load();
                frame
            });
        }
    }
    let mut changed = false;
    for frame in s.apps.values_mut() {
        let (acts, moved) = frame.read();
        changed |= moved;
        frame.mount(tx);
        for act in acts {
            carry_out(frame, act, tx);
        }
    }
    changed
}

/// The person's answer to an App that wants to send a message.
pub fn answer_question(s: &mut State, app_id: &str, send: bool) {
    let Some(frame) = s.apps.get_mut(app_id) else { return };
    let Some(Question { id, text }) = frame.answered(send) else { return };
    let payload = SendMcpAppMessagePayload {
        thread_id: frame.thread_id.clone(),
        app_id: frame.app_id.clone(),
        text,
        request_id: crate::app::request_id(),
    };
    frame.spawn(move || {
        let sent = crate::app::client().call::<SendMcpAppMessage>(&payload).is_ok();
        News::Answer(id, Some(if sent { json!({}) } else { json!({ "isError": true }) }))
    });
}

/// Shows an App with a message that it wants to send, for headless scenes.
pub fn ask_now(s: &mut State, text: &str) {
    load_now(s);
    for frame in s.apps.values_mut() {
        frame.ask(json!(1), text.to_owned());
    }
}

/// Reads the Apps on show before it returns, for headless scenes.
pub fn load_now(s: &mut State) {
    let Some(thread_id) = crate::app::thread_on_show(s) else { return };
    for id in s.data.entries.facts().apps.clone() {
        let mut frame = Frame::new(thread_id.clone(), id.clone(), None);
        let payload = GetMcpAppPayload { thread_id: thread_id.clone(), app_id: id.clone() };
        frame.view = Some(crate::app::client().call::<GetMcpApp>(&payload).ok().map(Box::new));
        s.apps.insert(id, frame);
    }
}

fn carry_out(frame: &Frame, act: Act, tx: &mut Tx) {
    match act {
        Act::Call { id, method, params } => {
            let payload = McpAppRequestPayload {
                thread_id: frame.thread_id.clone(),
                app_id: frame.app_id.clone(),
                method,
                params_json: params.to_string(),
            };
            frame.spawn(move || {
                let done = crate::app::client().call::<McpAppRequest>(&payload).ok();
                News::Answer(id, done.map(|done| record(&done.result_json)))
            });
        }
        Act::Open(url) => {
            if tx.open_url_redacted(&url).is_err() {
                eprintln!("Farstep: a link of an MCP App did not open");
            }
        }
        Act::Post(_) | Act::Height(_) | Act::Ask { .. } => {}
    }
}

/// A JSON object from the Api, or an empty one.
fn record(text: &str) -> Value {
    serde_json::from_str::<Map<String, Value>>(text).unwrap_or_default().into()
}

fn reply(id: &Value, result: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn refusal(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// The answer to `ui/message` when the message did not go to the agent.
fn not_sent(id: &Value) -> Value {
    reply(id, &json!({ "isError": true }))
}

fn notice(method: &str, params: &Value) -> Act {
    Act::Post(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
}

/// The host's side of the MCP Apps bridge (`AppBridge`). Nothing in the message is trusted.
fn answer(view: &McpAppView, dark: bool, Envelope { active, locale, message }: &Envelope) -> Vec<Act> {
    let empty = Map::new();
    let params = match message.get("params") {
        None => &empty,
        Some(Value::Object(params)) => params,
        Some(_) => return Vec::new(),
    };
    let id = message.get("id");
    if message.get("jsonrpc") != Some(&json!("2.0")) || id.is_some_and(|id| !id.is_number() && !id.is_string()) {
        return Vec::new();
    }
    let Some(method) = message.get("method").and_then(Value::as_str) else { return Vec::new() };
    match method {
        "ui/notifications/sandbox-proxy-ready" => {
            return vec![notice(
                "ui/notifications/sandbox-resource-ready",
                &json!({ "html": view.html, "csp": view.csp }),
            )];
        }
        "ui/notifications/initialized" => {
            return vec![
                notice("ui/notifications/tool-input", &json!({ "arguments": record(&view.input_json) })),
                notice("ui/notifications/tool-result", &record(&view.result_json)),
            ];
        }
        "ui/notifications/size-changed" => {
            let height = params.get("height").and_then(Value::as_f64).filter(|height| *height > 0.0);
            return height.map(|height| Act::Height(height.ceil().min(MAX_HEIGHT) as f32)).into_iter().collect();
        }
        _ => {}
    }
    let Some(id) = id else { return Vec::new() };
    let done = |result: Value| Act::Post(reply(id, &result));
    match method {
        "ui/initialize" => vec![done(json!({
            "protocolVersion": "2026-01-26",
            "hostInfo": { "name": "Farstep", "version": env!("CARGO_PKG_VERSION") },
            "hostCapabilities": { "openLinks": {}, "serverTools": {}, "serverResources": {}, "logging": {} },
            "hostContext": {
                "toolInfo": { "tool": record(&view.tool_json) },
                "theme": if dark { "dark" } else { "light" },
                "displayMode": "inline",
                "availableDisplayModes": ["inline"],
                "containerDimensions": { "maxHeight": MAX_HEIGHT },
                "platform": "desktop",
                "locale": locale,
                "timeZone": jiff::tz::TimeZone::system().iana_name().unwrap_or("UTC"),
            },
        }))],
        "tools/call" | "resources/read" => {
            let method = match method {
                "tools/call" => McpAppRequestPayloadMethod::ToolsCall,
                _ => McpAppRequestPayloadMethod::ResourcesRead,
            };
            vec![Act::Call { id: id.clone(), method, params: Value::Object(params.clone()) }]
        }
        // A browser opens a window only for a click, so an App can't open pages by itself.
        "ui/open-link" => match params.get("url").and_then(Value::as_str) {
            Some(url) if url.starts_with("https://") && *active => vec![Act::Open(url.to_owned()), done(json!({}))],
            _ => vec![Act::Post(refusal(id, -32000, "The link did not open."))],
        },
        "ui/message" => {
            let parts = params.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
            let lines: Vec<&str> =
                parts.iter().map(|part| part.get("text").and_then(Value::as_str).unwrap_or_default()).collect();
            let text = lines.join("\n").trim().to_owned();
            // JavaScript counts a text in UTF-16 units.
            if text.is_empty() || text.encode_utf16().count() > MESSAGE_LIMIT {
                return vec![Act::Post(not_sent(id))];
            }
            vec![Act::Ask { id: id.clone(), text }]
        }
        "ui/request-display-mode" => vec![done(json!({ "mode": "inline" }))],
        "ui/update-model-context" | "ping" => vec![done(json!({}))],
        _ => vec![Act::Post(refusal(id, -32601, &format!("{method} is not supported")))],
    }
}

/// The page of ours at the top of the web view. It stands where the web app stands: it frames
/// the proxy, which is on another origin, and passes messages between it and this app.
#[cfg(any(test, target_os = "macos"))]
const HOST_HTML: &str = r#"<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style>
</head><body><script>
(() => {
  const proxy = "farstep-app://proxy";
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  frame.setAttribute("title", "App");
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== proxy) return;
    const active = navigator.userActivation ? navigator.userActivation.isActive : false;
    window.ipc.postMessage(JSON.stringify({ active, locale: navigator.language, message: event.data }));
  });
  frame.src = proxy + "/?host=" + encodeURIComponent("farstep-app://host");
  document.body.append(frame);
  (async () => {
    for (;;) {
      try {
        const messages = await (await fetch("/next")).json();
        for (const message of messages) frame.contentWindow.postMessage(message, proxy);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  })();
})();
</script></body></html>"#;

/// `farstep-mac --try-app`: opens a window with an App that looks for ways out of its frame, and
/// ends well when the bridge works and there are none. The macOS job runs it on each build, as
/// nothing on Linux has this web view.
#[cfg(target_os = "macos")]
pub fn try_app() {
    use rune::{AppSpec, El, el};

    struct Try {
        frame: Option<Frame>,
        waker: Option<Waker>,
        until: std::time::Instant,
    }

    fn view(s: &Try, _: &mut rune::Cx<Try>) -> El {
        let slot = s.frame.as_ref().map(|frame| el().size(480.0, frame.height).native_view(&frame.slot));
        el().w_full().children(slot)
    }

    fn poll(s: &mut Try, _: f64, tx: &mut Tx) -> bool {
        if s.until < std::time::Instant::now() {
            eprintln!("The App did not report in time.");
            std::process::exit(1);
        }
        tx.wake_after(Duration::from_millis(100));
        let waker = s.waker.clone();
        let frame = s.frame.get_or_insert_with(|| {
            let mut frame = Frame::new("thread".into(), "app".into(), waker);
            frame.view = Some(Some(Box::new(probe())));
            frame
        });
        let (acts, changed) = frame.read();
        frame.mount(tx);
        if let Some(act) = acts.first() {
            let Act::Call { params, .. } = act else {
                eprintln!("The App got through: {act:?}");
                std::process::exit(1);
            };
            println!("{params} at height {}", frame.height);
            let held = params["arguments"].as_object().is_some_and(|found| {
                !found.is_empty() && found.values().all(|value| value == &json!(true)) && frame.height == 333.0
            });
            std::process::exit(if held { 0 } else { 1 });
        }
        changed
    }

    fn start() -> Try {
        Try { frame: None, waker: None, until: std::time::Instant::now() + Duration::from_secs(60) }
    }

    rune::App::new(AppSpec {
        setup: Some(|s: &mut Try, waker| s.waker = Some(waker)),
        poll: Some(poll),
        ..AppSpec::new("Farstep", (640.0, 480.0), start, view)
    })
    .run();
}

/// The App of `try_app`: each fact it reports is `true` when a wall held.
#[cfg(any(test, target_os = "macos"))]
fn probe() -> McpAppView {
    McpAppView {
        app_id: "app".into(),
        server: "try".into(),
        tool: "try".into(),
        html: include_str!("../assets/try-app.html").into(),
        csp: crate::generated::contract::McpAppViewCsp {
            connect_domains: Vec::new(),
            resource_domains: Vec::new(),
            frame_domains: Vec::new(),
            base_uri_domains: Vec::new(),
        },
        prefers_border: false,
        tool_json: "{}".into(),
        input_json: r#"{"team":"WEB"}"#.into(),
        result_json: r#"{"structuredContent":{"issues":3}}"#.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(active: bool, message: Value) -> Vec<Act> {
        answer(&probe(), true, &Envelope { active, locale: "en-US".into(), message })
    }

    fn request(method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params })
    }

    #[test]
    fn the_bridge_answers_an_app_as_the_web_does() {
        let acts = ask(false, json!({ "jsonrpc": "2.0", "method": "ui/notifications/sandbox-proxy-ready" }));
        let [Act::Post(ready)] = acts.as_slice() else { panic!("{acts:?}") };
        assert_eq!(ready["params"]["csp"]["connectDomains"], json!([]));

        let acts = ask(false, request("ui/initialize", json!({})));
        let [Act::Post(hello)] = acts.as_slice() else { panic!("{acts:?}") };
        assert_eq!((&hello["id"], &hello["result"]["hostContext"]["theme"]), (&json!(7), &json!("dark")));

        let acts = ask(false, json!({ "jsonrpc": "2.0", "method": "ui/notifications/initialized" }));
        let [Act::Post(input), Act::Post(result)] = acts.as_slice() else { panic!("{acts:?}") };
        assert_eq!(input["params"]["arguments"]["team"], "WEB");
        assert_eq!(result["params"]["structuredContent"]["issues"], 3);

        let size = |height: Value| {
            ask(
                false,
                json!({ "jsonrpc": "2.0", "method": "ui/notifications/size-changed", "params": { "height": height } }),
            )
        };
        assert_eq!(size(json!(100.2)), [Act::Height(101.0)]);
        assert_eq!(size(json!(9000)), [Act::Height(720.0)]);
        assert_eq!(size(json!(-1)), []);

        let params = json!({ "name": "show_board" });
        let call = Act::Call { id: json!(7), method: McpAppRequestPayloadMethod::ToolsCall, params: params.clone() };
        assert_eq!(ask(false, request("tools/call", params)), [call]);

        assert_eq!(ask(false, json!({ "jsonrpc": "2.0", "id": {}, "method": "ping" })), []);
        assert_eq!(ask(false, json!("ping")), []);
    }

    #[test]
    fn a_message_of_an_app_waits_for_the_person() {
        let message = |text: &str| request("ui/message", json!({ "content": [{ "type": "text", "text": text }] }));
        assert_eq!(ask(true, message(" Hi ")), [Act::Ask { id: json!(7), text: "Hi".into() }]);
        for text in [" ", &"a".repeat(MESSAGE_LIMIT + 1)] {
            assert_eq!(ask(true, message(text)), [Act::Post(not_sent(&json!(7)))]);
        }

        let mut frame = Frame::new("thread".into(), "app".into(), None);
        frame.view = Some(Some(Box::new(probe())));
        let hear = |frame: &mut Frame, text: &str| {
            let news = News::Page(Envelope { active: true, locale: "en-US".into(), message: message(text) });
            assert!(frame.sender.send(news).is_ok());
            assert_eq!(frame.read().0, []);
            frame.question.as_ref().map(|question| question.text.clone())
        };
        assert_eq!(hear(&mut frame, "One").as_deref(), Some("One"));
        assert_eq!(hear(&mut frame, "Two").as_deref(), Some("One"));
        assert_eq!(frame.answered(true).map(|question| question.text).as_deref(), Some("One"));
        for _ in 0..DENIAL_LIMIT {
            assert!(hear(&mut frame, "Again").is_some());
            assert_eq!(frame.answered(false), None);
        }
        assert_eq!(hear(&mut frame, "Again"), None);
    }

    #[test]
    fn a_link_opens_only_for_a_click_and_only_on_https() {
        let open = |active, url: &str| ask(active, request("ui/open-link", json!({ "url": url })));
        assert_eq!(open(true, "https://example.com")[0], Act::Open("https://example.com".into()));
        for acts in
            [open(false, "https://example.com"), open(true, "file:///etc/passwd"), open(true, "farstep://connect")]
        {
            assert!(matches!(acts.as_slice(), [Act::Post(refused)] if refused.get("error").is_some()), "{acts:?}");
        }
    }

    #[test]
    fn the_page_of_ours_talks_to_the_proxy() {
        assert!(HOST_HTML.contains(r#"const proxy = "farstep-app://proxy""#));
    }
}
