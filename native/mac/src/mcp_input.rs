//! A server's request for input (MCP elicitation and sampling): what each form asks, what the
//! person has typed so far, and the answer (`McpInputCard` in the web app's `McpThread.ts`).

use std::collections::{BTreeMap, HashMap, HashSet};

use rune::TextEdit;
use serde_json::Value;

use crate::app::{State, Update};
use crate::generated::contract::{
    AnswerMcpInput, AnswerMcpInputPayload, EntryMcpInputDoneAction, McpInputAnswer, McpInputAnswerContent,
    McpInputRequest, McpInputRequestMode,
};
use crate::generated::num::Num;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Text,
    Number,
    Integer,
    Boolean,
    Select,
    Multi,
}

/// One field of a form, read from its JSON Schema.
#[derive(Debug, Clone, PartialEq)]
pub struct Field {
    pub name: String,
    pub title: String,
    pub hint: Option<String>,
    pub required: bool,
    pub kind: Kind,
    /// The values to choose from, with their labels.
    pub options: Vec<(String, String)>,
    /// What the field holds before the person changes it, as `Answering` keeps it.
    pub first: String,
}

/// What the person did so far on one request.
#[derive(Default)]
pub struct Answering {
    /// The text of each field changed, by request key and field name: `true` or `false` for a
    /// checkbox, one line for each choice of a list.
    values: HashMap<(String, String), TextEdit>,
    /// The requests whose page the person opened.
    pub opened: HashSet<String>,
    pub sent: bool,
    pub error: Option<String>,
}

impl Answering {
    pub fn edit(&mut self, key: &str, field: &Field) -> &mut TextEdit {
        let at = (key.to_owned(), field.name.clone());
        self.values.entry(at).or_insert_with(|| TextEdit::new(field.first.clone()))
    }

    pub fn value(&self, key: &str, field: &Field) -> TextEdit {
        let at = (key.to_owned(), field.name.clone());
        self.values.get(&at).cloned().unwrap_or_else(|| TextEdit::new(field.first.clone()))
    }

    pub fn set(&mut self, key: &str, field: &Field, value: String) {
        *self.edit(key, field) = TextEdit::new(value);
    }

    /// Takes a choice of a list, or puts it back.
    pub fn flip(&mut self, key: &str, field: &Field, option: &str) {
        let text = self.value(key, field).text.to_string();
        let mut chosen: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
        match chosen.iter().position(|line| *line == option) {
            Some(at) => drop(chosen.remove(at)),
            None => chosen.push(option),
        }
        self.set(key, field, chosen.join("\n"));
    }
}

fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(on) => Some(on.to_string()),
        Value::Array(items) => Some(items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")),
        _ => None,
    }
}

/// The choices of `titled` (`[{const, title}]`), else of `enum` with its `enumNames`.
fn options_of(spec: &Value, titled: &str) -> Option<Vec<(String, String)>> {
    if let Some(items) = spec[titled].as_array() {
        let option = |item: &Value| {
            let value = item["const"].as_str()?;
            Some((value.to_owned(), item["title"].as_str().unwrap_or(value).to_owned()))
        };
        return Some(items.iter().filter_map(option).collect());
    }
    let values = spec["enum"].as_array()?;
    let option = |(index, value): (usize, &Value)| {
        let value = value.as_str()?;
        Some((value.to_owned(), spec["enumNames"][index].as_str().unwrap_or(value).to_owned()))
    };
    Some(values.iter().enumerate().filter_map(option).collect())
}

/// The fields of a form, in the order the server gave them (`fieldsOf`).
pub fn fields_of(schema: Option<&str>) -> Vec<Field> {
    let Some(schema) = schema.and_then(|text| serde_json::from_str::<Value>(text).ok()) else { return Vec::new() };
    let Some(properties) = schema["properties"].as_object() else { return Vec::new() };
    let required: Vec<&str> = schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let field = |(name, spec): (&String, &Value)| {
        let kind = spec["type"].as_str().unwrap_or_default();
        let (kind, options) = match (kind, options_of(&spec["items"], "anyOf"), options_of(spec, "oneOf")) {
            ("array", Some(many), _) => (Kind::Multi, many),
            (_, _, Some(one)) => (Kind::Select, one),
            ("boolean", ..) => (Kind::Boolean, Vec::new()),
            ("integer", ..) => (Kind::Integer, Vec::new()),
            ("number", ..) => (Kind::Number, Vec::new()),
            _ => (Kind::Text, Vec::new()),
        };
        let empty = if kind == Kind::Boolean { "false" } else { "" };
        Field {
            name: name.clone(),
            title: spec["title"].as_str().unwrap_or(name).to_owned(),
            hint: spec["description"].as_str().map(str::to_owned),
            required: required.contains(&name.as_str()),
            kind,
            options,
            first: text_of(&spec["default"]).unwrap_or_else(|| empty.to_owned()),
        }
    };
    properties.iter().map(field).collect()
}

/// A form's answer, or the first problem (`contentOf`).
fn content_of(
    request: &McpInputRequest,
    answering: &Answering,
) -> Result<BTreeMap<String, McpInputAnswerContent>, String> {
    let mut content = BTreeMap::new();
    for field in fields_of(request.schema.as_deref()) {
        let raw = answering.value(&request.key, &field).text.to_string();
        if raw.trim().is_empty() && field.kind != Kind::Boolean {
            if field.required {
                return Err(format!("{} is required.", field.title));
            }
            continue;
        }
        let value = match field.kind {
            Kind::Boolean => McpInputAnswerContent::V2(raw == "true"),
            Kind::Number | Kind::Integer => {
                let whole = field.kind == Kind::Integer;
                let number = raw.trim().parse::<f64>().ok().filter(|n| n.is_finite() && (!whole || n.fract() == 0.0));
                let kind = if whole { "integer" } else { "number" };
                McpInputAnswerContent::V1(Num(number.ok_or(format!("{} must be a {kind}.", field.title))?))
            }
            Kind::Multi => {
                McpInputAnswerContent::V3(raw.lines().filter(|line| !line.is_empty()).map(str::to_owned).collect())
            }
            Kind::Text | Kind::Select => McpInputAnswerContent::V0(raw),
        };
        content.insert(field.name, value);
    }
    Ok(content)
}

/// The answer to every part of the request, or the first problem in its forms.
fn answers_of(requests: &[McpInputRequest], answering: &Answering) -> Result<BTreeMap<String, McpInputAnswer>, String> {
    use EntryMcpInputDoneAction::{Accept, Decline};
    let answer = |request: &McpInputRequest| {
        let (action, content) = match request.mode {
            // A page that the person never opened was not agreed to.
            McpInputRequestMode::Url if !answering.opened.contains(&request.key) => (Decline, None),
            McpInputRequestMode::Url | McpInputRequestMode::Sampling => (Accept, None),
            McpInputRequestMode::Form => (Accept, Some(content_of(request, answering)?)),
        };
        Ok((request.key.clone(), McpInputAnswer { action, content }))
    };
    requests.iter().map(answer).collect()
}

/// The site of a page that a server wants opened. Only web pages open; the site is what comes
/// after any name in the address, so `https://bank.example@evil.example` says `evil.example`.
pub fn site_of(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '\\', '?', '#']).next()?.rsplit('@').next()?;
    (!host.is_empty()).then_some(host)
}

/// Sends what the person filled in.
pub fn submit(s: &mut State, input_id: &str, requests: &[McpInputRequest]) {
    let answering = s.inputs.entry(input_id.to_owned()).or_default();
    match answers_of(requests, answering) {
        Ok(answers) => send(s, input_id, answers),
        Err(problem) => answering.error = Some(problem),
    }
}

/// Answers the agent's own question (`ask_owner`) with one of its choices.
pub fn choose(s: &mut State, input_id: &str, choice: &str) {
    let content = BTreeMap::from([("answer".to_owned(), McpInputAnswerContent::V0(choice.to_owned()))]);
    let answer = McpInputAnswer { action: EntryMcpInputDoneAction::Accept, content: Some(content) };
    send(s, input_id, BTreeMap::from([("answer".to_owned(), answer)]));
}

/// Declines every part of the request.
pub fn decline(s: &mut State, input_id: &str, requests: &[McpInputRequest]) {
    let no = |request: &McpInputRequest| {
        (request.key.clone(), McpInputAnswer { action: EntryMcpInputDoneAction::Decline, content: None })
    };
    send(s, input_id, requests.iter().map(no).collect());
}

fn send(s: &mut State, input_id: &str, answers: BTreeMap<String, McpInputAnswer>) {
    let Some(thread_id) = crate::app::asked_by(s, input_id) else { return };
    let answering = s.inputs.entry(input_id.to_owned()).or_default();
    if answering.sent {
        return;
    }
    answering.sent = true;
    answering.error = None;
    let payload = AnswerMcpInputPayload { thread_id, input_id: input_id.to_owned(), answers };
    crate::app::run_jobs(s, move |client, news| {
        if client.call::<AnswerMcpInput>(&payload).is_err() {
            news(Update::InputFailed(payload.input_id));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form() -> McpInputRequest {
        McpInputRequest {
            key: "details".into(),
            mode: McpInputRequestMode::Form,
            message: "Which?".into(),
            url: None,
            choices: None,
            secret: None,
            schema: Some(
                r#"{"properties":{
                    "team":{"type":"string","title":"Team","enum":["WEB","API"],"enumNames":["Web","Api"]},
                    "priority":{"type":"integer","title":"Priority"},
                    "notify":{"type":"boolean","default":true},
                    "labels":{"type":"array","items":{"anyOf":[{"const":"bug","title":"Bug"},{"const":"ui"}]}},
                    "note":{"type":"string"}},"required":["team"]}"#
                    .into(),
            ),
        }
    }

    #[test]
    fn a_form_becomes_the_answer_the_web_sends() {
        let request = form();
        let fields = fields_of(request.schema.as_deref());
        let names: Vec<_> = fields.iter().map(|field| (field.name.as_str(), field.kind)).collect();
        assert_eq!(
            names,
            [
                ("team", Kind::Select),
                ("priority", Kind::Integer),
                ("notify", Kind::Boolean),
                ("labels", Kind::Multi),
                ("note", Kind::Text)
            ]
        );
        assert_eq!(fields[0].options[1], ("API".to_owned(), "Api".to_owned()));

        let mut answering = Answering::default();
        let requests = [request];
        assert_eq!(answers_of(&requests, &answering), Err("Team is required.".into()));
        answering.set("details", &fields[0], "API".into());
        answering.set("details", &fields[1], "1.5".into());
        assert_eq!(answers_of(&requests, &answering), Err("Priority must be a integer.".into()));
        answering.set("details", &fields[1], "2".into());
        for option in ["bug", "ui", "bug"] {
            answering.flip("details", &fields[3], option);
        }
        let answers = answers_of(&requests, &answering).unwrap();
        assert_eq!(
            serde_json::to_value(&answers).unwrap(),
            serde_json::json!({ "details": { "action": "accept", "content": {
                "team": "API", "priority": 2.0, "notify": true, "labels": ["ui"]
            } } })
        );
    }

    #[test]
    fn a_page_counts_only_when_opened_and_shows_its_real_site() {
        let page = McpInputRequest { mode: McpInputRequestMode::Url, schema: None, ..form() };
        let mut answering = Answering::default();
        let action =
            |answering: &Answering| answers_of(std::slice::from_ref(&page), answering).unwrap()["details"].action;
        assert_eq!(action(&answering), EntryMcpInputDoneAction::Decline);
        answering.opened.insert("details".into());
        assert_eq!(action(&answering), EntryMcpInputDoneAction::Accept);

        assert_eq!(site_of("https://linear.app/oauth?x=1"), Some("linear.app"));
        assert_eq!(site_of("https://bank.example@evil.example/"), Some("evil.example"));
        assert_eq!(site_of("file:///etc/passwd"), None);
    }
}
