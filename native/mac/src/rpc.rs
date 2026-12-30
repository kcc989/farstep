//! Effect RPC spoken from Rust.
//!
//! The Api Worker serves the contract at `POST {api}/rpc` with Effect's NDJSON
//! serialization (`RpcSerialization.layerNdjson`). One request is one line:
//!
//! ```json
//! {"_tag":"Request","id":"1","tag":"GetProject","payload":{"projectId":"p1"},"headers":[]}
//! ```
//!
//! The answer is NDJSON too: zero or more `{"_tag":"Chunk","requestId":"1","values":[..]}`
//! lines for a streaming RPC, then one `{"_tag":"Exit","requestId":"1","exit":..}` where the
//! exit is `{"_tag":"Success","value":..}` or `{"_tag":"Failure","cause":[..]}` with `Fail`
//! (a typed `ApiFailure`), `Die` or `Interrupt` entries. An RPC with no payload sends `null`.
//! Values use the Effect Schema JSON codec; the generated types in `generated::contract`
//! mirror it, so a contract change that this app has not picked up fails CI.
//!
//! The app and the deployment get new versions at different times. An answer from a newer
//! deployment can hold kinds of things that this build does not know: `decode` leaves those out
//! and reads the rest. `version.rs` tells the person which of the two is older.

use std::io::{BufRead, BufReader, Read};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::generated::contract::{ApiFailure, ListThreads, ListThreadsPayload, Rpc, StreamRpc, ThreadSummary};
use crate::version::{self, Older};

/// Why a call did not return its success value.
#[derive(Debug)]
pub enum RpcError {
    /// The server answered with a typed failure from the contract.
    Api(ApiFailure),
    /// The handler died or was interrupted; the text is the defect.
    Defect(String),
    /// The server does not know this token, or the token may not do this.
    Denied(String),
    /// The request did not reach the server, or the answer was not the protocol.
    Transport(String),
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcError::Api(failure) => write!(f, "{failure:?}"),
            RpcError::Defect(text) => write!(f, "server defect: {text}"),
            RpcError::Denied(text) | RpcError::Transport(text) => write!(f, "{text}"),
        }
    }
}

/// A client for one Api Worker and owner token.
#[derive(Clone)]
pub struct Client {
    url: String,
    token: Option<String>,
    /// Its own connections; `None` for those of the whole app.
    agent: Option<ureq::Agent>,
    /// How long a call may take. Without it, a call on a dead connection can wait for minutes.
    limit: Option<Duration>,
    /// What the kept answers of this server and token go by (`cache.rs`).
    owner: String,
    reads: Reads,
}

/// `AccessLogin` in the contract. Its route is no RPC, so it is not in the generated types.
#[derive(Debug, Clone, Deserialize)]
pub struct AccessLogin {
    /// The Access login that this app came with; `None` without Access.
    pub current: Option<String>,
    /// The one that signs this person in; `None` when it is off.
    pub linked: Option<String>,
}

/// Where the answers of a `Client` come from.
#[derive(Clone, Copy, PartialEq)]
enum Reads {
    Server,
    /// The server; the last answer when it can't be reached.
    ServerOrKept,
    /// Only the last answers: nothing goes out.
    Kept,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Message {
    Chunk {
        values: Vec<Value>,
    },
    Exit {
        exit: Exit,
    },
    Defect {
        defect: Value,
    },
    ClientProtocolError {
        error: Value,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Exit {
    Success { value: Value },
    Failure { cause: Vec<Cause> },
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Cause {
    Fail { error: Value },
    Die { defect: Value },
    Interrupt,
}

/// How many open connections wait for the next request: a screen asks for about this many things.
const IDLE: usize = 16;
/// For how long an open connection waits.
const IDLE_FOR: Duration = Duration::from_secs(15);

/// The connections of the whole app, so that a request uses one that is open already. After a
/// pause it starts with none, by the clock on the wall: while the Mac sleeps its connections die,
/// and the clock of `ureq` stands still.
fn shared_agent() -> ureq::Agent {
    static SHARED: Mutex<Option<(ureq::Agent, SystemTime)>> = Mutex::new(None);
    let mut shared = SHARED.lock().unwrap_or_else(|broken| broken.into_inner());
    let now = SystemTime::now();
    let known = shared.take().filter(|(_, used)| now.duration_since(*used).is_ok_and(|idle| idle < IDLE_FOR));
    let agent = known.map(|(agent, _)| agent).unwrap_or_else(|| {
        let config = ureq::Agent::config_builder().http_status_as_error(false).max_idle_age(IDLE_FOR);
        config.max_idle_connections(IDLE).max_idle_connections_per_host(IDLE).build().into()
    });
    *shared = Some((agent.clone(), now));
    agent
}

impl Client {
    pub fn new(url: impl Into<String>, token: Option<String>) -> Self {
        let url = url.into().trim_end_matches('/').to_owned();
        let owner = crate::cache::owner_of(&url, token.as_deref());
        Self { url, token, agent: None, limit: None, owner, reads: Reads::Server }
    }

    /// The same client on new connections: one that is open already can be dead.
    pub fn fresh(self) -> Self {
        Self { agent: Some(ureq::Agent::config_builder().http_status_as_error(false).build().into()), ..self }
    }

    /// The same client, whose calls fail after this long.
    pub fn within(self, limit: Duration) -> Self {
        Self { limit: Some(limit), ..self }
    }

    /// Whether it has a sign-in to send.
    pub fn signed_in(&self) -> bool {
        self.token.is_some()
    }

    /// The same client, which gives the last answer when the server can't be reached.
    pub fn or_kept(self) -> Self {
        Self { reads: Reads::ServerOrKept, ..self }
    }

    /// The same client, which gives only the last answers and never waits for the server.
    pub fn kept(self) -> Self {
        Self { reads: Reads::Kept, ..self }
    }

    /// The Cloudflare Access login as a way to sign in (`/access-login`): `GET` reads it, `POST`
    /// turns it on and `DELETE` off.
    pub fn access_login(&self, method: &str) -> Result<AccessLogin, RpcError> {
        let transport = |e: String| RpcError::Transport(e);
        let mut request = ureq::http::Request::builder().method(method).uri(format!("{}/access-login", self.url));
        if let Some(token) = &self.token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        for (name, value) in crate::config::access_headers() {
            request = request.header(name, value);
        }
        let request = request.body(()).map_err(|e| transport(e.to_string()))?;
        let mut response =
            self.agent.clone().unwrap_or_else(shared_agent).run(request).map_err(|e| transport(e.to_string()))?;
        if !response.status().is_success() {
            return Err(transport(format!("access-login: HTTP {}", response.status())));
        }
        let text = response.body_mut().read_to_string().map_err(|e| transport(e.to_string()))?;
        serde_json::from_str(&text).map_err(|e| transport(e.to_string()))
    }

    /// Calls a unary RPC and decodes its success value.
    pub fn call<R: Rpc>(&self, payload: &R::Payload) -> Result<R::Success, RpcError> {
        let asked = serde_json::to_value(payload).map_err(|e| RpcError::Transport(e.to_string()))?;
        let kept = || crate::cache::get(&self.owner, R::TAG, &asked).and_then(|value| decode(value).0.ok());
        if self.reads == Reads::Kept {
            return kept().ok_or_else(|| RpcError::Transport(format!("{}: no answer is kept", R::TAG)));
        }
        match self.run(R::TAG, payload, |_| true) {
            Ok(value) => {
                let answer = self.read(value.clone());
                // An answer that this build cannot read does not take the place of one it can.
                if answer.is_ok() {
                    crate::cache::put(&self.owner, R::TAG, &asked, &value);
                }
                answer.map_err(|error| RpcError::Transport(format!("{}: {error}", R::TAG)))
            }
            Err(error @ (RpcError::Transport(_) | RpcError::Defect(_))) if self.reads == Reads::ServerOrKept => {
                kept().ok_or(error)
            }
            Err(error) => Err(error),
        }
    }

    /// The threads of a project. The mark of the kept list goes out with the request, and the
    /// server sends the list only when it has another one. Use this in place of `call`, whose
    /// answer cannot leave out a kind of thing that this build does not know.
    pub fn threads(&self, project_id: &str) -> Result<Vec<ThreadSummary>, RpcError> {
        let asked = json!({ "projectId": project_id });
        let kept = || crate::cache::get(&self.owner, ListThreads::TAG, &asked).and_then(|value| decode(value).0.ok());
        if self.reads == Reads::Kept {
            return kept().ok_or_else(|| RpcError::Transport(format!("{}: no answer is kept", ListThreads::TAG)));
        }
        match self.newest_threads(project_id, &asked) {
            Err(error @ (RpcError::Transport(_) | RpcError::Defect(_))) if self.reads == Reads::ServerOrKept => {
                kept().ok_or(error)
            }
            answer => answer,
        }
    }

    fn newest_threads(&self, project_id: &str, asked: &Value) -> Result<Vec<ThreadSummary>, RpcError> {
        let ask = |known: &str| {
            let payload = ListThreadsPayload { project_id: project_id.to_owned(), known: Some(Some(known.to_owned())) };
            self.run(ListThreads::TAG, &payload, |_| true).map(threads_news)
        };
        let known = crate::cache::threads_mark(&self.owner, asked).unwrap_or_default();
        let mut news = ask(&known)?;
        if news.0.is_null() {
            let same = crate::cache::marked_threads(&self.owner, asked, &known);
            if let Some(threads) = same.and_then(|value| self.read(value).ok()) {
                return Ok(threads);
            }
            // The kept list went meanwhile, or a build that read it in another way kept it.
            news = ask("")?;
        }
        let (list, mark) = news;
        let threads =
            self.read(list.clone()).map_err(|error| RpcError::Transport(format!("{}: {error}", ListThreads::TAG)))?;
        crate::cache::put_threads(&self.owner, asked, &list, mark.as_deref());
        Ok(threads)
    }

    /// Reads a streaming RPC for at most `wait`, then stops: the items it has sent by then.
    /// A live stream (such as `WatchThread`) sends what it has at once, then waits for news.
    pub fn snapshot<R: StreamRpc>(&self, payload: &R::Payload, wait: Duration) -> Vec<R::Item> {
        let mut quick = self.clone();
        quick.agent =
            Some(ureq::Agent::config_builder().http_status_as_error(false).timeout_global(Some(wait)).build().into());
        let mut items = Vec::new();
        let _ended = quick.stream::<R>(payload, |item| {
            items.push(item);
            true
        });
        items
    }

    /// Calls a streaming RPC, handing each item to `on_item` until the server ends the stream
    /// or `on_item` returns false.
    pub fn stream<R: StreamRpc>(
        &self,
        payload: &R::Payload,
        mut on_item: impl FnMut(R::Item) -> bool,
    ) -> Result<(), RpcError> {
        self.run(R::TAG, payload, |value| match self.read(value) {
            Ok(item) => on_item(item),
            Err(_) => true,
        })
        .map(|_| ())
    }

    /// `decode`, which also notes when the app and the deployment do not fit.
    fn read<T: serde::de::DeserializeOwned>(&self, value: Value) -> Result<T, String> {
        let (answer, older) = decode(value);
        if let Some(older) = older {
            version::mismatch(&self.url, older);
        }
        answer
    }

    fn run(
        &self,
        tag: &str,
        payload: &impl serde::Serialize,
        mut on_chunk: impl FnMut(Value) -> bool,
    ) -> Result<Value, RpcError> {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed).to_string();
        let payload = serde_json::to_value(payload).map_err(|e| RpcError::Transport(e.to_string()))?;
        let request = json!({ "_tag": "Request", "id": id, "tag": tag, "payload": payload, "headers": [] });
        let mut line = request.to_string();
        line.push('\n');

        let agent = self.agent.clone().unwrap_or_else(shared_agent);
        let mut builder = agent.post(format!("{}/rpc", self.url)).header("content-type", "application/ndjson");
        if self.limit.is_some() {
            builder = builder.config().timeout_global(self.limit).build();
        }
        if let Some(token) = &self.token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        for (name, value) in crate::config::access_headers() {
            builder = builder.header(name, value);
        }
        let response = builder.send(line).map_err(|e| RpcError::Transport(e.to_string()))?;
        let status = response.status();
        if status.is_success() {
            let version = response.headers().get("x-farstep-version").and_then(|version| version.to_str().ok());
            version::answered(&self.url, version);
        }
        let mut reader = BufReader::new(response.into_body().into_reader());
        if matches!(status.as_u16(), 401 | 403) {
            return Err(RpcError::Denied(format!("{tag}: HTTP {status}")));
        }
        if !status.is_success() {
            return Err(RpcError::Transport(format!("{tag}: HTTP {status}")));
        }

        for line in reader.by_ref().lines() {
            let line = line.map_err(|e| RpcError::Transport(e.to_string()))?;
            if line.trim().is_empty() {
                continue;
            }
            let message: Message =
                serde_json::from_str(&line).map_err(|e| RpcError::Transport(format!("{tag}: {e}")))?;
            match message {
                Message::Chunk { values } => {
                    for value in values {
                        if !on_chunk(value) {
                            return Ok(Value::Null);
                        }
                    }
                }
                Message::Exit { exit: Exit::Success { value } } => {
                    // Only a connection whose answer was read to its end takes another request.
                    let _ended = std::io::copy(&mut reader, &mut std::io::sink());
                    return Ok(value);
                }
                Message::Exit { exit: Exit::Failure { cause } } => {
                    if let Some(older) = refused(&cause) {
                        version::mismatch(&self.url, older);
                    }
                    return Err(failure(cause));
                }
                Message::Defect { defect } => return Err(RpcError::Defect(defect.to_string())),
                Message::ClientProtocolError { error } => return Err(RpcError::Transport(error.to_string())),
                Message::Other => {}
            }
        }
        Err(RpcError::Transport(format!("{tag}: the stream ended without an exit")))
    }
}

/// The list in an answer of `ListThreads`, null when it did not change, and its mark. An older
/// server sends the list alone.
fn threads_news(answer: Value) -> (Value, Option<String>) {
    match answer {
        Value::Object(mut news) => {
            let mark = news.get("mark").and_then(Value::as_str).map(str::to_owned);
            (news.remove("threads").unwrap_or_default(), mark)
        }
        list => (list, None),
    }
}

/// Which side is older, when the server did not understand the request.
fn refused(cause: &[Cause]) -> Option<Older> {
    cause.iter().find_map(|entry| match entry {
        Cause::Die { defect: Value::String(why) } if why.starts_with("Unknown request tag") => Some(Older::Deployment),
        // The request lacks something that a newer server wants.
        Cause::Die { defect: Value::String(why) } if why.starts_with("Missing key") => Some(Older::App),
        _ => None,
    })
}

/// The most things that `decode` leaves out of one answer.
const MOST_UNKNOWN: usize = 200;

/// Reads an answer. A thing in a list whose kind this build does not know (serde's "unknown
/// variant") is left out, so that one new kind of entry does not empty a whole chat. Also says
/// which side is older, when the answer shows it.
fn decode<T: serde::de::DeserializeOwned>(mut value: Value) -> (Result<T, String>, Option<Older>) {
    let mut older = None;
    for _ in 0..=MOST_UNKNOWN {
        let error = match serde_path_to_error::deserialize::<_, T>(&value) {
            Ok(answer) => return (Ok(answer), older),
            Err(error) => error,
        };
        let why = error.inner().to_string();
        if why.contains("missing field") {
            return (Err(error.to_string()), Some(Older::Deployment));
        }
        if !why.contains("unknown variant") {
            return (Err(error.to_string()), older);
        }
        older = Some(Older::App);
        if !leave_out(&mut value, error.path()) {
            return (Err(error.to_string()), older);
        }
    }
    (Err("too much in it is new".into()), older)
}

/// Takes the innermost list item on `path` out of `value`. False when no list is on the path.
fn leave_out(value: &mut Value, path: &serde_path_to_error::Path) -> bool {
    use serde_path_to_error::Segment;
    let steps: Vec<_> = path.iter().collect();
    let Some(last) = steps.iter().rposition(|step| matches!(step, Segment::Seq { .. })) else { return false };
    let list = steps[..last].iter().try_fold(value, |at, step| match step {
        Segment::Seq { index } => at.get_mut(*index),
        Segment::Map { key } => at.get_mut(key.as_str()),
        // The name of a variant is in the path but not in the JSON.
        Segment::Enum { .. } | Segment::Unknown => Some(at),
    });
    match (list, steps[last]) {
        (Some(Value::Array(list)), Segment::Seq { index }) if *index < list.len() => {
            list.remove(*index);
            true
        }
        _ => false,
    }
}

fn failure(cause: Vec<Cause>) -> RpcError {
    for entry in &cause {
        if let Cause::Fail { error } = entry {
            return match serde_json::from_value::<ApiFailure>(error.clone()) {
                Ok(failure) => RpcError::Api(failure),
                Err(_) => RpcError::Defect(error.to_string()),
            };
        }
    }
    match cause.into_iter().next() {
        Some(Cause::Die { defect }) => RpcError::Defect(defect.to_string()),
        Some(Cause::Interrupt) => RpcError::Defect("interrupted".into()),
        _ => RpcError::Defect("empty cause".into()),
    }
}

/// Serde for an optional `NullOr` key: `None` leaves the key out, `Some(None)` sends null.
pub mod tristate {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<T: Serialize, S: Serializer>(value: &Option<Option<T>>, out: S) -> Result<S::Ok, S::Error> {
        match value {
            Some(inner) => inner.serialize(out),
            None => out.serialize_none(),
        }
    }

    pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        input: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(input).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{Older, decode};
    use crate::generated::contract::{Entry, GitServer, Repository};

    #[test]
    fn leaves_out_what_a_newer_deployment_added() {
        let known = json!({ "slug": "a/b", "defaultBranch": "main", "host": "github", "later": 1 });
        let new = json!({ "slug": "c/d", "defaultBranch": "main", "host": "codeberg" });
        let (read, older) = decode::<Vec<Repository>>(json!([known, new, new, known]));
        assert_eq!((read.unwrap().len(), older), (2, Some(Older::App)));

        let (read, older) = decode::<Vec<Entry>>(json!([{ "_tag": "Hologram", "id": "1", "at": 1 }]));
        assert_eq!((read.unwrap().len(), older), (0, Some(Older::App)));

        // Nothing holds it that can be left out.
        let (read, older) = decode::<GitServer>(json!({ "kind": "codeberg", "address": "x" }));
        assert!(read.is_err());
        assert_eq!(older, Some(Older::App));
    }

    #[test]
    fn an_answer_that_lacks_something_is_from_an_older_deployment() {
        let (read, older) = decode::<Repository>(json!({ "slug": "a/b" }));
        assert!(read.is_err());
        assert_eq!(older, Some(Older::Deployment));
        // A wrong type says nothing about the versions.
        let (read, older) = decode::<Vec<Repository>>(json!("no"));
        assert!(read.is_err());
        assert_eq!(older, None);
    }
}
