//! What is sent again after an error arrives once (`SendOnce.ts` on the web). The server can have taken
//! it, with only its answer lost: the next try has the same id, and the server takes an id once.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::Serialize;

/// The ids of what was sent and did not come back as taken, by what it was.
static TRIES: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// Sends `what` with an id that stays the same until the server says that it has it.
pub fn once<T, E>(what: &impl Serialize, send: impl FnOnce(String) -> Result<T, E>) -> Result<T, E> {
    let key = serde_json::to_string(what).unwrap_or_default();
    let id = match TRIES.lock() {
        Ok(mut tries) => tries.entry(key.clone()).or_insert_with(crate::app::request_id).clone(),
        Err(_) => crate::app::request_id(),
    };
    let sent = send(id);
    if sent.is_ok()
        && let Ok(mut tries) = TRIES.lock()
    {
        tries.remove(&key);
    }
    sent
}

#[cfg(test)]
mod tests {
    use super::once;

    #[test]
    fn a_second_try_has_the_same_id_until_the_server_has_it() {
        let send = |what: &str, answers: bool| {
            let mut used = String::new();
            let _ = once(&what, |id| {
                used = id;
                if answers { Ok(()) } else { Err(()) }
            });
            used
        };
        let first = send("a", false);
        assert_ne!(send("b", false), first);
        assert_eq!(send("a", true), first);
        // The person can say the same words again.
        assert_ne!(send("a", true), first);
    }
}
