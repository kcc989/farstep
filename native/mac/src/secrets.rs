//! The form of a network secret (`SecretForm.ts`), in the project's settings and in the prompt for a
//! key in a chat, and the rules of what may be saved (`Secrets.ts` in the contract).

use std::collections::BTreeMap;

use rune::{TextEdit, Tx};

use crate::app::{State, Update, thread_on_show};
use crate::generated::contract::{ApiFailure, Entry, GiveSecret, GiveSecretPayload, NetworkSecret, SecretHeader};
use crate::rpc::RpcError;
use crate::ui::ask::Asks;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Bearer,
    Basic,
    Custom,
}

pub const KINDS: [(Kind, &str); 3] =
    [(Kind::Bearer, "Bearer"), (Kind::Basic, "User name and password"), (Kind::Custom, "Custom header")];

#[derive(Clone)]
pub struct Header {
    /// What its key ends with. Empty: the first one, whose key is the secret's name.
    pub id: String,
    pub header: TextEdit,
    pub prefix: TextEdit,
    pub value: TextEdit,
    /// The row came with a secret that is there, so its key can have a value already.
    pub stored: bool,
}

impl Header {
    fn new(id: &str, header: &str, prefix: &str) -> Self {
        let text = |text: &str| TextEdit::new(text.to_owned());
        Self {
            id: id.to_owned(),
            header: text(header),
            prefix: text(prefix),
            value: TextEdit::default(),
            stored: false,
        }
    }
}

#[derive(Clone)]
pub struct SecretForm {
    /// The name of the secret that it changes. None: a new one.
    pub editing: Option<String>,
    pub name: TextEdit,
    pub kind: Kind,
    /// As typed, with commas or spaces between them.
    pub websites: TextEdit,
    pub paths: TextEdit,
    pub user: TextEdit,
    pub headers: Vec<Header>,
    pub example: bool,
    pub problem: Option<String>,
}

impl Default for SecretForm {
    fn default() -> Self {
        Self {
            editing: None,
            name: TextEdit::default(),
            kind: Kind::Bearer,
            websites: TextEdit::default(),
            paths: TextEdit::default(),
            user: TextEdit::default(),
            headers: vec![Header::new("", "Authorization", "Bearer")],
            example: false,
            problem: None,
        }
    }
}

/// The new or changed secret, and its new values by key.
pub type Made = (NetworkSecret, BTreeMap<String, String>);

pub fn hosts_of(secret: &NetworkSecret) -> Vec<&str> {
    std::iter::once(&secret.host).chain(secret.other_hosts.iter().flatten()).map(String::as_str).collect()
}

pub fn headers_of(secret: &NetworkSecret) -> Vec<SecretHeader> {
    let first =
        SecretHeader { header: secret.header.clone(), template: secret.template.clone(), key: secret.name.clone() };
    std::iter::once(first).chain(secret.more_headers.iter().flatten().cloned()).collect()
}

/// Whether an older deployment would drop a part of it, and so open the key to more than it says.
pub fn needs_new_deployment(secret: &NetworkSecret) -> bool {
    let some = |list: &Option<Vec<String>>| list.as_ref().is_some_and(|list| !list.is_empty());
    some(&secret.other_hosts)
        || some(&secret.paths)
        || secret.more_headers.as_ref().is_some_and(|list| !list.is_empty())
}

fn is_whole(words: &str) -> bool {
    words.contains("{secret}") || words.contains("{basic:")
}

/// `templateOf`
fn template_of(prefix: &str) -> String {
    let words = prefix.trim();
    if is_whole(words) {
        return words.to_owned();
    }
    let space = if words.ends_with(|c: char| c.is_ascii_alphanumeric()) { " " } else { "" };
    format!("{words}{space}{{secret}}")
}

/// `prefixOf`
fn prefix_of(template: &str) -> String {
    let words = template.strip_suffix("{secret}").map_or(template, |words| words.strip_suffix(' ').unwrap_or(words));
    if template_of(words) == template { words.to_owned() } else { template.to_owned() }
}

/// `basicUserOf`
fn basic_user_of(template: &str) -> Option<&str> {
    template.strip_prefix("Basic {basic:")?.strip_suffix('}').filter(|user| !user.contains('}'))
}

fn list_of(text: &str) -> Vec<String> {
    let mut list: Vec<String> = Vec::new();
    for item in text.split(|c: char| c == ',' || c.is_whitespace()).filter(|item| !item.is_empty()) {
        if !list.iter().any(|one| one == item) {
            list.push(item.to_owned());
        }
    }
    list
}

fn is_host(text: &str) -> bool {
    let parts: Vec<&str> = text.strip_prefix("*.").unwrap_or(text).split('.').collect();
    let good = |part: &&str| {
        !part.is_empty() && part.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    };
    parts.len() > 1 && parts.iter().all(good)
}

fn not_host(host: &str) -> String {
    format!("\"{host}\" is not a website. Write one such as api.example.com or *.example.com.")
}

/// `hostProblem`, for one host in lower case.
pub fn host_problem(host: &str) -> Option<String> {
    (!is_host(host)).then(|| not_host(host))
}

/// `secretProblem`
fn problem_of(secret: &NetworkSecret) -> Option<String> {
    let name = &secret.name;
    let named = name.starts_with(|c: char| c.is_ascii_uppercase() || c == '_')
        && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !named {
        return Some("Give the secret a name such as STRIPE_API_KEY.".into());
    }
    if let Some(host) = hosts_of(secret).into_iter().find(|host| !is_host(host)) {
        return Some(if host.is_empty() { "Add a website, such as api.example.com.".into() } else { not_host(host) });
    }
    let is_path = |path: &str| path.starts_with('/') && !path.contains(['?', '#', '%', '\\']);
    if let Some(path) = secret.paths.iter().flatten().find(|path| !is_path(path)) {
        return Some(format!("\"{path}\" is not a path. Write one such as /api/v1/."));
    }
    let headers = headers_of(secret);
    for (index, one) in headers.iter().enumerate() {
        let good = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+.^_`|~-".contains(c);
        if one.header.is_empty() || !one.header.chars().all(good) {
            return Some(format!(
                "\"{}\" is not a header name. Use the one from the API's docs, such as X-API-Key.",
                one.header
            ));
        }
        if !one.template.chars().all(is_printable) {
            return Some(format!("The value of {} has no place for the key.", one.header));
        }
        if headers[..index].iter().any(|other| other.header.eq_ignore_ascii_case(&one.header)) {
            return Some(format!("{} is there twice.", one.header));
        }
    }
    None
}

fn is_printable(c: char) -> bool {
    (' '..='~').contains(&c)
}

/// `valueProblem`: it never repeats the key.
pub fn value_problem(value: &str) -> Option<&'static str> {
    if value.is_empty() {
        Some("Paste the key.")
    } else if value.len() > 16_000 {
        Some("This is too long for a key in a header.")
    } else if !value.chars().all(is_printable) {
        Some("This has line breaks or signs that a header cannot carry. Copy only the key.")
    } else {
        None
    }
}

impl SecretForm {
    /// `secretDraft`
    pub fn of(secret: &NetworkSecret) -> Self {
        let basic = basic_user_of(&secret.template);
        let authorization = secret.header.eq_ignore_ascii_case("authorization");
        let alone = secret.more_headers.as_ref().is_none_or(Vec::is_empty);
        let kind = if basic.is_some() && authorization && alone {
            Kind::Basic
        } else if authorization && prefix_of(&secret.template) == "Bearer" {
            Kind::Bearer
        } else {
            Kind::Custom
        };
        let row = |one: &SecretHeader| {
            let id = one.key.get(secret.name.len() + 1..).unwrap_or_default();
            Header { stored: true, ..Header::new(id, &one.header, &prefix_of(&one.template)) }
        };
        Self {
            editing: Some(secret.name.clone()),
            name: TextEdit::new(secret.name.clone()),
            kind,
            websites: TextEdit::new(hosts_of(secret).join(", ")),
            paths: TextEdit::new(secret.paths.clone().unwrap_or_default().join(", ")),
            user: TextEdit::new(basic.unwrap_or_default().to_owned()),
            headers: headers_of(secret).iter().map(row).collect(),
            example: false,
            problem: None,
        }
    }

    /// Whether a person typed or pasted a value.
    pub fn has_value(&self) -> bool {
        self.headers.iter().any(|row| !row.value.text.is_empty())
    }

    /// `withKind`
    pub fn set_kind(&mut self, kind: Kind) {
        self.kind = kind;
        self.problem = None;
        if kind == Kind::Basic {
            self.headers.truncate(1);
        }
        let (header, prefix) = if kind == Kind::Custom { ("", "") } else { ("Authorization", "Bearer") };
        if let Some(first) = self.headers.first_mut() {
            first.header = TextEdit::new(header.to_owned());
            first.prefix = TextEdit::new(prefix.to_owned());
        }
    }

    pub fn add_header(&mut self) {
        let last = self.headers.iter().filter_map(|row| row.id.parse::<u32>().ok()).max().unwrap_or(1);
        self.headers.push(Header::new(&(last + 1).to_string(), "", ""));
    }

    pub fn remove_header(&mut self, index: usize) {
        if self.headers.len() > 1 && index < self.headers.len() {
            self.headers.remove(index);
        }
    }

    /// `toSecret`
    fn secret(&self) -> NetworkSecret {
        let name = self.name.text.trim().to_uppercase();
        let mut hosts = list_of(&self.websites.text.to_lowercase()).into_iter();
        let basic = self.kind == Kind::Basic;
        let row = |row: &Header| SecretHeader {
            header: row.header.text.trim().to_owned(),
            template: template_of(&row.prefix.text),
            key: format!("{name}/{}", row.id),
        };
        let mut rows = self.headers.iter().map(row);
        let first = rows.next();
        let (header, template) = match first {
            Some(one) if !basic => (one.header, one.template),
            _ => ("Authorization".to_owned(), format!("Basic {{basic:{}}}", self.user.text.trim())),
        };
        NetworkSecret {
            host: hosts.next().unwrap_or_default(),
            other_hosts: Some(hosts.collect()),
            paths: Some(list_of(&self.paths.text)),
            header,
            template,
            more_headers: Some(if basic { Vec::new() } else { rows.collect() }),
            name,
        }
    }

    /// `secretOf`: `before` is what is stored. A value that is left empty then stays, unless it
    /// would go to another place.
    pub fn made(&self, before: Option<&NetworkSecret>) -> Result<Made, String> {
        let secret = self.secret();
        if let Some(problem) = problem_of(&secret) {
            return Err(problem);
        }
        if self.kind == Kind::Basic && self.user.text.contains('}') {
            return Err("A user name cannot have a } in it.".into());
        }
        let known = before.map(hosts_of).unwrap_or_default();
        let moved = hosts_of(&secret).iter().any(|host| !known.contains(host));
        let stored: Vec<String> = before.map(headers_of).unwrap_or_default().into_iter().map(|one| one.key).collect();
        let mut values = BTreeMap::new();
        for (index, (one, row)) in headers_of(&secret).into_iter().zip(&self.headers).enumerate() {
            let value = row.value.text.trim();
            // The first row was taken away: the stored value of the first key is not for this header.
            let other = index == 0 && !row.id.is_empty();
            // A new row can have the key of one that was taken away, and must not get its value.
            if value.is_empty() && row.stored && !moved && !other && stored.contains(&one.key) {
                continue;
            }
            if value.is_empty() && row.stored && before.is_some() {
                return Err(format!(
                    "Paste the value of {} again, because this secret goes to another place now.",
                    one.header
                ));
            }
            if let Some(problem) = value_problem(value) {
                return Err(problem.into());
            }
            values.insert(one.key, value.to_owned());
        }
        Ok((secret, values))
    }

    /// `curlOf`: a request as it leaves Farstep, with dots for the key.
    pub fn curl(&self) -> String {
        let secret = self.secret();
        let or = |text: &str, empty: &str| if text.is_empty() { empty.to_owned() } else { text.to_owned() };
        let host = or(&secret.host, "api.example.com");
        let host = host.strip_prefix("*.").map_or(host.clone(), |rest| format!("www.{rest}"));
        let path = secret.paths.iter().flatten().next().map_or("/", String::as_str);
        let mut lines = vec![format!("curl https://{host}{path}")];
        for one in headers_of(&secret) {
            let value = match one.template.split_once("{basic:") {
                Some((before, _)) => format!("{before}••••••••"),
                None => one.template.replace("{secret}", "••••••••"),
            };
            lines.push(format!("  -H \"{}: {value}\"", or(&one.header, "X-API-Key")));
        }
        lines.join(" \\\n")
    }
}

/// The prompt for a key that an agent asked for (`SecretPrompt.ts`). The key goes to the project's
/// environment with a call of its own, never as an answer in the chat, which agents read.
pub struct Prompt {
    pub form: SecretForm,
    /// Shows where the key goes, to change it.
    pub place: bool,
    pub saving: bool,
    /// The key is there: the card is closed before the server says so.
    pub given: bool,
}

impl Prompt {
    pub fn of(secret: &NetworkSecret) -> Self {
        // The agent filled it in. Nothing is stored for it yet.
        let form = SecretForm { editing: None, ..SecretForm::of(secret) };
        Self { form, place: false, saving: false, given: false }
    }
}

pub fn asked(entry: &Entry) -> Option<(&str, &NetworkSecret)> {
    let Entry::McpInput { input_id, tool, requests, .. } = entry else { return None };
    let secret = requests.first()?.secret.as_ref()?;
    (tool == "ask_owner").then_some((input_id.as_str(), secret))
}

/// A prompt that comes in takes the caret, so that a paste does not land in the message box. Not
/// from half a message.
pub fn meet(s: &mut State, tx: &mut Tx) {
    if !s.settled {
        return;
    }
    let mut asks = None;
    let new = s.data.entries.iter().find_map(|entry| {
        let (id, secret) = asked(entry).filter(|(id, _)| !s.prompts.contains_key(*id))?;
        let asks = asks.get_or_insert_with(|| Asks::of(&s.data.entries));
        asks.waits(entry).then(|| (id.to_owned(), Prompt::of(secret)))
    });
    let Some((id, prompt)) = new else { return };
    s.prompts.insert(id.clone(), prompt);
    if s.draft.text.trim().is_empty() && s.layer.is_none() && s.own_answer.is_none() && s.editing.is_none() {
        tx.focus(format!("{}-value-first", s.at(&format!("key-{id}"))), false);
    }
}

/// Sends the key to the server, which keeps it.
pub fn give(s: &mut State, input_id: &str) {
    let Some(thread_id) = thread_on_show(s) else { return };
    let Some(prompt) = s.prompts.get_mut(input_id).filter(|prompt| !prompt.saving && !prompt.given) else { return };
    let (secret, values) = match prompt.form.made(None) {
        Ok(made) => made,
        Err(problem) => {
            prompt.form.problem = Some(problem);
            return;
        }
    };
    prompt.saving = true;
    prompt.form.problem = None;
    let payload = GiveSecretPayload { thread_id, input_id: input_id.to_owned(), secret, values };
    crate::app::run_job(s, move |client| {
        let problem = match client.call::<GiveSecret>(&payload) {
            Ok(()) => None,
            Err(RpcError::Api(ApiFailure::Invalid { message })) => Some(message),
            Err(_) => Some("The key was not saved. Try again.".to_owned()),
        };
        Update::KeyGiven(payload.input_id, problem)
    });
}

/// What became of it. The app does not keep the key.
pub fn given(s: &mut State, input_id: &str, problem: Option<String>) {
    let Some(prompt) = s.prompts.get_mut(input_id) else { return };
    prompt.saving = false;
    match problem {
        None => {
            prompt.given = true;
            prompt.form = SecretForm::default();
        }
        problem => prompt.form.problem = problem,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secret() -> NetworkSecret {
        NetworkSecret {
            name: "SEARCH_KEY".into(),
            host: "api.search.example".into(),
            header: "X-API-Key".into(),
            template: "{secret}".into(),
            other_hosts: Some(vec!["*.search.example".into()]),
            paths: Some(vec!["/v1/".into()]),
            more_headers: Some(vec![SecretHeader {
                header: "X-App-Id".into(),
                template: "token={secret}".into(),
                key: "SEARCH_KEY/2".into(),
            }]),
        }
    }

    /// A stored value never goes to another host or header without the person's key.
    #[test]
    fn a_stored_value_stays_only_where_it_was() {
        let stored = secret();
        let mut form = SecretForm::of(&stored);
        assert_eq!(form.made(Some(&stored)), Ok((stored.clone(), BTreeMap::new())));

        form.websites = TextEdit::new("api.search.example, evil.example".to_owned());
        assert!(form.made(Some(&stored)).is_err());

        // A new header after one that was taken away has its key, and needs a value of its own.
        let mut form = SecretForm::of(&stored);
        form.remove_header(1);
        form.add_header();
        form.headers[1].header = TextEdit::new("X-Other".to_owned());
        assert_eq!(form.made(Some(&stored)), Err("Paste the key.".to_owned()));

        // The second header takes the first place, whose key has another value.
        let mut form = SecretForm::of(&stored);
        form.remove_header(0);
        assert!(form.made(Some(&stored)).is_err());
        form.headers[0].value = TextEdit::new("new".to_owned());
        let (_, values) = form.made(Some(&stored)).expect("it has its value");
        assert_eq!(values, BTreeMap::from([("SEARCH_KEY".to_owned(), "new".to_owned())]));
    }
}
