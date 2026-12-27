//! The web view for pages that other people or agents wrote: MCP Apps (`mcp_app.rs`) and the
//! artifacts in the side panel (`page.rs`), and screens of extensions (`screen.rs`). It loads a small page of ours from `farstep-app://`,
//! which frames the page and passes messages. In place of the browser around the web app, the
//! web view itself refuses windows, downloads, devices and navigation (`Doors`), and keeps
//! nothing on disk.

#[cfg(any(test, target_os = "macos"))]
use std::cell::Cell;

#[cfg(target_os = "macos")]
use serde_json::Value;

/// What `farstep-app://` serves to one web view.
#[cfg(target_os = "macos")]
pub struct Site {
    /// The page of ours at the top.
    pub host: String,
    /// Its other files: the path, the type and the text.
    pub files: Vec<(&'static str, &'static str, String)>,
    /// A page of ours on an origin of its own, between the host and the page inside.
    pub proxy: Option<&'static str>,
    /// The sites that frames in the page may show.
    pub frames: Vec<String>,
}

#[cfg(any(test, target_os = "macos"))]
const HOST_URL: &str = "farstep-app://host/";
#[cfg(any(test, target_os = "macos"))]
const PROXY_URL: &str = "farstep-app://proxy/?host=farstep-app%3A%2F%2Fhost";

/// Where `Outbox::keep` puts files.
#[cfg(target_os = "macos")]
const BYTES: &str = "/bytes/";

/// Messages on their way to the page of ours, which asks for the next ones and waits. Running a
/// script in the web view would be shorter, but WebKit counts each such script as a click of the
/// person, and then any App could open links.
#[cfg(target_os = "macos")]
#[derive(Clone, Default)]
pub struct Outbox(std::sync::Arc<std::sync::Mutex<Waiting>>);

#[cfg(target_os = "macos")]
#[derive(Default)]
struct Waiting {
    messages: Vec<Value>,
    page: Option<wry::RequestAsyncResponder>,
    /// Files that a message names, until the page of ours fetches them.
    bytes: std::collections::HashMap<String, Vec<u8>>,
    kept: u64,
}

#[cfg(target_os = "macos")]
impl Outbox {
    pub fn put(&self, message: &Value) {
        if let Ok(mut state) = self.0.lock() {
            state.messages.push(message.clone());
            Self::flush(&mut state);
        }
    }

    /// Keeps the bytes of a file, and gives the path where the page of ours can fetch them once.
    pub fn keep(&self, bytes: Vec<u8>) -> String {
        let Ok(mut state) = self.0.lock() else { return String::new() };
        state.kept += 1;
        let place = format!("{BYTES}{}", state.kept);
        state.bytes.insert(place.clone(), bytes);
        place
    }

    fn give(&self, place: &str) -> wry::http::Response<Vec<u8>> {
        let bytes = self.0.lock().ok().and_then(|mut state| state.bytes.remove(place));
        match bytes {
            Some(bytes) => response("application/octet-stream", bytes),
            None => {
                let mut none = response("text/plain", Vec::new());
                *none.status_mut() = wry::http::StatusCode::NOT_FOUND;
                none
            }
        }
    }

    fn wait(&self, page: wry::RequestAsyncResponder) {
        if let Ok(mut state) = self.0.lock() {
            state.page = Some(page);
            Self::flush(&mut state);
        }
    }

    fn flush(state: &mut Waiting) {
        if !state.messages.is_empty()
            && let Some(page) = state.page.take()
        {
            let messages = Value::Array(std::mem::take(&mut state.messages)).to_string();
            page.respond(response("application/json", messages));
        }
    }
}

#[cfg(target_os = "macos")]
fn response(kind: &'static str, body: impl Into<Vec<u8>>) -> wry::http::Response<Vec<u8>> {
    let mut response = wry::http::Response::new(body.into());
    response.headers_mut().insert(wry::http::header::CONTENT_TYPE, wry::http::HeaderValue::from_static(kind));
    response
}

/// Where the frames of one web view may go. Each page of ours loads once, so an App can't put
/// it in its own frame and speak as it. After that come only the App itself (`srcdoc`) and the
/// sites its server declared for frames.
#[cfg(any(test, target_os = "macos"))]
pub struct Doors {
    host: Cell<bool>,
    proxy: Cell<bool>,
    frames: Vec<String>,
}

#[cfg(any(test, target_os = "macos"))]
impl Doors {
    pub fn new(proxy: bool, frames: &[String]) -> Self {
        Self { host: Cell::new(true), proxy: Cell::new(proxy), frames: frames.to_vec() }
    }

    pub fn open(&self, url: &str) -> bool {
        match url {
            HOST_URL => self.host.replace(false),
            PROXY_URL => self.proxy.replace(false),
            "about:srcdoc" | "about:blank" => true,
            _ => self.frames.iter().any(|source| covers(source, url)),
        }
    }
}

/// Whether a source of a Content Security Policy (`https://a.example`, `*.a.example`) covers an
/// https address. A source of another kind covers nothing.
#[cfg(any(test, target_os = "macos"))]
fn covers(source: &str, url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default().to_ascii_lowercase();
    let source = source.strip_prefix("https://").unwrap_or(source);
    let source = source.split('/').next().unwrap_or_default().to_ascii_lowercase();
    match source.strip_prefix("*.") {
        Some(parent) => {
            !parent.is_empty() && host.strip_suffix(parent).is_some_and(|sub| sub.len() > 1 && sub.ends_with('.'))
        }
        None => !source.is_empty() && host == source,
    }
}

/// Runs first in each frame, also in one that a page makes. No page has a use for video calls, and
/// its policy does not cover them.
#[cfg(target_os = "macos")]
const NO_CALLS: &str = r#"for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"])
  Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });"#;

/// Puts a web view with `site` in `slot`. `heard` gets what the page of ours says, and `gone` is
/// called when the process that drew the page ended.
#[cfg(target_os = "macos")]
pub fn open(
    slot: &rune::NativeView,
    site: Site,
    heard: impl Fn(&str) + 'static,
    gone: impl Fn() + 'static,
) -> Result<(wry::WebView, Outbox), wry::Error> {
    use wry::http::Request;
    use wry::{NewWindowResponse, PermissionResponse, WebViewBuilder, WebViewBuilderExtDarwin};

    let doors = Doors::new(site.proxy.is_some(), &site.frames);
    let outbox = Outbox::default();
    let next = outbox.clone();
    let page = WebViewBuilder::new()
        .with_asynchronous_custom_protocol("farstep-app".into(), move |_, request, answer| {
            const HTML: &str = "text/html; charset=utf-8";
            match (request.uri().host(), request.uri().path()) {
                (Some("host"), "/next") => next.wait(answer),
                (Some("host"), path) if path.starts_with(BYTES) => answer.respond(next.give(path)),
                (Some("host"), path) => match site.files.iter().find(|(name, ..)| *name == path) {
                    Some((_, kind, text)) => answer.respond(response(kind, text.clone())),
                    None => answer.respond(response(HTML, site.host.clone())),
                },
                (Some("proxy"), _) => answer.respond(response(HTML, site.proxy.unwrap_or_default())),
                _ => answer.respond(response(HTML, String::new())),
            }
        })
        .with_initialization_script_for_main_only(NO_CALLS, false)
        // Every frame can reach this handler, but only the page of ours may use it.
        .with_ipc_handler(move |request: Request<String>| {
            if request.uri().scheme_str() == Some("farstep-app") && request.uri().host() == Some("host") {
                heard(request.body());
            }
        })
        .with_navigation_handler(move |url| doors.open(&url))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_on_web_content_process_terminate_handler(gone)
        .with_allow_link_preview(false)
        .with_incognito(true)
        .with_autoplay(false)
        .with_devtools(false)
        .with_focused(false)
        .with_transparent(true)
        .with_url(HOST_URL)
        .build_as_child(slot)?;
    Ok((page, outbox))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_web_view_goes_only_where_the_app_may() {
        let doors = Doors::new(true, &["https://maps.example".into(), "*.cdn.example".into()]);
        assert!(doors.open(HOST_URL) && doors.open(PROXY_URL) && doors.open("about:srcdoc"));
        assert!(!doors.open(HOST_URL) && !doors.open(PROXY_URL));
        assert!(doors.open("https://maps.example/a?b") && doors.open("https://a.cdn.example/"));
        for url in [
            "https://evil.example/",
            "https://cdn.example/",
            "https://evilcdn.example/",
            "https://maps.example.evil.example/",
            "https://maps.example@evil.example/",
            "http://maps.example/",
            "file:///etc/passwd",
            "farstep://connect",
            "data:text/html,x",
        ] {
            assert!(!doors.open(url), "{url}");
        }
    }
}
