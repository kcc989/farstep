//! The last answers of the Api, kept between runs in the deployment's `cache.json`, so that a
//! screen opens with what it showed last time while the Api is asked again.
//!
//! The answers are kept as the server sent them: one that a newer build cannot read counts as not
//! kept. They belong to one server and one token, and go when the person signs out.

use std::collections::{BTreeMap, BTreeSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The reads that are kept: lists and usage. Messages are in `transcripts.rs`.
/// Memory and files are not kept.
const KEPT: [&str; 10] = [
    "GetCloudflareCost",
    "GetMe",
    "GetModelSettings",
    "GetProject",
    "ListCredentials",
    "ListPendingMemory",
    "ListPlanUsage",
    "ListProjects",
    "ListThreads",
    "ListUsage",
];

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    /// `owner_of` the server and token the answers came from.
    owner: String,
    /// By project (empty for what belongs to none), then by RPC.
    answers: BTreeMap<String, BTreeMap<String, Value>>,
    /// By project: the server's mark of the kept `ListThreads` (`ThreadsNews` in the contract).
    #[serde(default)]
    marks: BTreeMap<String, String>,
    /// There is news that the file does not have.
    #[serde(skip)]
    changed: bool,
}

/// By deployment (`Deployment::id`), each from when its file is read.
static CACHES: Mutex<BTreeMap<Option<String>, Cache>> = Mutex::new(BTreeMap::new());
/// Held while the file is written, so that an older copy never lands last.
static WRITING: Mutex<()> = Mutex::new(());

/// Names a server and token without holding the token. Another build may name them in another
/// way: then the cache starts again.
pub fn owner_of(url: &str, token: Option<&str>) -> String {
    let mut hasher = DefaultHasher::new();
    (url.trim_end_matches('/'), token).hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Who is signed in to this thread's deployment.
pub fn owner_now() -> String {
    owner_of(&crate::config::api_url(), crate::config::token().as_deref())
}

/// The project a request is about. What else it asks (such as to read a plan's usage again now)
/// does not change what the answer is.
fn project_of(payload: &Value) -> &str {
    payload.get("projectId").and_then(Value::as_str).unwrap_or_default()
}

impl Cache {
    fn get(&self, owner: &str, tag: &str, payload: &Value) -> Option<Value> {
        (self.owner == owner).then(|| self.answers.get(project_of(payload))?.get(tag).cloned()).flatten()
    }

    /// Returns whether the answer is news.
    fn put(&mut self, owner: &str, tag: &str, payload: &Value, answer: &Value) -> bool {
        if !KEPT.contains(&tag) {
            return false;
        }
        if self.owner != owner {
            *self = Self { owner: owner.to_owned(), ..Self::default() };
        }
        let kept = self.answers.entry(project_of(payload).to_owned()).or_default();
        if kept.get(tag) == Some(answer) {
            return false;
        }
        kept.insert(tag.to_owned(), answer.clone());
        self.changed = true;
        // A project or chat that is gone takes its answers along.
        if tag == "ListProjects"
            && let Some(projects) = answer.as_array()
        {
            let ids: BTreeSet<&str> = projects.iter().filter_map(|project| project.get("id")?.as_str()).collect();
            self.answers.retain(|id, _| id.is_empty() || ids.contains(id.as_str()));
            self.marks.retain(|id, _| ids.contains(id.as_str()));
        }
        true
    }

    /// Keeps the threads of a project with the server's mark of them. An older server gives none.
    fn put_threads(&mut self, owner: &str, payload: &Value, threads: &Value, mark: Option<&str>) {
        self.put(owner, "ListThreads", payload, threads);
        let project = project_of(payload);
        if self.marks.get(project).map(String::as_str) == mark {
            return;
        }
        match mark {
            Some(mark) => self.marks.insert(project.to_owned(), mark.to_owned()),
            None => self.marks.remove(project),
        };
        self.changed = true;
    }

    fn mark(&self, owner: &str, payload: &Value) -> Option<&str> {
        (self.owner == owner).then(|| self.marks.get(project_of(payload)).map(String::as_str)).flatten()
    }
}

/// Whether `owner` is still signed in to this thread's deployment.
fn still(owner: &str) -> bool {
    crate::config::saved_here().is_some_and(|saved| owner == crate::config::on(saved, owner_now))
}

/// Runs `act` on the deployment's cache, read from its file the first time.
fn with<T>(act: impl FnOnce(&mut Cache) -> T) -> T {
    let mut caches = CACHES.lock().unwrap_or_else(|broken| broken.into_inner());
    act(caches.entry(crate::config::here().id).or_insert_with(|| {
        crate::config::read_cache().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
    }))
}

/// The last answer to a request, if it is kept.
pub fn get(owner: &str, tag: &str, payload: &Value) -> Option<Value> {
    with(|cache| cache.get(owner, tag, payload))
}

/// Keeps an answer, unless the person signed out or changed servers since the request.
pub fn put(owner: &str, tag: &str, payload: &Value, answer: &Value) {
    if KEPT.contains(&tag) && still(owner) {
        let changed = with(|cache| cache.put(owner, tag, payload, answer));
        if tag == "ListProjects"
            && changed
            && let Some(projects) = answer.as_array()
        {
            let there = |id: &str| projects.iter().any(|project| project.get("id").and_then(Value::as_str) == Some(id));
            crate::transcripts::forget(|project, _| !there(project));
        }
    }
}

/// `put` for the threads of a project, with the server's mark of them.
pub fn put_threads(owner: &str, payload: &Value, threads: &Value, mark: Option<&str>) {
    if still(owner) {
        with(|cache| cache.put_threads(owner, payload, threads, mark));
    }
}

/// The mark of the kept threads of a project.
pub fn threads_mark(owner: &str, payload: &Value) -> Option<String> {
    with(|cache| cache.mark(owner, payload).map(str::to_owned))
}

/// The kept threads of a project, if they are still those of `mark`.
pub fn marked_threads(owner: &str, payload: &Value, mark: &str) -> Option<Value> {
    with(|cache| (cache.mark(owner, payload) == Some(mark)).then(|| cache.get(owner, "ListThreads", payload)).flatten())
}

/// Writes what is new to the file.
pub fn save() {
    let _writing = WRITING.lock().unwrap_or_else(|broken| broken.into_inner());
    let bytes = with(|cache| std::mem::take(&mut cache.changed).then(|| serde_json::to_vec(cache)));
    if let Some(Ok(bytes)) = bytes
        && let Err(e) = crate::config::write_cache(&bytes)
    {
        eprintln!("Farstep: could not save the cache: {e}");
    }
}

/// Forgets this thread's deployment, which goes from this Mac: its cache, messages and drafts.
pub fn forget() {
    let _writing = WRITING.lock().unwrap_or_else(|broken| broken.into_inner());
    let mut caches = CACHES.lock().unwrap_or_else(|broken| broken.into_inner());
    caches.remove(&crate::config::here().id);
    crate::config::remove_kept();
}

#[cfg(test)]
mod tests {
    use super::{Cache, owner_of};
    use serde_json::{Value, json};

    #[test]
    fn keeps_answers_for_one_owner_and_for_projects_that_exist() {
        let (me, other) = (owner_of("https://a.example/", Some("t1")), owner_of("https://a.example", Some("t2")));
        assert_eq!(me, owner_of("https://a.example", Some("t1")));
        let (none, of_p1) = (Value::Null, json!({ "projectId": "p1" }));
        let mut cache = Cache::default();
        cache.put(&me, "ListProjects", &none, &json!([{ "id": "p1" }]));
        cache.put(&me, "ListThreads", &of_p1, &json!(["t"]));
        cache.put(&me, "ListPlanUsage", &json!({ "refresh": true }), &json!(["plan"]));
        cache.put(&me, "WriteMemory", &of_p1, &json!("no"));

        assert_eq!(cache.get(&me, "ListThreads", &of_p1), Some(json!(["t"])));
        assert_eq!(cache.get(&me, "ListPlanUsage", &json!({ "refresh": false })), Some(json!(["plan"])));
        assert_eq!(cache.get(&me, "WriteMemory", &of_p1), None);
        assert_eq!(cache.get(&other, "ListProjects", &none), None);

        cache.put(&me, "ListProjects", &none, &json!([{ "id": "p2" }]));
        assert_eq!(cache.get(&me, "ListThreads", &of_p1), None);

        cache.put(&other, "ListUsage", &none, &json!([]));
        assert_eq!(cache.get(&me, "ListProjects", &none), None);
    }

    // A mark without its list would show old threads until the next change.
    #[test]
    fn a_mark_goes_with_its_list() {
        let (me, other) = (owner_of("https://a.example", Some("t1")), owner_of("https://a.example", Some("t2")));
        let (none, of_p1) = (Value::Null, json!({ "projectId": "p1" }));
        let mut cache = Cache::default();
        cache.put_threads(&me, &of_p1, &json!(["t"]), Some("m1"));
        assert_eq!((cache.mark(&me, &of_p1), cache.mark(&other, &of_p1)), (Some("m1"), None));

        // An older server answers now.
        cache.put_threads(&me, &of_p1, &json!(["u"]), None);
        assert_eq!(cache.mark(&me, &of_p1), None);

        cache.put_threads(&me, &of_p1, &json!(["t"]), Some("m1"));
        cache.put(&me, "ListProjects", &none, &json!([{ "id": "p2" }]));
        assert_eq!(cache.mark(&me, &of_p1), None);

        cache.put_threads(&me, &of_p1, &json!(["t"]), Some("m1"));
        cache.put(&other, "ListUsage", &none, &json!([]));
        assert_eq!(cache.mark(&me, &of_p1), None);
    }
}
