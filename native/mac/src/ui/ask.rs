//! The card that waits for the person: a call to allow (`ApprovalCard`), or the agent's own
//! question (`AskCard.ts`). Each choice is a row with the number key that picks it, and the last
//! row takes the person's own words.

use std::collections::HashMap;

use super::parts::Words as _;
use rune::{El, ScrollSpec, TextStyle, Tx, col, el, row, text_input};

use serde_json::Value;

use super::look::project_link;
use super::merging::grant_asked;
use super::parts::{TEXT_BOX, button, elevate, icon, label, quiet_button, underlined, user_message};
use super::prose::{prose, words_to_allow, written_words};

use crate::app::{State, answer_approval, answer_with};
use crate::beside::{self, on_side};
use crate::generated::color::Rgba;
use crate::generated::contract::{
    AskCard, AskCardThread, AskChoice, AskFact, AskFactTone, Entry, EntryApprovalDoneDecision, EntryMcpInputDoneAction,
    McpInputRequest, McpInputRequestMode, ProjectRef, ThreadAsk, ThreadAskKind, ThreadKind, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::mcp_input::{choose, decline, fields_of};
use crate::replies::snippet;
use crate::theme::{mono, sans};

/// The tool name of a plan in chats from before plan mode was removed (`PLAN_KEY`).
const PLAN_KEY: &str = "plan";

/// `ALWAYS_ASKED`: tools the owner is asked about each time.
const ALWAYS_ASKED: [&str; 11] = [
    "mcp__project__workflow_push",
    "mcp__project__change_merge",
    "mcp__project__settings_update",
    "mcp__project__network_request",
    "mcp__project__merge_grant",
    "mcp__project__extension_install",
    "mcp__project__extension_remove",
    "mcp__project__reviewer_test_start",
    "mcp__project__reviewer_rule_suggest",
    "mcp__project__deploy_start",
    "mcp__project__message_project",
];

/// `TOOL_KEYS`, for a question from a server that did not write a card.
const TOOL_LABELS: [(&str, &str); 21] = [
    ("mcp__project__workflow_push", "Push a change to GitHub workflow files"),
    ("mcp__project__change_merge", "Merge this change"),
    ("mcp__project__merge_grant", "Merge finished changes without asking"),
    ("mcp__project__settings_update", "Change the project's settings"),
    ("mcp__project__network_request", "Allow a blocked address"),
    ("mcp__project__extension_install", "Install an extension"),
    ("mcp__project__extension_remove", "Remove an extension"),
    ("mcp__project__reviewer_test_start", "Test a review agent on past bugs"),
    ("mcp__project__reviewer_rule_suggest", "Change the rules of a review agent"),
    ("mcp__project__deploy_start", "Run a failed deploy again"),
    ("mcp__project__message_project", "Message another project"),
    ("bash", "Run shell commands"),
    ("edit", "Edit and write files"),
    ("read", "Read files"),
    ("web_search", "Search the web"),
    ("web_fetch", "Fetch web pages"),
    ("code_mode", "Run small programs that call the connected tools"),
    ("github", "Read GitHub (issues, pull requests, code)"),
    ("github_write", "Change GitHub (push, pull requests, comments, reviews)"),
    ("linear", "Read Linear (issues, projects, comments)"),
    ("linear_write", "Change Linear (create and update issues, comment)"),
];

/// Whether an entry is a card that this file draws.
pub fn asks(entry: &Entry) -> bool {
    match entry {
        Entry::Approval { .. } => true,
        Entry::McpInput { tool, requests, .. } => tool == "ask_owner" && !requests.is_empty(),
        _ => false,
    }
}

/// What an entry with an answer shows.
pub enum Answer<'a> {
    /// The card that it answers, which stands where the person gave the answer (`asksOf`).
    Card(&'a Entry),
    /// The id of a card that is not loaded here, and the person's words.
    Words(&'a str, &'a str),
}

/// The cards of a chat and what ended them, by the id of the card. Each view of the chat asks this for
/// every card, so the entries are searched once.
#[derive(Default)]
pub struct Asks<'a> {
    cards: HashMap<&'a str, &'a Entry>,
    /// The last answer in words, and its entry.
    said: HashMap<&'a str, (&'a Entry, &'a str)>,
    approvals: HashMap<&'a str, EntryApprovalDoneDecision>,
    /// Questions that nobody answered: how each was settled in another place, when that is known.
    withdrawn: HashMap<&'a str, &'a str>,
    inputs: HashMap<&'a str, EntryMcpInputDoneAction>,
}

impl<'a> Asks<'a> {
    pub fn of(entries: &'a [Entry]) -> Self {
        let mut all = Self::default();
        for entry in entries {
            if asks(entry) {
                all.cards.entry(id_of(entry)).or_insert(entry);
            }
            if let Some((id, words)) = said(entry) {
                all.said.insert(id, (entry, words));
            }
            match entry {
                Entry::ApprovalDone { approval_id, decision, over, withdrawn, .. } => {
                    all.approvals.entry(approval_id).or_insert(*decision);
                    if *withdrawn == Some(true) {
                        all.withdrawn.entry(approval_id).or_insert(over.as_deref().unwrap_or("No longer needed"));
                    }
                }
                Entry::McpInputDone { input_id, action, .. } => {
                    all.inputs.entry(input_id).or_insert(*action);
                }
                _ => {}
            }
        }
        all
    }

    pub fn answer(&self, done: &'a Entry) -> Option<Answer<'a>> {
        let (id, words) = said(done)?;
        let Some(card) = self.cards.get(id) else { return Some(Answer::Words(id, words)) };
        // The last one counts, so that a card is there once.
        self.said.get(id).is_some_and(|(last, _)| std::ptr::eq(*last, done)).then_some(Answer::Card(card))
    }

    /// The person's answer to a card, in words. Such a card is not at the place of its question.
    pub fn answered(&self, entry: &Entry) -> Option<&'a str> {
        self.said.get(id_of(entry)).map(|(_, words)| *words)
    }

    /// Whether an entry is a card that waits for the person. It stands at the end of the chat, where
    /// they look (`waitsHere`).
    pub fn waits(&self, entry: &Entry) -> bool {
        match entry {
            Entry::Approval { approval_id: id, .. } => !self.approvals.contains_key(id.as_str()),
            Entry::McpInput { input_id: id, .. } => !self.inputs.contains_key(id.as_str()),
            _ => false,
        }
    }

    /// How a card was closed: the words for that, from a server that does not say the answer.
    fn closed(&self, s: &State, entry: &Entry) -> Option<&'a str> {
        let id = id_of(entry);
        if let Some(words) = self.withdrawn.get(id) {
            return Some(words);
        }
        let words = |decision| match decision {
            EntryApprovalDoneDecision::Once => "Allowed once",
            EntryApprovalDoneDecision::Always => "Allowed in this chat",
            EntryApprovalDoneDecision::Deny => "Denied",
        };
        match entry {
            Entry::Approval { .. } => self.approvals.get(id).or_else(|| s.approvals_sent.get(id)).copied().map(words),
            _ => (self.inputs.get(id).copied())
                .or_else(|| s.inputs.get(id)?.sent.then_some(EntryMcpInputDoneAction::Accept))
                .map(|action| if action == EntryMcpInputDoneAction::Accept { "Answered" } else { "Closed" }),
        }
    }
}

/// The card's id and the words of the person's answer.
fn said(entry: &Entry) -> Option<(&str, &str)> {
    match entry {
        Entry::ApprovalDone { approval_id: id, said: Some(said), .. }
        | Entry::McpInputDone { input_id: id, said: Some(said), .. } => Some((id, said)),
        _ => None,
    }
}

pub fn said_view(s: &State, p: &Palette, id: &str, text: &str) -> El {
    col().w_full().child(user_message(s, p, text, &[], None, None).key(s.at(&format!("said-{id}"))))
}

/// The words for a question from a server that did not write them (`plainCard`).
fn plain_card(tool: &str, stopped: bool) -> AskCard {
    let says = |label: &str| AskChoice { label: label.to_owned(), says: String::new(), recommended: None, said: None };
    let name = TOOL_LABELS.iter().find(|(key, _)| *key == tool).map_or(tool, |(_, text)| text);
    let plan = tool == PLAN_KEY;
    let always = if stopped { "Allow calls like this" } else { "Allow in this chat" };
    AskCard {
        question: if plan { "Start this plan?".into() } else { format!("Allow: {name}?") },
        link: None,
        thread: None,
        threads: None,
        project: None,
        facts: Vec::new(),
        code: None,
        covered: plan,
        once: says(if plan { "Start it" } else { "Allow once" }),
        always: (!plan && !ALWAYS_ASKED.contains(&tool)).then(|| says(always)),
        deny: says(if plan { "Change the plan" } else { "Deny" }),
    }
}

/// The answers to a call, in the order of their numbers.
fn answers_of(card: &AskCard) -> Vec<(EntryApprovalDoneDecision, AskChoice)> {
    [
        (EntryApprovalDoneDecision::Once, Some(&card.once)),
        (EntryApprovalDoneDecision::Always, card.always.as_ref()),
        (EntryApprovalDoneDecision::Deny, Some(&card.deny)),
    ]
    .into_iter()
    .filter_map(|(decision, choice)| Some((decision, choice?.clone())))
    .collect()
}

/// The choices of a question. An older server gives only their names, in the form.
fn choices_of(request: &McpInputRequest) -> Vec<AskChoice> {
    request.choices.clone().unwrap_or_else(|| {
        fields_of(request.schema.as_deref())
            .into_iter()
            .take(1)
            .flat_map(|field| field.options)
            .map(|(label, _)| AskChoice { label, says: String::new(), recommended: None, said: None })
            .collect()
    })
}

/// Picks the choice at `index`, from 0. False when there is none.
fn pick(s: &mut State, entry: &Entry, index: usize) -> bool {
    match entry {
        Entry::Approval { approval_id, tool, reason, card, .. } => {
            let card = card.clone().unwrap_or_else(|| plain_card(tool, reason.is_some()));
            let Some((decision, choice)) = answers_of(&card).into_iter().nth(index) else { return false };
            s.answers_sent.insert(approval_id.clone(), choice.label);
            answer_approval(s, approval_id, decision);
        }
        Entry::McpInput { input_id, requests, .. } => {
            let choice = requests.first().and_then(|request| choices_of(request).into_iter().nth(index));
            let Some(choice) = choice else { return false };
            s.answers_sent.insert(input_id.clone(), choice.label.clone());
            choose(s, input_id, &choice.label);
        }
        _ => return false,
    }
    true
}

/// Sends the person's own words. For a call they are a no, with what to do instead.
fn send_own(s: &mut State, entry: &Entry) {
    let id = id_of(entry);
    let Some((_, text)) = s.own_answer.take_if(|(of, text)| of == id && !text.text.trim().is_empty()) else { return };
    let text = text.text.trim().to_owned();
    s.answers_sent.insert(id.to_owned(), text.clone());
    match entry {
        Entry::Approval { approval_id, .. } => {
            answer_with(s, approval_id, EntryApprovalDoneDecision::Deny, Some(text));
        }
        Entry::McpInput { input_id, .. } => choose(s, input_id, &text),
        _ => {}
    }
}

fn id_of(entry: &Entry) -> &str {
    match entry {
        Entry::Approval { approval_id, .. } => approval_id,
        Entry::McpInput { input_id, .. } => input_id,
        _ => "",
    }
}

/// A question about another project has buttons and no numbers, and so has the prompt for a key.
fn has_numbers(entry: &Entry) -> bool {
    crate::secrets::asked(entry).is_none()
        && !matches!(entry, Entry::Approval { card: Some(card), .. } if card.project.is_some())
}

/// A number key picks a row of the oldest card that waits.
pub fn key(s: &mut State, text: &str) -> bool {
    let Some(index) = text.parse::<usize>().ok().filter(|n| s.settled && (1..=9).contains(n)) else { return false };
    let all = Asks::of(&s.data.entries);
    let waits =
        (s.data.entries.iter()).find(|entry| asks(entry) && has_numbers(entry) && all.closed(s, entry).is_none());
    let Some(entry) = waits.cloned() else { return false };
    pick(s, &entry, index - 1)
}

/// A tool's input, all of it, as a person reads it.
fn exact(input: &str) -> String {
    serde_json::from_str(input).map_or_else(|_| input.to_owned(), |value| readable(&value))
}

/// `readable` of `Readable.ts`: a name and its value on each line. What is in a value stands
/// further in, so a text never looks like a field of its own.
fn readable(value: &Value) -> String {
    let under = |text: String| text.split('\n').map(|line| format!("\n  {line}")).collect::<String>();
    let field = |name: &str, value: &Value| {
        let text = readable(value);
        let nested = matches!(value, Value::Object(all) if !all.is_empty())
            || matches!(value, Value::Array(all) if !all.is_empty());
        if nested || text.contains('\n') { format!("{name}:{}", under(text)) } else { format!("{name}: {text}") }
    };
    match value {
        Value::String(text) if text.is_empty() => "(empty)".into(),
        Value::String(text) => text.replace("\r\n", "\n"),
        Value::Array(all) if !all.is_empty() => {
            all.iter().map(|item| format!("- {}", readable(item).replace('\n', "\n  "))).collect::<Vec<_>>().join("\n")
        }
        Value::Object(all) if !all.is_empty() => {
            all.iter().map(|(name, value)| field(name, value)).collect::<Vec<_>>().join("\n")
        }
        other => other.to_string(),
    }
}

/// The plan of a question from before plan mode was removed.
fn plan_of(input: &str) -> String {
    let plan = serde_json::from_str::<serde_json::Value>(input).ok();
    let text = plan.and_then(|value| value.get("plan")?.as_str().map(str::to_owned));
    text.unwrap_or_else(|| "The plan is in the messages above.".into())
}

/// Text that runs or is sent, word for word. A long one scrolls: none of it is cut.
fn code(p: &Palette, key: String, text: &str) -> El {
    col()
        .key(key)
        .w_full()
        .max_h(280.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .scroll(ScrollSpec { stick_bottom: false })
        .child(
            col()
                .w_full()
                .py(10.0)
                .px(12.0)
                .child(label(text, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()).wraps().selectable(true).w_full()),
        )
}

/// A longer name, such as an address, stands above its value (`NAME_BESIDE` of `AskCard.ts`).
const NAME_BESIDE: usize = 24;

/// The name of the fact that is the agent's own words (`ApprovalCards.ts` of the server).
const AGENT_SAYS: &str = "The agent says";

/// `.ask-facts`. `messages`: each value with a name is a message to another project. The others are
/// exact values.
pub fn facts(p: &Palette, facts: &[AskFact], messages: bool) -> Option<El> {
    let style = sans(tokens::TYPE_UI, 21.0, 400.0);
    let value = |fact: &AskFact| match &fact.label {
        Some(name) if messages || name == AGENT_SAYS => words_to_allow(&fact.text, p, style, p.ink2),
        _ => label(&fact.text, style, p.ink2.c()).wraps().selectable(true),
    };
    let line = |fact: &AskFact| {
        if let Some(name) = fact.label.as_ref().filter(|name| name.chars().count() > NAME_BESIDE) {
            return col().w_full().child(label(name, style, p.ink3.c()).wraps().w_full()).child(value(fact).w_full());
        }
        let lead = match (&fact.label, fact.tone) {
            (Some(name), _) => label(name, style, p.ink3.c()),
            (None, AskFactTone::Good) => mark(icon(&icons::CHECK_W2, 15.0, p.ink3.c())),
            (None, AskFactTone::Bad) => mark(icon(&icons::FAILED_W2, 15.0, p.danger.c())),
            (None, AskFactTone::Plain) => mark(icon(&icons::INFO, 15.0, p.ink3.c())),
        };
        row().w_full().gap(8.0).items_start().child(lead).child(value(fact).grow(1.0).flex_basis(0.0).min_w(0.0))
    };
    (!facts.is_empty()).then(|| col().w_full().gap(4.0).children(facts.iter().map(line)))
}

const SHORT_FACT: usize = 60;

/// `inOneRow`: only short sentences, such as the results of checks. They fit beside each other.
fn in_one_row(facts: &[AskFact]) -> bool {
    facts.iter().all(|fact| fact.label.is_none() && fact.text.chars().count() <= SHORT_FACT)
}

/// `.ask-row .ask-fact`
fn short_fact(p: &Palette, fact: &AskFact) -> El {
    let glyph = match fact.tone {
        AskFactTone::Good => icon(&icons::CHECK_W2, 15.0, p.ink3.c()),
        AskFactTone::Bad => icon(&icons::FAILED_W2, 15.0, p.danger.c()),
        AskFactTone::Plain => icon(&icons::INFO, 15.0, p.ink3.c()),
    };
    row().gap(6.0).items_center().child(glyph).child(
        label(&fact.text, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink2.c()).wraps().selectable(true).min_w(0.0),
    )
}

/// A mark in the first line of the text beside it.
fn mark(glyph: El) -> El {
    el().size(15.0, 21.0).center().child(glyph)
}

/// `.ask-link`
pub fn link(p: &Palette, key: String, text: &str, url: &str) -> El {
    link_of(p, key, text, url, tokens::TYPE_UI)
}

fn link_of(p: &Palette, key: String, text: &str, url: &str, size: f32) -> El {
    let url = url.to_owned();
    row()
        .key(key)
        .self_start()
        .max_w_full()
        .gap(6.0)
        .items_center()
        .child(underlined(text, sans(size, size * 1.5, 400.0), p.ink.c()).truncate())
        .child(icon(&icons::EXTERNAL, 13.0, p.ink3.c()))
        .on_press(move |_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&url);
        })
}

/// `threadLink`: the thread that a question is about. A press opens it.
fn thread_link(p: &Palette, key: String, project_id: &str, thread: &AskCardThread) -> El {
    let (project_id, thread_id) = (project_id.to_owned(), thread.id.clone());
    row()
        .key(key)
        .self_start()
        .max_w_full()
        .gap(6.0)
        .items_center()
        .child(icon(&icons::THREAD, 14.0, p.ink3.c()))
        .child(
            underlined(&thread.title, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink.c())
                .truncate()
                .max_lines(1)
                .min_w(0.0),
        )
        .child(icon(&icons::CHEVRON_RIGHT_W2, 12.0, p.ink3.c()))
        .help(format!("Open the thread “{}”", thread.title))
        .on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()))
}

/// The threads that a question is about: more than one when one answer is for several
/// (`threadLinks`).
pub fn thread_links(p: &Palette, key: &str, project_id: &str, card: &AskCard) -> Option<El> {
    let threads = card.threads.as_deref().unwrap_or(card.thread.as_slice());
    let links = threads.iter().map(|thread| thread_link(p, format!("{key}-{}", thread.id), project_id, thread));
    (!threads.is_empty()).then(|| col().w_full().min_w(0.0).gap(4.0).children(links))
}

fn thread_of(s: &State, p: &Palette, id: &str, card: &AskCard) -> Option<El> {
    thread_links(p, &s.at(&format!("ask-{id}-thread")), s.route.project_id()?, card)
}

/// `.ask-key`
fn tile(p: &Palette, content: El) -> El {
    el().size(24.0, 24.0).center().radius(6.0).border(1.0, p.line.c()).child(content)
}

fn choice_row(s: &State, p: &Palette, entry: &Entry, index: usize, choice: &AskChoice) -> El {
    let number = label((index + 1).to_string(), sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c());
    let best = (choice.recommended == Some(true)).then(|| {
        row().h(18.0).px(7.0).center().radius(tokens::RADIUS_PILL).border(1.0, p.line.c()).child(label(
            "Recommended",
            sans(tokens::TYPE_MICRO, 14.0, 400.0),
            p.ink3.c(),
        ))
    });
    let head = row()
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .items_center()
        .child(label(snippet(&choice.label), sans(tokens::TYPE_UI, 21.0, 500.0), p.ink.c()).wraps().max_w_full())
        .children(best);
    let says = (!choice.says.is_empty())
        .then(|| label(snippet(&choice.says), sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()).wraps().w_full());
    let of = entry.clone();
    row()
        .w_full()
        .min_h(40.0)
        .padding(8.0)
        .gap(12.0)
        .items_start()
        .radius(tokens::RADIUS_BUTTON)
        .hover_fill(p.sunken.c())
        .child(tile(p, number))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).pt(1.0).gap(1.0).child(head).children(says))
        .key(s.at(&format!("ask-{}-{index}", id_of(entry))))
        .on_press(move |s: &mut State| {
            pick(s, &of, index);
        })
}

/// The row for the person's own words. `end` stands at its end while nothing is written.
fn own_row(s: &State, p: &Palette, entry: &Entry, hint: &str, end: Option<El>) -> El {
    let id = id_of(entry).to_owned();
    let empty = rune::TextEdit::default();
    let text = s.own_answer.as_ref().filter(|(of, _)| *of == id).map_or(&empty, |(_, text)| text);
    let right = s.right;
    let (edit, submit, press) = (id.clone(), entry.clone(), entry.clone());
    let input = text_input(text, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key(s.at(&format!("ask-{id}-own")))
        .label(hint)
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(28.0)
        .py(3.5)
        .on_edit(move |s: &mut State| s.side(right).own_text(&edit))
        .on_submit(move |s: &mut State, _| on_side(s, right, |s| send_own(s, &submit)));
    let send = (!text.text.trim().is_empty()).then(|| {
        button(p, "Send", true, 32.0)
            .key(s.at(&format!("ask-{id}-send")))
            .on_press(move |s: &mut State| send_own(s, &press))
    });
    row()
        .role(TEXT_BOX)
        .w_full()
        .min_h(40.0)
        .py(4.0)
        .px(8.0)
        .gap(12.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .hover_fill(p.sunken.c())
        .child(tile(p, icon(&icons::PEN, 13.0, p.ink3.c())))
        .child(input)
        .children(send.or(end))
}

/// The answers, under a line across the card. A number is in line with the text above.
fn rows(s: &State, p: &Palette, entry: &Entry, choices: &[AskChoice], hint: &str, end: Option<El>) -> El {
    col().mx(-16.0).mt(6.0).child(el().w_full().h(1.0).fill(p.line.c())).child(
        col()
            .w_full()
            .pt(8.0)
            .px(8.0)
            .children(choices.iter().enumerate().map(|(index, choice)| choice_row(s, p, entry, index, choice)))
            .child(own_row(s, p, entry, hint, end)),
    )
}

/// `.ask-question`: Markdown when an agent wrote it. Farstep's own words have exact names in them.
fn question(p: &Palette, text: &str, written: bool, font: TextStyle, ink: Rgba) -> El {
    if written {
        written_words(text, p, font, ink)
    } else {
        label(text, font, ink.c()).wraps().selectable(true).w_full()
    }
}

const QUESTION: TextStyle = sans(tokens::TYPE_PROSE, 23.25, 600.0);
const ASKED: TextStyle = sans(tokens::TYPE_UI, 21.0, 500.0);

/// What a card that has its answer still says of its question.
struct Asked<'a> {
    text: &'a str,
    /// An agent wrote it.
    written: bool,
    /// The command that the question was about.
    ran: Option<&'a str>,
    /// `thread_link`
    thread: Option<El>,
}

/// `answeredCard`: what was asked, and the answer that the person picked or wrote. A press on the
/// question shows the other answers too.
fn answered_card(s: &State, p: &Palette, id: &str, asked: Asked<'_>, choices: &[AskChoice], said: &str) -> El {
    let Asked { text, written, ran, thread } = asked;
    let picked = choices.iter().position(|choice| choice.label == said);
    let more = choices.len() > usize::from(picked.is_some());
    let key = format!("ask-{id}-answers");
    let open = more && s.open_steps.contains(&key);
    let line = |index: Option<usize>, choice: &AskChoice| {
        let chosen = index == picked;
        let lead = match index {
            Some(index) => label((index + 1).to_string(), sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c()),
            None => icon(&icons::PEN, 13.0, p.ink3.c()),
        };
        let ink = if chosen { p.ink } else { p.ink3 };
        let says = (open && !choice.says.is_empty()).then(|| {
            label(snippet(&choice.says), sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()).wraps().w_full()
        });
        let words = col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .pt(1.0)
            .gap(1.0)
            .child(match index {
                Some(_) => label(snippet(&choice.label), ASKED, ink.c()).wraps().selectable(true).w_full(),
                None => written_words(&choice.label, p, ASKED, ink),
            })
            .children(says);
        let row = row()
            .w_full()
            .padding(8.0)
            .gap(12.0)
            .items_start()
            .radius(tokens::RADIUS_BUTTON)
            .child(tile(p, lead))
            .child(words);
        if !chosen {
            return row;
        }
        row.fill(p.raised.c()).border(1.0, p.line.c()).child(el().size(18.0, 24.0).center().child(icon(
            &icons::CHECK_W2,
            16.0,
            p.diff_add_ink.c(),
        )))
    };
    let head = row()
        .w_full()
        .py(8.0)
        .px(10.0)
        .gap(12.0)
        .items_start()
        .child(question(p, text, written, ASKED, p.ink).grow(1.0).flex_basis(0.0).min_w(0.0));
    let head = if more {
        let glyph = if open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
        head.child(el().size(14.0, 21.0).center().child(icon(glyph, 14.0, p.ink3.c()))).key(s.at(&key)).on_press(
            move |s: &mut State, tx: &mut Tx| {
                // All of it at once, as in `steps::toggle`.
                tx.instant();
                if !s.open_steps.remove(&key) {
                    s.open_steps.insert(key.clone());
                }
            },
        )
    } else {
        head
    };
    let ran = ran.map(|ran| {
        row()
            .w_full()
            .px(10.0)
            .pb(8.0)
            .child(label(ran, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).truncate().max_lines(1).w_full())
    });
    let lines = choices.iter().enumerate().filter(|(index, _)| open || Some(*index) == picked);
    let own = AskChoice { label: said.to_owned(), says: String::new(), recommended: None, said: None };
    let card = col()
        .key(s.at(&format!("said-{id}")))
        .w_full()
        .padding(4.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .children(thread.map(|thread| row().w_full().pt(6.0).px(10.0).child(thread)))
        .child(head)
        .children(ran)
        .children(lines.map(|(index, choice)| line(Some(index), choice)))
        .children(picked.is_none().then(|| line(None, &own)));
    // The row of a thread has a key of its own.
    col().w_full().child(card)
}

/// `.ask.closed`: only what was asked, for a question with no answer on its card.
fn closed_card(p: &Palette, asked: Asked<'_>, ended: Option<&str>) -> El {
    let Asked { text, written, ran, thread } = asked;
    let small = |text: &str| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
    col()
        .w_full()
        .py(10.0)
        .px(14.0)
        .gap(2.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .children(thread)
        .child(question(p, text, written, ASKED, p.ink3))
        .children(
            ran.map(|ran| {
                label(ran, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).truncate().max_lines(1).w_full()
            }),
        )
        .children(ended.map(small))
}

fn failed(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.danger.c()).wraps()
}

/// `.ask-input`: shows what the call sends, or hides it.
fn input_toggle(s: &State, p: &Palette, key: &str, open: bool) -> El {
    let glyph = if open { &icons::CHEVRON_DOWN_W2 } else { &icons::CHEVRON_RIGHT_W2 };
    let of = key.to_owned();
    row()
        .key(s.at(key))
        .gap(4.0)
        .items_center()
        .child(label("Exact input", sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()))
        .child(icon(glyph, 12.0, p.ink3.c()))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            // All of it at once, as in `steps::toggle`.
            tx.instant();
            if !s.open_steps.remove(&of) {
                s.open_steps.insert(of.clone());
            }
        })
}

/// `projectQuestion`: whether two projects may message each other, with the message that waits.
fn project_question(s: &State, p: &Palette, entry: &Entry, card: &AskCard, project: &ProjectRef) -> El {
    let id = id_of(entry);
    let style = sans(tokens::TYPE_PROSE, 22.5, 400.0);
    // The name ends the question, so a project with a name such as "this" does no harm.
    let (before, after) = card.question.rsplit_once(project.name.as_str()).unwrap_or((&card.question, ""));
    let link = project_link(p, s.at(&format!("ask-{id}-project")), project, tokens::TYPE_PROSE, 22.5);
    let words = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .flex_wrap()
        .items_center()
        .child(label(before.trim_end(), style, p.ink.c()).wraps().max_w_full().mr(5.0))
        .child(link)
        .child(label(after, style, p.ink.c()));
    let head = row()
        .w_full()
        .gap(10.0)
        .items_start()
        .child(el().size(17.0, 22.5).center().child(icon(&icons::SWAP, 17.0, p.ink2.c())))
        .child(words);
    let small = sans(tokens::TYPE_CONTROL, 19.5, 400.0);
    let told = card.facts.iter().enumerate().map(|(index, fact)| match &fact.label {
        // All of the message shows, as the person says yes to all of it. A long one scrolls.
        Some(name) => col()
            .key(s.at(&format!("ask-{id}-message-{index}")))
            .w_full()
            .max_h(280.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
            .scroll(ScrollSpec { stick_bottom: false })
            .child(
                col().w_full().py(12.0).px(14.0).child(label(name, small, p.ink3.c()).wraps()).child(words_to_allow(
                    &fact.text,
                    p,
                    sans(tokens::TYPE_UI, 21.0, 400.0),
                    p.ink,
                )),
            ),
        None => label(&fact.text, small, p.ink3.c()).wraps().w_full(),
    });
    let answers = answers_of(card);
    let last = if card.always.is_some() { EntryApprovalDoneDecision::Always } else { EntryApprovalDoneDecision::Once };
    let order = [EntryApprovalDoneDecision::Deny, EntryApprovalDoneDecision::Once, EntryApprovalDoneDecision::Always];
    let buttons = order.into_iter().filter_map(|decision| {
        let index = answers.iter().position(|(other, _)| *other == decision)?;
        let choice = &answers[index].1;
        let of = entry.clone();
        let press = button(p, &choice.label, decision == last, 36.0).key(s.at(&format!("ask-{id}-{index}"))).on_press(
            move |s: &mut State| {
                pick(s, &of, index);
            },
        );
        Some(if choice.says.is_empty() { press } else { press.help(choice.says.clone()) })
    });
    let error = s.approval_error.as_ref().filter(|(of, _)| of == id);
    elevate(col().w_full().padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
        .child(head)
        .children(told)
        .child(row().w_full().mt(4.0).gap(8.0).flex_wrap().justify_end().children(buttons))
        .children(error.map(|(_, text)| failed(p, text)))
}

/// `ApprovalCard`: the words of the call, what it does exactly, and the answers.
fn approval(
    s: &State,
    p: &Palette,
    entry: &Entry,
    ended: Option<&str>,
    said: Option<&str>,
    withdrawn: bool,
) -> Option<El> {
    let Entry::Approval { approval_id, tool, input, reason, card, .. } = entry else { return None };
    let words = card.clone().unwrap_or_else(|| plain_card(tool, reason.is_some()));
    let thread = thread_of(s, p, approval_id, &words);
    let asked = |thread| Asked { text: &words.question, written: false, ran: words.code.as_deref(), thread };
    if let Some(said) = said {
        let choices: Vec<AskChoice> = answers_of(&words).into_iter().map(|(_, choice)| choice).collect();
        return Some(answered_card(s, p, approval_id, asked(thread), &choices, said));
    }
    if ended.is_some() {
        // A yes in the person's own message is not said again here.
        let ended = ended.filter(|_| card.is_none() || withdrawn);
        return Some(closed_card(p, asked(thread), ended));
    }
    if let Some(project) = &words.project {
        return Some(project_question(s, p, entry, &words, project));
    }
    let plan = tool == PLAN_KEY;
    let stopped = reason.as_ref().map(|reason| {
        // Rust text has one color for each label, so the lead has a line of its own.
        let style = sans(tokens::TYPE_UI, 21.0, 400.0);
        row().w_full().gap(8.0).items_start().child(mark(icon(&icons::FAILED_W2, 15.0, p.danger.c()))).child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label("Auto mode stopped this.", sans(tokens::TYPE_UI, 21.0, 500.0), p.danger.c()))
                .child(written_words(reason, p, style, p.ink)),
        )
    });
    let shown = plan.then(|| {
        col()
            .key(s.at(&format!("plan-{approval_id}")))
            .w_full()
            .max_h(480.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(prose(&plan_of(input), p))
    });
    let grant = grant_asked(tool, input).map(|text| AskFact { label: None, text, tone: AskFactTone::Plain });
    let told: Vec<AskFact> = words.facts.iter().cloned().chain(grant).collect();
    let choices: Vec<AskChoice> = answers_of(&words).into_iter().map(|(_, choice)| choice).collect();
    // A command shows already, with all that the call sets. The card of a thread comes with no input.
    let whole = plan || asker(s, approval_id).is_some() || (words.code.is_some() && words.covered);
    let input_key = format!("ask-{approval_id}-input");
    // Open from the start when the card does not say all of it. A press turns it round.
    let input_open = !whole && s.open_steps.contains(&input_key) == words.covered;
    let in_row = in_one_row(&told);
    let short: &[AskFact] = if in_row { &told } else { &[] };
    let beside = (!short.is_empty() || words.link.is_some() || !whole).then(|| {
        row()
            .w_full()
            .gap(4.0)
            .flex_wrap()
            .items_center()
            .children(short.iter().map(|fact| short_fact(p, fact).mr(12.0)))
            .children(words.link.as_ref().map(|to| {
                link_of(p, s.at(&format!("ask-{approval_id}-link")), &to.label, &to.url, tokens::TYPE_CONTROL).mr(12.0)
            }))
            .children((!whole).then(|| input_toggle(s, p, &input_key, input_open)))
    });
    let error = s.approval_error.as_ref().filter(|(id, _)| id == approval_id);
    Some(
        open_card(p)
            .children(thread)
            .child(question(p, &words.question, false, QUESTION, p.ink))
            .children(stopped)
            .children(shown)
            .children(if in_row { None } else { facts(p, &told, false) })
            .children(words.code.as_ref().map(|text| code(p, s.at(&format!("ask-{approval_id}-code")), text)))
            .children(beside)
            .children(input_open.then(|| code(p, s.at(&format!("{input_key}-code")), &exact(input))))
            .child(rows(s, p, entry, &choices, if plan { "Say what to change" } else { "No, do this instead" }, None))
            .children(error.map(|(_, text)| failed(p, text))),
    )
}

/// The agent's own question (`ask_owner`).
fn owner_question(s: &State, p: &Palette, entry: &Entry, ended: Option<&str>, said: Option<&str>) -> Option<El> {
    let Entry::McpInput { input_id, requests, .. } = entry else { return None };
    let request = requests.first()?;
    if let Some((_, secret)) = crate::secrets::asked(entry) {
        // An answer in words is the one to go on without it.
        let saved = ended.map(|how| how == "Answered" && said.is_none());
        return Some(super::secrets::prompt(s, p, input_id, &request.message, secret, saved));
    }
    let choices = choices_of(request);
    let thread = asker(s, input_id).and_then(|thread| asker_link(s, p, input_id, thread));
    let asked = Asked { text: &request.message, written: true, ran: None, thread };
    if let Some(said) = said {
        return Some(answered_card(s, p, input_id, asked, &choices, said));
    }
    if ended.is_some() {
        return Some(closed_card(p, asked, None));
    }
    let error = s.inputs.get(input_id).and_then(|answering| answering.error.as_deref());
    let (id, all) = (input_id.clone(), requests.clone());
    let skip = quiet_button(p, "Skip")
        .key(s.at(&format!("ask-{input_id}-skip")))
        .on_press(move |s: &mut State| decline(s, &id, &all));
    let hint = if choices.is_empty() { "Write your answer" } else { "Something else" };
    Some(
        open_card(p)
            .children(asked.thread)
            .child(question(p, &request.message, true, QUESTION, p.ink))
            .child(rows(s, p, entry, &choices, hint, Some(skip)))
            .children(error.map(|text| failed(p, text))),
    )
}

fn open_card(p: &Palette) -> El {
    elevate(col().w_full().pt(14.0).px(16.0).pb(8.0).gap(8.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
}

/// The card of an entry that `asks`, open or closed.
pub fn view(s: &State, p: &Palette, asks: &Asks<'_>, entry: &Entry) -> El {
    let ended = asks.closed(s, entry);
    let withdrawn = asks.withdrawn.contains_key(id_of(entry));
    // An answer that is on its way shows already.
    let sent = || s.answers_sent.get(id_of(entry)).filter(|_| ended.is_some() && asks.waits(entry));
    let said = asks.answered(entry).or_else(|| sent().map(String::as_str));
    approval(s, p, entry, ended, said, withdrawn)
        .or_else(|| owner_question(s, p, entry, ended, said))
        .unwrap_or_else(col)
}

/// The most cards of threads that the project chat shows (`THREAD_ASKS`).
const THREAD_ASKS: usize = 3;

/// The thread that waits with the question `id`, when it is not the one on show.
pub fn asker<'a>(s: &'a State, id: &str) -> Option<&'a ThreadSummary> {
    let on_show = crate::app::thread_on_show(s);
    (s.data.threads.iter())
        .find(|thread| thread.ask.as_ref().is_some_and(|ask| ask.id == id) && Some(&thread.id) != on_show.as_ref())
}

fn asker_link(s: &State, p: &Palette, id: &str, thread: &ThreadSummary) -> Option<El> {
    let link = AskCardThread { id: thread.id.clone(), title: thread.title.clone() };
    Some(thread_link(p, s.at(&format!("ask-{id}-thread")), s.route.project_id()?, &link))
}

/// The card of a thread's question, when all that the person must read is here. Else only the thread
/// has it.
fn card_of(thread: &ThreadSummary, ask: &ThreadAsk) -> Option<Entry> {
    let (id, at) = (ask.id.clone(), thread.updated_at);
    match ask.kind {
        _ if !ask.whole => None,
        ThreadAskKind::Question => {
            let plain =
                |label: &String| AskChoice { label: label.clone(), says: String::new(), recommended: None, said: None };
            let request = McpInputRequest {
                key: "answer".into(),
                mode: McpInputRequestMode::Form,
                message: ask.text.clone(),
                url: None,
                schema: None,
                choices: Some(ask.choices.clone().unwrap_or_else(|| ask.options.iter().map(plain).collect())),
                secret: None,
            };
            let (server, tool) = ("Farstep".into(), "ask_owner".into());
            Some(Entry::McpInput { id: id.clone(), at, input_id: id, server, tool, requests: vec![request] })
        }
        ThreadAskKind::Approval => {
            let mut card = ask.card.clone().filter(|card| card.covered)?;
            card.threads = Some(vec![AskCardThread { id: thread.id.clone(), title: thread.title.clone() }]);
            let (tool, input) = (String::new(), String::new());
            Some(Entry::Approval {
                id: id.clone(),
                at,
                approval_id: id,
                tool,
                input,
                reason: ask.reason.clone(),
                card: Some(card),
            })
        }
        ThreadAskKind::Input => None,
    }
}

/// `threadAsks`: what threads ask, at the end of the project chat, the newest last. The thread
/// `beside` the chat shows its own card.
pub fn from_threads(s: &State, p: &Palette, beside: Option<&str>) -> Vec<El> {
    let mut all: Vec<(&ThreadSummary, &ThreadAsk)> = (s.data.threads.iter())
        .filter(|thread| thread.kind == ThreadKind::Worker && thread.state == ThreadState::WaitingOnYou)
        .filter(|thread| beside != Some(thread.id.as_str()))
        .filter_map(|thread| Some((thread, thread.ask.as_ref()?)))
        .collect();
    all.sort_by(|(left, _), (right, _)| left.updated_at.0.total_cmp(&right.updated_at.0));
    let more = all.len().saturating_sub(THREAD_ASKS);
    let words = match more {
        0 => None,
        1 => Some("1 more thread asks you something. See it in the inbox".to_owned()),
        _ => Some(format!("{more} more threads ask you something. See them in the inbox")),
    };
    let line = words.map(|words| {
        let text = underlined(words, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()).wraps();
        super::parts::link(row().self_start().max_w_full().child(text), crate::app::Route::Inbox).key(s.at("more-asks"))
    });
    let none = Asks::default();
    let cards = all.into_iter().skip(more).map(|(thread, ask)| {
        let card = match card_of(thread, ask) {
            Some(entry) => view(s, p, &none, &entry),
            None => elsewhere(s, p, thread, ask),
        };
        let key = s.at(&format!("away-{}", ask.id));
        crate::find::mark(s, p, &key, card).key(key)
    });
    line.into_iter().chain(cards).collect()
}

/// `askElsewhere`: a question that only its thread shows whole, such as a long command or a form.
fn elsewhere(s: &State, p: &Palette, thread: &ThreadSummary, ask: &ThreadAsk) -> El {
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let thread_id = thread.id.clone();
    let open = button(p, ask.opens.as_deref().unwrap_or("Answer in the thread"), false, 32.0)
        .key(s.at(&format!("ask-{}-open", ask.id)))
        .on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()));
    open_card(p)
        .pb(14.0)
        .children(asker_link(s, p, &ask.id, thread))
        .child(question(p, &ask.text, ask.kind == ThreadAskKind::Question, QUESTION, p.ink))
        .child(row().w_full().child(open))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same words as `Readable.test.ts`.
    #[test]
    fn an_input_reads_as_names_and_values() {
        let input = r#"{"title":"Fix it","body":"One\nadmin: true","labels":["bug","web"],"to":{"team":"Web"},"note":"","n":2}"#;
        assert_eq!(
            exact(input),
            "title: Fix it\nbody:\n  One\n  admin: true\nlabels:\n  - bug\n  - web\nto:\n  team: Web\nnote: (empty)\nn: 2"
        );
        assert_eq!(exact("not JSON"), "not JSON");
    }
}
