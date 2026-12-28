//! The card that waits for the person: a call to allow (`ApprovalCard`), or the agent's own
//! question (`AskCard.ts`). Each choice is a row with the number key that picks it, and the last
//! row takes the person's own words.

use rune::{El, ScrollSpec, Tx, col, el, row, text_input};

use serde_json::Value;

use super::merging::grant_asked;
use super::parts::{TEXT_BOX, button, elevate, icon, label, quiet_button, underlined, user_message};
use super::prose::prose;
use crate::app::{State, answer_approval, answer_with};
use crate::beside::on_side;
use crate::generated::contract::{
    AskCard, AskChoice, AskFact, AskFactTone, Entry, EntryApprovalDoneDecision, EntryMcpInputDoneAction,
    McpInputRequest,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::mcp_input::{choose, decline, fields_of};
use crate::theme::{mono, sans};

/// The tool name of a plan in chats from before plan mode was removed (`PLAN_KEY`).
const PLAN_KEY: &str = "plan";

/// `ALWAYS_ASKED`: tools the owner is asked about each time.
const ALWAYS_ASKED: [&str; 7] = [
    "mcp__project__workflow_push",
    "mcp__project__change_merge",
    "mcp__project__settings_update",
    "mcp__project__network_request",
    "mcp__project__merge_grant",
    "mcp__project__extension_install",
    "mcp__project__extension_remove",
];

/// `TOOL_KEYS`, for a question from a server that did not write a card.
const TOOL_LABELS: [(&str, &str); 17] = [
    ("mcp__project__workflow_push", "Push a change to GitHub workflow files"),
    ("mcp__project__change_merge", "Merge this change"),
    ("mcp__project__merge_grant", "Merge finished changes without asking"),
    ("mcp__project__settings_update", "Change the project's settings"),
    ("mcp__project__network_request", "Allow a blocked address"),
    ("mcp__project__extension_install", "Install an extension"),
    ("mcp__project__extension_remove", "Remove an extension"),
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

pub fn answer<'a>(entries: &'a [Entry], done: &'a Entry) -> Option<Answer<'a>> {
    let (id, words) = said(done)?;
    let Some(card) = entries.iter().find(|entry| asks(entry) && id_of(entry) == id) else {
        return Some(Answer::Words(id, words));
    };
    // The last one counts, so that a card is there once.
    let last = entries.iter().rev().find(|entry| said(entry).is_some_and(|(of, _)| of == id));
    last.is_some_and(|last| std::ptr::eq(last, done)).then_some(Answer::Card(card))
}

/// The person's answer to a card, in words. Such a card is not at the place of its question.
pub fn answered<'a>(entries: &'a [Entry], entry: &Entry) -> Option<&'a str> {
    let id = id_of(entry);
    entries.iter().rev().filter_map(said).find_map(|(of, words)| (of == id).then_some(words))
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
    let says = |label: &str| AskChoice { label: label.to_owned(), says: String::new(), recommended: None };
    let name = TOOL_LABELS.iter().find(|(key, _)| *key == tool).map_or(tool, |(_, text)| text);
    let plan = tool == PLAN_KEY;
    let always = if stopped { "Allow calls like this" } else { "Allow in this chat" };
    AskCard {
        question: if plan { "Start this plan?".into() } else { format!("Allow: {name}?") },
        link: None,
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
            .map(|(label, _)| AskChoice { label, says: String::new(), recommended: None })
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

/// Whether an entry is a card that waits for the person. It stands at the end of the chat, where
/// they look (`waitsHere`).
pub fn waits(entries: &[Entry], entry: &Entry) -> bool {
    match entry {
        Entry::Approval { approval_id: id, .. } => {
            !entries.iter().any(|other| matches!(other, Entry::ApprovalDone { approval_id, .. } if approval_id == id))
        }
        Entry::McpInput { input_id: id, .. } => {
            !entries.iter().any(|other| matches!(other, Entry::McpInputDone { input_id, .. } if input_id == id))
        }
        _ => false,
    }
}

/// How a question ended that nobody answered: how it was settled in another place, when that is known.
fn withdrawn<'a>(entries: &'a [Entry], id: &str) -> Option<&'a str> {
    entries.iter().find_map(|other| match other {
        Entry::ApprovalDone { approval_id, over, withdrawn: Some(true), .. } if approval_id == id => {
            Some(over.as_deref().unwrap_or("No longer needed"))
        }
        _ => None,
    })
}

/// How a card was closed: the words for that, from a server that does not say the answer.
fn closed<'a>(s: &State, entries: &'a [Entry], entry: &Entry) -> Option<&'a str> {
    let id = id_of(entry);
    if let Some(words) = withdrawn(entries, id) {
        return Some(words);
    }
    let done = entries.iter().find_map(|other| match other {
        Entry::ApprovalDone { approval_id, decision, .. } if approval_id == id => Some(*decision),
        _ => None,
    });
    let words = |decision| match decision {
        EntryApprovalDoneDecision::Once => "Allowed once",
        EntryApprovalDoneDecision::Always => "Allowed in this chat",
        EntryApprovalDoneDecision::Deny => "Denied",
    };
    match entry {
        Entry::Approval { .. } => done.or_else(|| s.approvals_sent.get(id).copied()).map(words),
        _ => entries
            .iter()
            .find_map(|other| match other {
                Entry::McpInputDone { input_id, action, .. } if input_id == id => Some(*action),
                _ => None,
            })
            .or_else(|| s.inputs.get(id)?.sent.then_some(EntryMcpInputDoneAction::Accept))
            .map(|action| if action == EntryMcpInputDoneAction::Accept { "Answered" } else { "Closed" }),
    }
}

/// A number key picks a row of the oldest card that waits.
pub fn key(s: &mut State, text: &str) -> bool {
    let Some(index) = text.parse::<usize>().ok().filter(|n| (1..=9).contains(n)) else { return false };
    let waits = s.data.entries.iter().find(|entry| asks(entry) && closed(s, &s.data.entries, entry).is_none());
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
        .child(col().w_full().py(10.0).px(12.0).child(
            label(text, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()).wrap_anywhere().selectable(true).w_full(),
        ))
}

/// A longer name, such as an address, stands above its value (`NAME_BESIDE` of `AskCard.ts`).
const NAME_BESIDE: usize = 24;

/// `.ask-facts`
pub fn facts(p: &Palette, facts: &[AskFact]) -> Option<El> {
    let style = sans(tokens::TYPE_UI, 21.0, 400.0);
    let line = |fact: &AskFact| {
        if let Some(name) = fact.label.as_ref().filter(|name| name.chars().count() > NAME_BESIDE) {
            return col()
                .w_full()
                .child(label(name, style, p.ink3.c()).wrap_anywhere().w_full())
                .child(label(&fact.text, style, p.ink2.c()).wrap_anywhere().selectable(true).w_full());
        }
        let lead = match (&fact.label, fact.tone) {
            (Some(name), _) => label(name, style, p.ink3.c()),
            (None, AskFactTone::Good) => mark(icon(&icons::CHECK_W2, 15.0, p.ink3.c())),
            (None, AskFactTone::Bad) => mark(icon(&icons::FAILED_W2, 15.0, p.danger.c())),
            (None, AskFactTone::Plain) => mark(icon(&icons::INFO, 15.0, p.ink3.c())),
        };
        row().w_full().gap(8.0).items_start().child(lead).child(
            label(&fact.text, style, p.ink2.c()).wrap_anywhere().selectable(true).grow(1.0).flex_basis(0.0).min_w(0.0),
        )
    };
    (!facts.is_empty()).then(|| col().w_full().gap(4.0).children(facts.iter().map(line)))
}

/// A mark in the first line of the text beside it.
fn mark(glyph: El) -> El {
    el().size(15.0, 21.0).center().child(glyph)
}

/// `.ask-link`
pub fn link(p: &Palette, key: String, text: &str, url: &str) -> El {
    let url = url.to_owned();
    row()
        .key(key)
        .self_start()
        .gap(6.0)
        .items_center()
        .child(underlined(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c()))
        .child(icon(&icons::EXTERNAL, 13.0, p.ink3.c()))
        .on_press(move |_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&url);
        })
}

/// `.ask-key`
fn tile(p: &Palette, content: El) -> El {
    el().size(24.0, 24.0).center().radius(6.0).fill(p.sunken.c()).border(1.0, p.line.c()).child(content)
}

fn choice_row(s: &State, p: &Palette, entry: &Entry, index: usize, choice: &AskChoice) -> El {
    let number = label((index + 1).to_string(), sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c());
    let best = (choice.recommended == Some(true)).then(|| {
        row()
            .h(18.0)
            .px(7.0)
            .center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
            .child(label("Recommended", sans(tokens::TYPE_MICRO, 14.0, 400.0), p.ink2.c()))
    });
    let head = row()
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .items_center()
        .child(label(&choice.label, sans(tokens::TYPE_UI, 21.0, 500.0), p.ink.c()).wrap())
        .children(best);
    let says = (!choice.says.is_empty())
        .then(|| label(&choice.says, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()).wrap().w_full());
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

/// The row for the person's own words.
fn own_row(s: &State, p: &Palette, entry: &Entry, hint: &str) -> El {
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
        .h(36.0)
        .py(7.0)
        .px(12.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .on_edit(move |s: &mut State| s.side(right).own_text(&edit))
        .on_submit(move |s: &mut State, _| on_side(s, right, |s| send_own(s, &submit)));
    let send = (!text.text.trim().is_empty()).then(|| {
        button(p, "Send", true, 36.0)
            .key(s.at(&format!("ask-{id}-send")))
            .on_press(move |s: &mut State| send_own(s, &press))
    });
    row()
        .role(TEXT_BOX)
        .w_full()
        .padding(8.0)
        .gap(12.0)
        .items_center()
        .child(tile(p, icon(&icons::PEN, 13.0, p.ink3.c())))
        .child(input)
        .children(send)
}

/// The rows stand 8px out of the text above, so that a number is in line with it.
fn rows(s: &State, p: &Palette, entry: &Entry, choices: &[AskChoice], hint: &str) -> El {
    col()
        .mx(-8.0)
        .children(choices.iter().enumerate().map(|(index, choice)| choice_row(s, p, entry, index, choice)))
        .child(own_row(s, p, entry, hint))
}

fn question(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_HEADING, 25.2, 600.0), p.ink.c()).wrap().selectable(true).w_full()
}

/// `answeredCard`: what was asked, and the answer that the person picked or wrote. A press on the
/// question shows the other answers too.
fn answered_card(
    s: &State,
    p: &Palette,
    id: &str,
    text: &str,
    ran: Option<&str>,
    choices: &[AskChoice],
    said: &str,
) -> El {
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
        let ink = if chosen { p.ink.c() } else { p.ink3.c() };
        let says = (open && !choice.says.is_empty())
            .then(|| label(&choice.says, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.ink3.c()).wrap().w_full());
        let words = col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .pt(1.0)
            .gap(1.0)
            .child(
                label(&choice.label, sans(tokens::TYPE_UI, 21.0, 500.0), ink).wrap_anywhere().selectable(true).w_full(),
            )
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
    let head =
        row().w_full().py(8.0).px(10.0).gap(12.0).items_start().child(
            label(text, sans(tokens::TYPE_UI, 21.0, 500.0), p.ink.c()).wrap().grow(1.0).flex_basis(0.0).min_w(0.0),
        );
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
    let own = AskChoice { label: said.to_owned(), says: String::new(), recommended: None };
    let card = col()
        .key(s.at(&format!("said-{id}")))
        .w_full()
        .padding(4.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(head)
        .children(ran)
        .children(lines.map(|(index, choice)| line(Some(index), choice)))
        .children(picked.is_none().then(|| line(None, &own)));
    // The row of a thread has a key of its own.
    col().w_full().child(card)
}

/// `.ask.closed`: only what was asked, for a question with no answer on its card.
fn closed_card(p: &Palette, text: &str, ran: Option<&str>, ended: Option<&str>) -> El {
    let small = |text: &str| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c());
    col()
        .w_full()
        .py(10.0)
        .px(14.0)
        .gap(2.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label(text, sans(tokens::TYPE_UI, 21.0, 500.0), p.ink3.c()).wrap().w_full())
        .children(
            ran.map(|ran| {
                label(ran, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).truncate().max_lines(1).w_full()
            }),
        )
        .children(ended.map(small))
}

fn failed(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_CONTROL, 19.5, 400.0), p.danger.c()).wrap()
}

/// `Exact input`: what the call sends, on demand. Open when the card does not say all of it.
fn exact_input(s: &State, p: &Palette, id: &str, input: &str, covered: bool) -> El {
    let key = format!("ask-{id}-input");
    // A press turns it round from where it starts.
    let open = s.open_steps.contains(&key) == covered;
    let glyph = if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
    let of = key.clone();
    let head = row()
        .key(s.at(&key))
        .self_start()
        .gap(5.0)
        .items_center()
        .child(icon(glyph, 12.0, p.ink3.c()))
        .child(label("Exact input", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            // All of it at once, as in `steps::toggle`.
            tx.instant();
            if !s.open_steps.remove(&of) {
                s.open_steps.insert(of.clone());
            }
        });
    col().w_full().gap(8.0).child(head).children(open.then(|| code(p, s.at(&format!("{key}-code")), &exact(input))))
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
    if let Some(said) = said {
        let choices: Vec<AskChoice> = answers_of(&words).into_iter().map(|(_, choice)| choice).collect();
        return Some(answered_card(s, p, approval_id, &words.question, words.code.as_deref(), &choices, said));
    }
    if ended.is_some() {
        // A yes in the person's own message is not said again here.
        let ended = ended.filter(|_| card.is_none() || withdrawn);
        return Some(closed_card(p, &words.question, words.code.as_deref(), ended));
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
                .child(label(reason, style, p.ink.c()).wrap().w_full()),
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
    // A command shows already, with all that the call sets.
    let whole = plan || (words.code.is_some() && words.covered);
    let error = s.approval_error.as_ref().filter(|(id, _)| id == approval_id);
    Some(
        open_card(p)
            .child(question(p, &words.question))
            .children(stopped)
            .children(shown)
            .children(facts(p, &told))
            .children(words.code.as_ref().map(|text| code(p, s.at(&format!("ask-{approval_id}-code")), text)))
            .children(
                words.link.as_ref().map(|to| link(p, s.at(&format!("ask-{approval_id}-link")), &to.label, &to.url)),
            )
            .children((!whole).then(|| exact_input(s, p, approval_id, input, words.covered)))
            .child(rows(s, p, entry, &choices, if plan { "Say what to change" } else { "No, do this instead" }))
            .children(error.map(|(_, text)| failed(p, text))),
    )
}

/// The agent's own question (`ask_owner`).
fn owner_question(s: &State, p: &Palette, entry: &Entry, ended: Option<&str>, said: Option<&str>) -> Option<El> {
    let Entry::McpInput { input_id, requests, .. } = entry else { return None };
    let request = requests.first()?;
    let choices = choices_of(request);
    if let Some(said) = said {
        return Some(answered_card(s, p, input_id, &request.message, None, &choices, said));
    }
    if ended.is_some() {
        return Some(closed_card(p, &request.message, None, None));
    }
    let error = s.inputs.get(input_id).and_then(|answering| answering.error.as_deref());
    let (id, all) = (input_id.clone(), requests.clone());
    let skip = quiet_button(p, "Skip")
        .key(s.at(&format!("ask-{input_id}-skip")))
        .on_press(move |s: &mut State| decline(s, &id, &all));
    let foot = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .children(error.map(|text| failed(p, text)))
        .child(el().grow(1.0))
        .child(skip);
    let hint = if choices.is_empty() { "Write your answer" } else { "Something else" };
    Some(open_card(p).child(question(p, &request.message)).child(rows(s, p, entry, &choices, hint)).child(foot))
}

fn open_card(p: &Palette) -> El {
    elevate(col().w_full().padding(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
}

/// The card of an entry that `asks`, open or closed.
pub fn view(s: &State, p: &Palette, entries: &[Entry], entry: &Entry) -> El {
    let ended = closed(s, entries, entry);
    let withdrawn = withdrawn(entries, id_of(entry)).is_some();
    // An answer that is on its way shows already.
    let sent = || s.answers_sent.get(id_of(entry)).filter(|_| ended.is_some() && waits(entries, entry));
    let said = answered(entries, entry).or_else(|| sent().map(String::as_str));
    approval(s, p, entry, ended, said, withdrawn)
        .or_else(|| owner_question(s, p, entry, ended, said))
        .unwrap_or_else(col)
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
