//! The Inbox page (`Inbox.ts`): what needs the person, of all projects.

use super::parts::Words as _;
use rune::{El, PointerPress, PopupItem, PopupMenu, ScrollSpec, Tx, col, el, row};

use super::ask;
use super::look::project_icon;
use super::parts::{button, icon, icon_button, label, scene, segmented, unread_dot};
use super::prose::written_words;
use super::threads::change_line;
use crate::app::{GENERAL_SCOPE, Route, State, ago};
use crate::beside::{self, go, on_side, open_attempts, open_changes};
use crate::generated::contract::{
    AgentEditAction, AnswerBrokenMergePayloadAnswer, EntryApprovalDoneDecision, InboxChangeTone, InboxGroup, InboxItem,
    InboxKind, InboxPast, InboxUnread, Project, ThreadAsk, ThreadAskKind,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::inbox::{self, Put};
use crate::layer::is_chat;
use crate::plugins::Part;
use crate::replies::snippet;
use crate::theme::{mono, sans};

/// The narrowest list that has the answers beside the question.
const WIDE: f32 = 560.0;

/// The same for two answers.
const WIDE_FOR_TWO: f32 = 720.0;

/// How the list is drawn: no wider than `WIDE` or `WIDE_FOR_TWO`.
#[derive(Clone, Copy)]
struct Shown {
    narrow: bool,
    tight: bool,
}

/// Opens what an item is about: a thread in its project. A question is at its end.
fn open(s: &mut State, tx: &mut Tx, item: &InboxItem) {
    match (item.kind, &item.thread_id, &item.url) {
        (InboxKind::Edit, ..) => {
            let project_id = Some(item.project_id.clone()).filter(|id| id != GENERAL_SCOPE);
            go(s, Route::Plugins(project_id, Part::Changes));
        }
        (InboxKind::Signin, _, Some(url)) => {
            super::accounts::sign_in_again(s, url);
        }
        (_, Some(thread_id), _) => {
            beside::open(s, item.project_id.clone(), thread_id.clone());
            on_side(s, true, |s| {
                if item.kind == InboxKind::Ask {
                    // The question stands there.
                    s.place.to_foot = true;
                } else {
                    tx.focus(s.at("composer"), false);
                }
            });
        }
        _ => go(s, Route::Project(item.project_id.clone())),
    }
}

/// The button that opens an item. An older server does not say what it opens.
fn open_button(p: &Palette, item: &InboxItem, words: &str) -> El {
    let words = item.opens.as_deref().unwrap_or(words);
    act(p, item, ("open", words, false), open)
}

/// One button of an item. Its key is the item's with `name`.
fn act(
    p: &Palette,
    item: &InboxItem,
    (name, text, primary): (&str, &str, bool),
    press: impl Fn(&mut State, &mut Tx, &InboxItem) + 'static,
) -> El {
    let of = item.clone();
    button(p, text, primary, 32.0)
        .key(format!("inbox-{}-{name}", item.id))
        .on_press(move |s: &mut State, tx: &mut Tx| press(s, tx, &of))
}

/// All that the person says yes to is here. Older servers also say so of a card that is not all.
fn is_whole(ask: &ThreadAsk) -> bool {
    ask.whole && ask.card.as_ref().is_none_or(|card| card.covered)
}

fn ask_actions(p: &Palette, item: &InboxItem, ask: &ThreadAsk) -> Vec<El> {
    let card = ask.card.as_ref();
    let (deny, once) = card.map_or(("Deny", "Allow once"), |card| (card.deny.label.as_str(), card.once.label.as_str()));
    let decide = |name: &str, text: &str, decision: EntryApprovalDoneDecision| {
        act(p, item, (name, text, false), move |s, _, item| inbox::decide(s, item, decision))
    };
    let no = || decide("deny", deny, EntryApprovalDoneDecision::Deny);
    // A yes is only for what the person can read here. A no is safe at once.
    if !is_whole(ask) {
        return if ask.kind == ThreadAskKind::Approval {
            vec![no(), open_button(p, item, "See all of it")]
        } else {
            vec![open_button(p, item, "Answer in the thread")]
        };
    }
    if ask.kind == ThreadAskKind::Question {
        let answer = |(index, text): (usize, &String)| {
            let choice = text.clone();
            let name = index.to_string();
            act(p, item, (&name, text, false), move |s, _, item| inbox::choose(s, item, &choice))
        };
        return ask.options.iter().enumerate().map(answer).collect();
    }
    vec![no(), decide("once", once, EntryApprovalDoneDecision::Once)]
}

/// What the person can do here. All other items open.
fn actions(p: &Palette, item: &InboxItem) -> Vec<El> {
    let opens = |words: &str| open_button(p, item, words);
    match item.kind {
        InboxKind::Ask => item.ask.as_ref().map(|ask| ask_actions(p, item, ask)).unwrap_or_default(),
        InboxKind::Signin => {
            vec![act(p, item, ("open", "Sign in", true), open)]
        }
        InboxKind::Stopped => {
            let again = (item.retry == Some(true))
                .then(|| act(p, item, ("retry", "Try again", false), |s, _, item| inbox::try_again(s, item)));
            [opens("Reply in the thread")].into_iter().chain(again).collect()
        }
        InboxKind::Change => {
            let ready = item.change.as_ref().is_some_and(|change| change.ready);
            let words = item.merges.as_deref().unwrap_or("Merge");
            let merge = ready.then(|| act(p, item, ("merge", words, false), |s, _, item| inbox::merge(s, item)));
            let see = item.opens.as_deref().unwrap_or("See the changes");
            let see = act(p, item, ("open", see, false), move |s, tx, item| match &item.thread_id {
                // Several threads are attempts at one task.
                Some(thread_id) if item.threads.0 > 1.0 => {
                    open_attempts(s, item.project_id.clone(), thread_id.clone());
                }
                Some(thread_id) => open_changes(s, item.project_id.clone(), thread_id.clone()),
                None => open(s, tx, item),
            });
            // Something is wrong with it, and the agent corrects it.
            let wrong = item.change.as_ref().is_some_and(|change| change.tone == Some(InboxChangeTone::Danger));
            let reply = wrong.then(|| act(p, item, ("reply", "Reply in the thread", false), open));
            [see].into_iter().chain(reply).chain(merge).collect()
        }
        InboxKind::Reminder => {
            vec![
                opens("Open the thread"),
                act(p, item, ("done", "Clear the reminder", false), |s, _, item| inbox::finish_reminder(s, item)),
            ]
        }
        InboxKind::Broken => {
            let answer = |name: &str, text: &str, how: AnswerBrokenMergePayloadAnswer| {
                act(p, item, (name, text, false), move |s, _, item| inbox::revert(s, item, how))
            };
            vec![
                answer("dismiss", "Go on without a revert", AnswerBrokenMergePayloadAnswer::Dismiss),
                answer("revert", "Revert the merge", AnswerBrokenMergePayloadAnswer::Revert),
            ]
        }
        InboxKind::Edit => {
            let decide = |name: &str, text: &str, action: AgentEditAction| {
                act(p, item, (name, text, false), move |s, _, item| inbox::decide_edit(s, item, action))
            };
            vec![
                decide("dismiss", "Dismiss", AgentEditAction::Dismiss),
                decide("apply", "Apply the change", AgentEditAction::Apply),
            ]
        }
    }
}

fn lead(p: &Palette, item: &InboxItem, project: Option<&Project>) -> El {
    if matches!(item.kind, InboxKind::Signin | InboxKind::Broken) {
        return el().size(18.0, 21.0).center().child(icon(&icons::FAILED_W2, 18.0, p.danger.c()));
    }
    place_mark(p, project)
}

fn place_mark(p: &Palette, project: Option<&Project>) -> El {
    let glyph = match project {
        None => icon(&icons::GEAR, 18.0, p.ink3.c()),
        Some(project) if is_chat(project) => icon(&icons::THREADS, 18.0, p.ink3.c()),
        Some(project) => project_icon(p, project, 18.0),
    };
    el().size(18.0, 21.0).center().child(glyph)
}

/// What each choice of a question leads to.
fn choice_lines(p: &Palette, ask: &ThreadAsk) -> Vec<El> {
    let style = |weight| sans(tokens::TYPE_CONTROL, 19.5, weight);
    let choices = ask.choices.as_deref().unwrap_or_default();
    choices
        .iter()
        .filter(|choice| !choice.says.is_empty())
        .map(|choice| {
            row()
                .w_full()
                .gap(6.0)
                .items_start()
                .child(label(snippet(&choice.label), style(500.0), p.ink2.c()).wraps().max_w_frac(0.4))
                .child(
                    label(snippet(&choice.says), style(400.0), p.ink3.c()).wraps().grow(1.0).flex_basis(0.0).min_w(0.0),
                )
        })
        .collect()
}

/// What runs, word for word. The raw input of a call with a card is only in the thread.
fn detail_of(ask: &ThreadAsk) -> Option<&String> {
    match &ask.card {
        Some(card) => card.code.as_ref(),
        None => ask.detail.as_ref(),
    }
}

/// `.inbox-head`: the title of an item, its place and its time.
fn head(s: &State, p: &Palette, item: &InboxItem, project: Option<&Project>, at: f64) -> El {
    let general = item.project_id == GENERAL_SCOPE;
    headline(s, p, &item.title, project, general, at)
}

fn headline(s: &State, p: &Palette, title: &str, project: Option<&Project>, general: bool, at: f64) -> El {
    let place = match project {
        _ if general => "All projects",
        Some(project) => project.name.as_str(),
        None => "",
    };
    let when = ago(at, s.now);
    // A chat has one name: it is the title already.
    let from = if place.is_empty() || place == title { when } else { format!("{place} · {when}") };
    row()
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .items_center()
        .child(label(title, sans(tokens::TYPE_UI, 21.0, 500.0), p.ink.c()).wraps().max_w_full())
        .child(label(from, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps().max_w_full())
}

/// The words of an item: its title and place, what it asks, and its change.
fn words(s: &State, p: &Palette, item: &InboxItem, project: Option<&Project>) -> El {
    let text = |words: &str, color| label(words, sans(tokens::TYPE_UI, 21.0, 400.0), color).wraps();
    let head = head(s, p, item, project, item.at.0).children(inbox::is_new(s, item).then(|| unread_dot(p)));
    let ask = item.ask.as_ref();
    // All of a question shows when it can be answered here.
    let whole = ask.is_some_and(|ask| ask.whole);
    let about = item.text.as_ref().map(|words| match whole {
        true => written_words(words, p, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink2),
        false => text(&snippet(words), p.ink2.c()).max_lines(3),
    });
    let card = ask.and_then(|ask| ask.card.as_ref());
    let detail = ask.and_then(detail_of);
    let detail = detail.zip(ask).map(|(detail, ask)| (detail, is_whole(ask))).map(|(detail, whole)| {
        let shown = if whole { detail.clone() } else { format!("{detail}…") };
        col()
            .w_full()
            .mt(4.0)
            .mb(2.0)
            .py(8.0)
            .px(10.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
            .child(label(shown, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()).wraps())
    });
    let answer = inbox::answer_of(item).map(|(thread_id, at)| inbox::unread_key(thread_id, at).0);
    let failed = s.inbox.failed.as_ref().filter(|(id, _)| *id == item.id || Some(id) == answer.as_ref());
    col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(3.0)
        .child(head)
        .children(item.asks.as_ref().map(|words| text(words, p.ink.c())))
        .children(about)
        .children(item.note.as_ref().map(|words| text(words, p.ink2.c())))
        .children(
            card.and_then(|card| ask::thread_links(p, &format!("inbox-{}-thread", item.id), &item.project_id, card)),
        )
        .children(ask.and_then(|ask| ask.reason.as_ref()).map(|reason| {
            let words = if card.is_some() { format!("Auto mode stopped this. {reason}") } else { reason.clone() };
            written_words(&words, p, sans(tokens::TYPE_UI, 21.0, 400.0), p.danger)
        }))
        .children(card.and_then(|card| ask::facts(p, &card.facts, card.project.is_some())))
        .children(detail)
        .children(
            card.and_then(|card| card.link.as_ref())
                .map(|to| ask::link(p, format!("inbox-{}-link", item.id), &to.label, &to.url)),
        )
        .children(ask.into_iter().flat_map(|ask| choice_lines(p, ask)))
        .children(item.change.clone().map(|mut change| {
            if item.asks.is_some() {
                change.status.clear();
            }
            change_line(p, &format!("inbox-{}", item.id), &change)
        }))
        .children(
            item.dismissed.as_ref().map(|dismissed| text(&format!("You dismissed it. {}", dismissed.says), p.ink.c())),
        )
        .children(failed.map(|(_, reason)| text(reason, p.danger.c())))
}

/// `.inbox-put`: out of the list with no answer.
fn put_away(p: &Palette, item: &InboxItem) -> El {
    let one = |name: &str, words: &str, help: &str, glyph, to: Put| {
        let of = item.clone();
        icon_button(p, glyph)
            .help(help)
            .label(format!("{words}: {}", item.title))
            .key(format!("inbox-{}-{name}", item.id))
            .on_press(move |s: &mut State| inbox::put(s, &of, to))
    };
    // A suggestion has Dismiss as an answer: it ends the suggestion.
    let dismiss = (item.kind != InboxKind::Edit).then(|| {
        let help = "Dismiss: until there is something new. This answers nothing.";
        one("away", "Dismiss", help, &icons::CLOSE, Put::Dismissed)
    });
    row()
        .child(one("later", "Later", "Later: for a day, or until it changes", &icons::CLOCK, Put::Later))
        .children(dismiss)
}

fn open_window(s: &mut State, project_id: String, thread_id: String) {
    crate::thread_window::open(s, project_id, thread_id);
}

/// The menu of an item, which a right click opens (`itemMenu`).
fn item_menu(s: &State, tx: &mut Tx, at: PointerPress, item: &InboxItem) {
    let thread_id = item.thread_id.clone().filter(|_| item.kind != InboxKind::Signin);
    let answer = inbox::answer_of(item).filter(|_| inbox::is_new(s, item)).map(|(id, at)| (id.clone(), at));
    let away = !item.later && item.kind != InboxKind::Edit;
    let menu = PopupMenu::new()
        .items(thread_id.is_some().then(|| PopupItem::new("window", "Open in new window")))
        .items(answer.is_some().then(|| PopupItem::new("read", "Mark as read")))
        .item(PopupItem::new("later", if item.later { "Put back" } else { "Later" }))
        .items(away.then(|| PopupItem::new("dismiss", "Dismiss")));
    let of = item.clone();
    tx.popup_menu(menu, at, move |s: &mut State, picked, _| match (picked, thread_id, answer) {
        (Some("window"), Some(thread_id), _) => open_window(s, of.project_id, thread_id),
        (Some("read"), _, Some((thread_id, at))) => inbox::read_answer(s, thread_id, at),
        (Some("later"), ..) => inbox::put(s, &of, if of.later { Put::Back } else { Put::Later }),
        (Some("dismiss"), ..) => inbox::put(s, &of, Put::Dismissed),
        _ => {}
    });
}

/// Opens what an item was about. There is no sign-in to go to any more, only its thread.
fn open_past(s: &mut State, tx: &mut Tx, item: &InboxItem) {
    match (item.kind, &item.thread_id) {
        (InboxKind::Edit, _) | (_, None) => open(s, tx, item),
        (_, Some(thread_id)) => beside::open(s, item.project_id.clone(), thread_id.clone()),
    }
}

/// An item that is over. All of it is in its thread.
fn past_row(s: &State, p: &Palette, past: &InboxPast, shown: Shown) -> El {
    let item = &past.item;
    let project = s.data.projects.iter().find(|project| project.id == item.project_id);
    let text = |words: &str, color| label(words, sans(tokens::TYPE_UI, 21.0, 400.0), color).wraps();
    let about = item.text.as_ref().or(item.asks.as_ref());
    let detail = item.ask.as_ref().and_then(detail_of).map(|detail| {
        col()
            .w_full()
            .mt(4.0)
            .mb(2.0)
            .py(8.0)
            .px(10.0)
            .radius(tokens::RADIUS_CONTROL)
            .fill(p.sunken.c())
            .child(label(detail, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink2.c()).wraps().max_lines(3))
    });
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(3.0)
        .child(head(s, p, item, project, past.ended_at.0))
        .children(about.map(|words| text(&snippet(words), p.ink2.c()).max_lines(3)))
        .children(detail)
        .children(item.change.clone().map(|mut change| {
            change.status.clear();
            change_line(p, &format!("inbox-past-{}", past.id), &change)
        }))
        .child(text(&past.how, p.ink.c()));
    let of = item.clone();
    let press = move |s: &mut State, tx: &mut Tx| match &of.thread_id {
        Some(thread_id) if of.kind == InboxKind::Change && of.threads.0 > 1.0 => {
            open_attempts(s, of.project_id.clone(), thread_id.clone());
        }
        Some(thread_id) if of.kind == InboxKind::Change => {
            open_changes(s, of.project_id.clone(), thread_id.clone());
        }
        _ => open_past(s, tx, &of),
    };
    let see = match item.kind {
        InboxKind::Change => "See the changes",
        InboxKind::Edit => "See all suggestions",
        _ => "Open the thread",
    };
    let see = button(p, see, false, 32.0).key(format!("inbox-past-{}-open", past.id)).on_press(press);
    let main = row().w_full().gap(14.0).items_start().child(lead(p, item, project)).child(words);
    let body = if shown.narrow {
        col().w_full().gap(12.0).child(main).child(row().w_full().pl(32.0).child(see))
    } else {
        let main = col().grow(1.0).flex_basis(0.0).min_w(0.0).child(main);
        row().w_full().gap(14.0).items_center().child(main).child(see)
    };
    let of = item.clone();
    col()
        .key(format!("inbox-past-{}", past.id))
        .w_full()
        .py(14.0)
        .px(12.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .child(body)
        .on_press(move |s: &mut State, tx: &mut Tx| open_past(s, tx, &of))
}

/// What is dismissed and still open, and what is over.
fn history(s: &State, p: &Palette, items: &[&InboxItem], shown: Shown) -> El {
    let title = |text: String| row().pb(10.0).child(label(text, sans(13.0, 19.5, 500.0), p.ink3.c()));
    let mut away: Vec<_> =
        items.iter().filter_map(|item| item.dismissed.as_ref().map(|dismissed| (dismissed.at.0, *item))).collect();
    away.sort_by(|a, b| b.0.total_cmp(&a.0));
    let none_away = away.is_empty();
    let dismissed = (!none_away).then(|| {
        col()
            .w_full()
            .child(title(format!("Dismissed, still open · {}", away.len())))
            .children(away.iter().map(|(_, item)| item_row(s, p, item, shown)))
    });
    let quiet = |words: &str| label(words, sans(14.0, 21.0, 400.0), p.ink3.c()).wraps();
    let past = match &s.inbox.past {
        _ if s.inbox.no_past => Some(quiet("Update your deployment to see the history.")),
        None if s.inbox.past_failed => {
            Some(super::failed::part(p, "The history did not load", |s: &mut State| inbox::show_history(s, true)))
        }
        None => Some(quiet("Loading")),
        Some(past) if past.is_empty() => none_away.then(|| {
            blank(
                p,
                None,
                "No history yet",
                None,
                "What you answer, merge or dismiss shows up here, and what ends without you.".to_owned(),
            )
        }),
        Some(past) => Some(
            col()
                .w_full()
                .child(title("Done".to_owned()))
                .children(past.iter().map(|past| past_row(s, p, past, shown))),
        ),
    };
    col().w_full().gap(32.0).children(dismissed).children(past)
}

/// `.inbox-item`
fn item_row(s: &State, p: &Palette, item: &InboxItem, shown: Shown) -> El {
    let project = s.data.projects.iter().find(|project| project.id == item.project_id);
    let away = item.later && item.dismissed.is_none();
    let actions = if away { Vec::new() } else { actions(p, item) };
    let put = (!item.later).then(|| put_away(p, item));
    let back =
        item.later.then(|| act(p, item, ("back", "Put back", false), |s, _, item| inbox::put(s, item, Put::Back)));
    let actions: Vec<El> = back.into_iter().chain(actions).collect();
    let under = shown.narrow || actions.len() > if shown.tight { 1 } else { 2 };
    let main = row().w_full().gap(14.0).items_start().child(lead(p, item, project)).child(words(s, p, item, project));
    let body = if under {
        let answers = (!actions.is_empty()).then(|| row().w_full().pl(32.0).gap(8.0).flex_wrap().children(actions));
        // The answers have a line of their own, and Later and Dismiss stand at the end of the title's.
        col()
            .w_full()
            .gap(12.0)
            .child(main.pr(72.0))
            .children(answers)
            .children(put.map(|put| put.pin(None, Some(-7.0), Some(-8.0), None)))
    } else {
        row()
            .w_full()
            .gap(14.0)
            .items_center()
            .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(main))
            // Long answers take a line each, and leave half of the row to the words.
            .child(
                row().max_w_frac(0.5).gap(8.0).flex_wrap().justify_end().items_center().children(put).children(actions),
            )
    };
    let (of, menu_of) = (item.clone(), item.clone());
    col()
        .key(format!("inbox-{}", item.id))
        .w_full()
        .py(14.0)
        .px(12.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .hover_group()
        .child(body)
        .on_press(move |s: &mut State, tx: &mut Tx| open(s, tx, &of))
        .on_secondary_press(move |s: &mut State, at, tx: &mut Tx| item_menu(s, tx, at, &menu_of))
}

/// An answer to read. It asks for nothing, so its one button only takes it away (`unreadRow`).
fn unread_row(s: &State, p: &Palette, one: &InboxUnread, shown: Shown) -> El {
    let project = s.data.projects.iter().find(|project| project.id == one.project_id);
    let (id, _) = inbox::unread_key(&one.thread_id, one.at);
    let text = |words: &str, color| label(words, sans(tokens::TYPE_UI, 21.0, 400.0), color).wraps();
    let failed = s.inbox.failed.as_ref().filter(|(failed, _)| *failed == id);
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(3.0)
        .child(headline(s, p, &one.title, project, false, one.at.0).child(unread_dot(p)))
        .children(one.text.as_ref().map(|words| text(&snippet(words), p.ink2.c()).max_lines(3)))
        .children(failed.map(|(_, reason)| text(reason, p.danger.c())));
    let main = row().w_full().gap(14.0).items_start().child(place_mark(p, project)).child(words);
    let (thread_id, at) = (one.thread_id.clone(), one.at);
    let read = button(p, "Mark as read", false, 32.0)
        .key(format!("inbox-{id}-read"))
        .on_press(move |s: &mut State| inbox::read_answer(s, thread_id.clone(), at));
    let body = if shown.narrow {
        col().w_full().gap(12.0).child(main).child(row().w_full().pl(32.0).child(read))
    } else {
        let main = col().grow(1.0).flex_basis(0.0).min_w(0.0).child(main);
        row().w_full().gap(14.0).items_center().child(main).child(read)
    };
    let (project_id, thread_id) = (one.project_id.clone(), one.thread_id.clone());
    let of = one.clone();
    col()
        .key(format!("inbox-{id}"))
        .w_full()
        .py(14.0)
        .px(12.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .hover_group()
        .child(body)
        .on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()))
        .on_secondary_press(move |_: &mut State, at, tx: &mut Tx| {
            let menu = PopupMenu::new()
                .item(PopupItem::new("window", "Open in new window"))
                .item(PopupItem::new("read", "Mark as read"));
            let InboxUnread { project_id, thread_id, at: until, .. } = of.clone();
            tx.popup_menu(menu, at, move |s: &mut State, picked, _| match picked {
                Some("window") => open_window(s, project_id, thread_id),
                Some("read") => inbox::read_answer(s, thread_id, until),
                _ => {}
            });
        })
}

fn many(count: f64, what: &str) -> String {
    format!("{count} {what}{}", if count == 1.0 { "" } else { "s" })
}

fn nothing(s: &State, p: &Palette) -> El {
    let (working, projects) = s.inbox.now.as_ref().map_or((0.0, 0.0), |now| (now.working.0, now.working_projects.0));
    let does = if working == 1.0 { "works" } else { "work" };
    let now = if working == 0.0 {
        "No thread works now.".to_owned()
    } else {
        format!("{} {does} in {}.", many(working, "thread"), many(projects, "project"))
    };
    let did = s.inbox.now.as_ref().and_then(|now| inbox::did_today(now, s.now));
    let about = format!("{now} Questions and finished changes of all projects show up here.");
    blank(p, Some(scene(p)), "Nothing needs you", did, about)
}

/// `.inbox-none`
fn blank(p: &Palette, picture: Option<El>, title: &str, did: Option<String>, about: String) -> El {
    let line = |words: String, color| {
        label(words, sans(tokens::TYPE_UI, 21.0, 400.0), color).wraps().align(rune::Align::Center).max_w(420.0)
    };
    col()
        .w_full()
        .py(48.0)
        .gap(6.0)
        .items_center()
        .children(picture.map(|picture| row().pb(14.0).child(picture)))
        .child(label(title, sans(tokens::TYPE_CARD_TITLE, 26.0, 600.0), p.ink.c()))
        .children(did.map(|did| line(did, p.ink2.c())))
        .child(line(about, p.ink3.c()))
}

/// The list is `width` wide.
pub fn view(s: &State, p: &Palette, width: f32) -> El {
    let shown = Shown { narrow: width <= WIDE, tight: width <= WIDE_FOR_TWO };
    let items = inbox::items(s);
    let head = |text: String| label(text, sans(13.0, 19.5, 500.0), p.ink3.c());
    let in_group = |group: InboxGroup| -> Vec<&InboxItem> {
        items.iter().copied().filter(|item| item.group == group && !item.later).collect()
    };
    let section = |head: El, items: &[&InboxItem]| {
        let rows = items.iter().map(|item| item_row(s, p, item, shown));
        col().w_full().child(row().pb(10.0).child(head)).children(rows)
    };
    let main: Vec<El> = [(InboxGroup::Waiting, "Waiting on you"), (InboxGroup::Review, "Finished changes")]
        .into_iter()
        .filter_map(|(group, title)| {
            let found = in_group(group);
            (!found.is_empty()).then(|| section(head(format!("{title} · {}", found.len())), &found))
        })
        .collect();
    let folded = |key: &'static str, title: &str, items: Vec<&InboxItem>, open: bool, toggle: fn(&mut State)| {
        let glyph = if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
        let line = row()
            .gap(6.0)
            .items_center()
            .child(head(format!("{title} · {}", items.len())))
            .child(icon(glyph, 14.0, p.ink3.c()))
            .key(key)
            .on_press(toggle);
        (!items.is_empty()).then(|| section(line, if open { &items } else { &[] }))
    };
    let suggested = folded(
        "inbox-suggested",
        "Suggested by your agents",
        in_group(InboxGroup::Suggested),
        s.inbox.suggested,
        |s| s.inbox.suggested = !s.inbox.suggested,
    );
    let later = items.iter().copied().filter(|item| item.later && item.dismissed.is_none()).collect();
    let later = folded("inbox-later", "Later", later, s.inbox.later, |s| s.inbox.later = !s.inbox.later);
    let unread = inbox::unread(s);
    let to_read = (!unread.is_empty()).then(|| {
        let title = row().pb(10.0).child(head(format!("Unread messages · {}", unread.len())));
        col().w_full().child(title).children(unread.iter().map(|one| unread_row(s, p, one, shown)))
    });
    let none = (main.is_empty() && to_read.is_none()).then(|| match (&s.inbox.now, s.inbox.unread) {
        (Some(_), _) => nothing(s, p),
        (None, false) => label("Loading", sans(14.0, 21.0, 400.0), p.ink3.c()),
        (None, true) => super::failed::load(p, "The inbox did not load"),
    });
    let groups = if s.inbox.history {
        history(s, p, &items, shown)
    } else {
        col().w_full().gap(32.0).children(none).children(main).children(to_read).children(suggested).children(later)
    };
    let title = label("Inbox", sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c());
    let tabs = segmented(p, &[(false, "Open"), (true, "History")], s.inbox.history, inbox::show_history);
    let read_all = inbox::has_unread(s).then(|| {
        button(p, "Mark all as read", false, 32.0)
            .help("The answers in all threads of all projects")
            .key("inbox-read-all")
            .on_press(inbox::read_all)
    });
    let top =
        row().w_full().gap(12.0).items_center().child(title).child(row().grow(1.0)).children(read_all).child(tabs);
    let failed = s.inbox.failed.as_ref().filter(|(id, _)| id == inbox::ALL_READ);
    let failed = failed.map(|(_, reason)| label(reason, sans(tokens::TYPE_UI, 21.0, 400.0), p.danger.c()).wraps());
    let page = col().w_full().max_w(824.0).gap(28.0).child(top).children(failed).child(groups);
    let page = if shown.narrow { page.pt(24.0).px(16.0).pb(48.0) } else { page.pt(48.0).px(32.0).pb(72.0) };
    col()
        .key("inbox-scroll")
        .w_full()
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().child(page))
}
