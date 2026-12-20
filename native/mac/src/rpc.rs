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

use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::generated::contract::{ApiFailure, Rpc, StreamRpc};

/// Why a call did not return its success value.
#[derive(Debug)]
pub enum RpcError {
    /// The server answered with a typed failure from the contract.
    Api(ApiFailure),
    /// The handler died or was interrupted; the text is the defect.
    Defect(String),
    /// The request did not reach the server, or the answer was not the protocol.
    Transport(String),
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcError::Api(failure) => write!(f, "{failure:?}"),
            RpcError::Defect(text) => write!(f, "server defect: {text}"),
            RpcError::Transport(text) => write!(f, "{text}"),
        }
    }
}

/// A client for one Api Worker and owner token.
#[derive(Clone)]
pub struct Client {
    url: String,
    token: Option<String>,
    agent: ureq::Agent,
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

impl Client {
    pub fn new(url: impl Into<String>, token: Option<String>) -> Self {
        let agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
        Self { url: url.into().trim_end_matches('/').to_owned(), token, agent }
    }

    /// Calls a unary RPC and decodes its success value.
    pub fn call<R: Rpc>(&self, payload: &R::Payload) -> Result<R::Success, RpcError> {
        let value = self.run(R::TAG, payload, |_| true)?;
        serde_json::from_value(value).map_err(|error| RpcError::Transport(format!("{}: {error}", R::TAG)))
    }

    /// Reads a streaming RPC for at most `wait`, then stops: the items it has sent by then.
    /// A live stream (such as `WatchThread`) sends what it has at once, then waits for news.
    pub fn snapshot<R: StreamRpc>(&self, payload: &R::Payload, wait: std::time::Duration) -> Vec<R::Item> {
        let mut quick = self.clone();
        quick.agent =
            ureq::Agent::config_builder().http_status_as_error(false).timeout_global(Some(wait)).build().into();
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
        self.run(R::TAG, payload, |value| match serde_json::from_value(value) {
            Ok(item) => on_item(item),
            Err(_) => true,
        })
        .map(|_| ())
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

        let mut builder = self.agent.post(format!("{}/rpc", self.url)).header("content-type", "application/ndjson");
        if let Some(token) = &self.token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        for (name, value) in crate::config::access_headers() {
            builder = builder.header(name, value);
        }
        let response = builder.send(line).map_err(|e| RpcError::Transport(e.to_string()))?;
        let status = response.status();
        let reader = BufReader::new(response.into_body().into_reader());
        if !status.is_success() {
            return Err(RpcError::Transport(format!("{tag}: HTTP {status}")));
        }

        for line in reader.lines() {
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
                Message::Exit { exit: Exit::Success { value } } => return Ok(value),
                Message::Exit { exit: Exit::Failure { cause } } => return Err(failure(cause)),
                Message::Defect { defect } => return Err(RpcError::Defect(defect.to_string())),
                Message::ClientProtocolError { error } => return Err(RpcError::Transport(error.to_string())),
                Message::Other => {}
            }
        }
        Err(RpcError::Transport(format!("{tag}: the stream ended without an exit")))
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
