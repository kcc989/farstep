//! Sign in with browser, like `cloudflared access login`: one step sets the server, the owner
//! token and the Cloudflare Access sign-in.
//!
//! The app listens on a one-time port of 127.0.0.1 and opens the web app's `/connect` page.
//! Access signs the browser in first. After the owner presses Connect, the page sends the Access
//! token (a JWT, from the web Worker) and the owner token (from the browser's storage) back to
//! that port with the state the app made. Nothing else is accepted.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// What the browser handed back.
#[derive(Debug, PartialEq)]
pub struct Handoff {
    pub web: String,
    pub access: String,
    pub token: String,
    /// The address of the Api itself, when the web app names it.
    pub direct: Option<String>,
}

/// 32 hex characters no other page can guess.
fn new_state() -> String {
    (0..2)
        .map(|i| {
            let mut hasher = RandomState::new().build_hasher();
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            hasher.write_u128(nanos + i);
            format!("{:016x}", hasher.finish())
        })
        .collect()
}

/// Opens the browser at `web`'s connect page and waits for its answer, or `cancel`.
pub fn sign_in(web: &str, cancel: &AtomicBool) -> Result<Handoff, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Could not listen on this Mac: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let state = new_state();
    let url = format!("{}/connect?port={port}&state={state}", web.trim_end_matches('/'));
    Command::new("open").arg(&url).spawn().map_err(|_| format!("Open {url} in your browser."))?;

    let started = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(String::new());
        }
        if started.elapsed() > TIMEOUT {
            return Err("The browser did not answer in 10 minutes. Try again.".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(handoff) = answer(stream, &state) {
                    let direct = direct_of(&handoff);
                    return Ok(Handoff { direct, ..handoff });
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(200)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// What the web app's `/config.json` says the Api's own address is.
fn direct_of(handoff: &Handoff) -> Option<String> {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(10))).build().into();
    let mut request = agent.get(format!("{}/config.json", handoff.web));
    if !handoff.access.is_empty() {
        request = request.header("cf-access-token", &handoff.access);
    }
    let text = request.call().ok()?.body_mut().read_to_string().ok()?;
    let served: serde_json::Value = serde_json::from_str(&text).ok()?;
    let direct = served.get("sandboxUrl")?.as_str()?.trim_end_matches('/');
    (!direct.is_empty()).then(|| direct.to_owned())
}

/// Reads one request; replies to the browser. `Some` only for the callback with our state.
fn answer(mut stream: TcpStream, state: &str) -> Option<Handoff> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut line = String::new();
    BufReader::new(&stream).read_line(&mut line).ok()?;
    let handoff = parse(&line, state);
    let text = if handoff.is_some() {
        "Signed in. You can close this tab and go back to the app."
    } else {
        "This was not the sign-in the app asked for."
    };
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Signed in</title>\
         <body style=\"font:15px system-ui;background:#161616;color:#ededed;display:grid;place-items:center;height:90vh\">\
         <p>{text}</p>"
    );
    let status = if handoff.is_some() { "200 OK" } else { "400 Bad Request" };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    handoff
}

/// The handoff in a request line `GET /callback?... HTTP/1.1`, when its state is ours.
fn parse(line: &str, state: &str) -> Option<Handoff> {
    let target = line.strip_prefix("GET ")?.split(' ').next()?;
    let query = target.strip_prefix("/callback?")?;
    let value = |key: &str| {
        query.split('&').filter_map(|pair| pair.split_once('=')).find(|(k, _)| *k == key).and_then(|(_, v)| decode(v))
    };
    if value("state")? != state {
        return None;
    }
    let web = value("web")?;
    if !(web.starts_with("https://") || web.starts_with("http://localhost")) {
        return None;
    }
    let (access, token) = (value("access").unwrap_or_default(), value("token").unwrap_or_default());
    Some(Handoff { web, access, token, direct: None })
}

/// Percent-decoding of a query value (`+` is a space).
fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_our_callback() {
        let line = "GET /callback?state=abc&access=a.b.c&web=https%3A%2F%2Fweb.example&token=t%2B1 HTTP/1.1\r\n";
        assert_eq!(
            parse(line, "abc"),
            Some(Handoff {
                web: "https://web.example".into(),
                access: "a.b.c".into(),
                token: "t+1".into(),
                direct: None
            })
        );
        assert_eq!(parse(line, "other"), None);
        assert_eq!(parse("GET /favicon.ico HTTP/1.1", "abc"), None);
        assert_eq!(parse("GET /callback?state=abc&web=http%3A%2F%2Fevil HTTP/1.1", "abc"), None);
    }
}
