//! A provider's sign-in on this Mac, where the browser is.
//!
//! It runs the provider's own unmodified CLI (`claude setup-token`, `codex login`, `agy login`).
//! The CLI opens the consent page and takes the browser's answer on localhost itself, so there
//! is no workspace to start and no code to copy. What the CLI makes (a token, `auth.json`, the
//! `.gemini` folder) goes to the server through `StartAuth` with method "token". Each CLI gets
//! a temporary home, so its sign-in on this Mac stays as it is.

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::generated::contract::{
    AuthInput, AuthInputPayload, AuthStep, Provider, StartAuth, StartAuthPayload, StartAuthPayloadMethod,
};
use crate::rpc::{Client, RpcError};

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The CLI's sign-in command, run in the temporary home `$FARSTEP_CONNECT_HOME`. The home is
/// set on the command and not on the shell, which needs the owner's own to find the CLI.
fn sign_in_command(provider: Provider) -> Option<&'static str> {
    match provider {
        Provider::ClaudeSubscription => Some("CLAUDE_CONFIG_DIR=\"$FARSTEP_CONNECT_HOME\" exec claude setup-token"),
        Provider::CodexSubscription => {
            Some("CODEX_HOME=\"$FARSTEP_CONNECT_HOME\" exec codex -c cli_auth_credentials_store=file login")
        }
        Provider::AntigravitySubscription => Some("HOME=\"$FARSTEP_CONNECT_HOME\" exec agy login"),
        Provider::OpenrouterKey | Provider::AnthropicKey => None,
    }
}

/// The CLI's name for people.
fn cli_name(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription => "Claude Code",
        Provider::CodexSubscription => "Codex",
        _ => "The Antigravity CLI",
    }
}

/// What the sign-in left in its temporary home, once the CLI ended well.
fn from_home(provider: Provider, home: &std::path::Path) -> Result<String, String> {
    match provider {
        Provider::CodexSubscription => std::fs::read_to_string(home.join("auth.json"))
            .map_err(|_| "codex login ended, but it wrote no auth.json.".to_owned()),
        // The `.gemini` folder as a gzip tar in base64, the form the server keeps.
        Provider::AntigravitySubscription => {
            let packed = Command::new("sh")
                .args(["-c", "tar -C \"$1\" -czf - .gemini 2>/dev/null | base64 | tr -d '\\n'", "sh"])
                .arg(home)
                .output()
                .map_err(|e| format!("Could not read the sign-in: {e}"))?;
            let text = String::from_utf8_lossy(&packed.stdout).into_owned();
            if home.join(".gemini").is_dir() && !text.is_empty() {
                Ok(text)
            } else {
                Err("agy login ended, but it left no .gemini folder: it keeps its sign-in somewhere else on this Mac. Use the web page to connect.".to_owned())
            }
        }
        _ => Err("Claude Code ended the sign-in with no token.".to_owned()),
    }
}

/// Terminal output as text: escape sequences go.
pub fn plain(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then one final byte. A cursor move stands for a space.
            Some('[') => {
                for d in chars.by_ref() {
                    if ('@'..='~').contains(&d) {
                        if d == 'C' || d == 'G' {
                            out.push(' ');
                        }
                        break;
                    }
                }
            }
            // OSC (titles, hyperlinks): up to BEL or ESC \.
            Some(']') => {
                while let Some(d) = chars.next() {
                    if d == '\u{7}' {
                        break;
                    }
                    if d == '\u{1b}' {
                        chars.next();
                        break;
                    }
                }
            }
            Some('(' | ')') => {
                chars.next();
            }
            _ => {}
        }
    }
    out
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// The token in the sign-in output, once the terminal has printed what follows it (so it is whole).
pub fn token_in(output: &str) -> Option<String> {
    let text = plain(output);
    let rest = &text[text.find("sk-ant-oat")?..];
    let end = rest.find(|c| !token_char(c))?;
    (end >= 30).then(|| rest[..end].to_owned())
}

/// Why the CLI says the sign-in failed, if it does.
fn failure_in(output: &str) -> Option<String> {
    let text = plain(output);
    if text.contains("command not found") || text.contains(": not found") {
        return Some("is not installed on this Mac. Install it, then connect again.".to_owned());
    }
    let rest = &text[text.find("OAuth error:")? + "OAuth error:".len()..];
    Some(rest.lines().next().unwrap_or_default().trim().to_owned())
}

/// The CLI in a terminal of its own (`script`), found through a login shell: an app started
/// from the Dock does not have the shell's PATH.
fn command(run: &str) -> Command {
    // Wide, so a token is on one line.
    let run = format!("stty cols 1000 rows 50 2>/dev/null; {run}");
    let mut command = Command::new("script");
    if cfg!(target_os = "macos") {
        command.args(["-q", "/dev/null", "/bin/zsh", "-lc", &run]);
    } else {
        command.args(["-qfec", &run, "/dev/null"]);
    }
    command
}

/// Runs the provider's sign-in CLI and returns what it made: the token Claude Code prints, or
/// what the others leave in their home. `cancel` stops it.
pub fn sign_in(provider: Provider, cancel: &Arc<AtomicBool>) -> Result<String, String> {
    let run = sign_in_command(provider).ok_or("This provider has no sign-in on this Mac.")?;
    let home = std::env::temp_dir().join(format!("farstep-connect-{}-{provider:?}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).map_err(|e| format!("Could not start the sign-in: {e}"))?;
    // stdin stays open: at its end `script` would send the CLI an end-of-file key.
    let mut child = command(run)
        .env("FARSTEP_CONNECT_HOME", &home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start the sign-in: {e}"))?;
    let stdin = child.stdin.take();
    let mut stdout = child.stdout.take().ok_or("Could not read the sign-in")?;
    let child = Arc::new(Mutex::new(child));
    let done = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    watch(&child, cancel, &done, &timed_out);

    let mut output = String::new();
    let mut chunk = [0_u8; 4096];
    let result = loop {
        let read = stdout.read(&mut chunk).unwrap_or(0);
        if read == 0 {
            break if cancel.load(Ordering::SeqCst) {
                Err(String::new())
            } else if timed_out.load(Ordering::SeqCst) {
                Err("The sign-in timed out. Try again.".to_owned())
            } else if let Some(reason) = failure_in(&output) {
                Err(reason)
            } else if ended_well(&child) {
                from_home(provider, &home)
            } else {
                Err("ended the sign-in with no result.".to_owned())
            };
        }
        output.push_str(&String::from_utf8_lossy(&chunk[..read]));
        if provider == Provider::ClaudeSubscription
            && let Some(token) = token_in(&output)
        {
            break Ok(token);
        }
        if let Some(reason) = failure_in(&output) {
            break Err(reason);
        }
    };
    // A reason that starts in lower case is about the CLI: put its name in front.
    let result = result.map_err(|reason| {
        if reason.starts_with(|c: char| c.is_ascii_lowercase())
            && !reason.starts_with("agy")
            && !reason.starts_with("codex")
        {
            format!("{} {reason}", cli_name(provider))
        } else {
            reason
        }
    });
    done.store(true, Ordering::SeqCst);
    stop(&child);
    drop(stdin);
    let _ = std::fs::remove_dir_all(&home);
    result
}

/// The CLI has ended (its output did): did it end with success?
fn ended_well(child: &Arc<Mutex<Child>>) -> bool {
    child.lock().ok().and_then(|mut child| child.wait().ok()).is_some_and(|status| status.success())
}

fn stop(child: &Arc<Mutex<Child>>) {
    if let Ok(mut child) = child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Ends the CLI on Cancel or when the sign-in takes too long: the read loop then sees its end.
fn watch(child: &Arc<Mutex<Child>>, cancel: &Arc<AtomicBool>, done: &Arc<AtomicBool>, timed_out: &Arc<AtomicBool>) {
    let (child, cancel, done, timed_out) = (child.clone(), cancel.clone(), done.clone(), timed_out.clone());
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    std::thread::spawn(move || {
        while !done.load(Ordering::SeqCst) {
            let late = Instant::now() > deadline;
            if late || cancel.load(Ordering::SeqCst) {
                timed_out.store(late, Ordering::SeqCst);
                stop(&child);
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}

/// Stores what the sign-in made on the server: the token sign-in asks for it, then answers
/// Done or Failed. With `team` it is a key of the organization's, for shared projects.
pub fn store(
    client: &Client,
    provider: Provider,
    token: &str,
    renew: Option<String>,
    team: bool,
) -> Result<(), String> {
    let team = team.then_some(Some(true));
    let payload = StartAuthPayload {
        provider,
        label: crate::app::provider_name(provider).to_owned(),
        credential_id: renew.map(Some),
        method: Some(Some(StartAuthPayloadMethod::Token)),
        team,
    };
    let mut result = Err("The server ended the sign-in with no result.".to_owned());
    client
        .stream::<StartAuth>(&payload, |step| match step {
            AuthStep::NeedInput { session_id, .. } => {
                match client.call::<AuthInput>(&AuthInputPayload { session_id, text: token.to_owned(), team }) {
                    Ok(()) => true,
                    Err(e) => {
                        result = Err(format!("Could not send the token: {e}"));
                        false
                    }
                }
            }
            AuthStep::Done { .. } => {
                result = Ok(());
                false
            }
            AuthStep::Failed { reason } => {
                result = Err(reason);
                false
            }
            _ => true,
        })
        .map_err(|e| match e {
            RpcError::Denied(_) => crate::deployments::NOT_SIGNED_IN.to_owned(),
            e => format!("Could not reach the server: {e}"),
        })?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_taken_only_when_whole() {
        let start = "\u{1b}[32mYour\u{1b}[6Gtoken:\u{1b}[39m\r\n\r\nsk-ant-oat01-abcdefghijklmnopqrstuvwxyz_0123-xyz";
        assert_eq!(token_in(start), None);
        assert_eq!(
            token_in(&format!("{start}\r\n")).as_deref(),
            Some("sk-ant-oat01-abcdefghijklmnopqrstuvwxyz_0123-xyz")
        );
        assert_eq!(plain("\u{1b}]8;;https://x.y\u{7}link\u{1b}]8;;\u{7}!"), "link!");
    }
}
