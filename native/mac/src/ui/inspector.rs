//! The tab Session of a chat (`Inspector.ts` in the web app). Gray only, because nothing here asks
//! for an action.

use super::parts::Words as _;
use rune::{Color, El, ScrollSpec, col, el, row};

use super::composer::{money, token_count};
use super::parts::{button, elevate, icon, label};
use crate::app::{State, model_name};
use crate::beside::on_side;
use crate::generated::contract::{
    ContextPart, ModelCall, PromptSection, PromptSectionChange, RunCalls, ThreadInspection,
};
use crate::generated::icons;
use crate::generated::num::Num;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};
use crate::web::duration;

/// The mark of a number that the provider did not give. It is never shown as zero.
const MISSING: &str = "Not reported";

/// Runs on the page before "Show older runs".
const SHOWN: usize = 5;

const WIDEST: f32 = 824.0;

/// "4.2s", "38s", "2m 10s" (`secondsOf`).
fn seconds(ms: f64) -> String {
    if ms < 9950.0 { format!("{:.1}s", ms / 1000.0) } else { duration(ms) }
}

fn plural(count: usize, word: &str) -> String {
    format!("{count} {word}{}", if count == 1 { "" } else { "s" })
}

/// "128,400", or that the number is missing.
fn count(value: Option<Num>) -> String {
    let Some(value) = value else { return MISSING.into() };
    let digits = format!("{}", value.0.round() as u64);
    let mut out = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// `mcp__server__tool` as people know it.
fn tool_name(name: &str) -> String {
    match name.strip_prefix("mcp__").and_then(|rest| rest.split_once("__")) {
        Some((server, tool)) => format!("{server}: {tool}"),
        None => name.to_owned(),
    }
}

fn date_time(at: f64) -> String {
    let Ok(stamp) = jiff::Timestamp::from_millisecond(at as i64) else { return String::new() };
    stamp.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%b %-d, %-I:%M %p").to_string()
}

fn meta(p: &Palette, text: impl Into<String>) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
}

fn note(p: &Palette, text: &str) -> El {
    meta(p, text).wraps().w_full()
}

fn heading(p: &Palette, text: &str, about: Option<&str>) -> El {
    let title = label(text, sans(14.0, 21.0, 600.0), p.ink.c());
    col().w_full().gap(3.0).child(title).children(about.map(|about| note(p, about)))
}

fn section(parts: impl IntoIterator<Item = El>) -> El {
    col().w_full().gap(8.0).children(parts)
}

/// A track `width` wide, filled from `left` for `share` of it.
fn bar(width: f32, left: f64, share: f64, track: Color, ink: Color) -> El {
    let left = (left.clamp(0.0, 1.0) as f32 * width).min(width - 2.0);
    let long = (share.clamp(0.0, 1.0) as f32 * width).clamp(2.0, width - left);
    let fill = el().size(long, 6.0).radius(tokens::RADIUS_PILL).fill(ink).absolute(left, 0.0);
    el().size(width, 6.0).radius(tokens::RADIUS_PILL).fill(track).child(fill)
}

fn number(p: &Palette, width: f32, text: String) -> El {
    row().w(width).justify_end().child(label(text, sans(13.0, 19.5, 400.0), p.ink3.c()))
}

fn name(p: &Palette, text: &str) -> El {
    label(text, sans(13.0, 19.5, 400.0), p.ink2.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate()
}

fn is_open(s: &State, key: &str, at_first: bool) -> bool {
    s.inspector.turned.contains(key) != at_first
}

/// A row that opens to `inside`. With nothing inside it is only a row.
fn fold(s: &State, p: &Palette, key: String, at_first: bool, line: El, inside: Option<El>) -> El {
    let right = s.right;
    let Some(inside) = inside else {
        return line.child(el().w(12.0));
    };
    let open = is_open(s, &key, at_first);
    let glyph = if open { &icons::CHEVRON_DOWN_W24 } else { &icons::CHEVRON_RIGHT_W24 };
    let line = line
        .child(icon(glyph, 12.0, p.ink3.c()))
        .key(s.at(&format!("inspect-{key}")))
        .on_press(move |s: &mut State| on_side(s, right, |s| crate::inspector::turn(s, &key)));
    col().w_full().child(line).children(open.then_some(inside))
}

fn line() -> El {
    row().w_full().h(34.0).gap(12.0).items_center()
}

fn part_row(s: &State, p: &Palette, part: &ContextPart, most: f64, width: f32) -> El {
    let head = line()
        .child(name(p, &part.name))
        .child(bar(width, 0.0, part.tokens.0 / most.max(1.0), p.track.c(), p.ink3.c()))
        .child(number(p, 52.0, token_count(part.tokens.0)));
    let items = (!part.items.is_empty()).then(|| {
        col().w_full().pt(2.0).pr(24.0).pb(10.0).pl(16.0).gap(6.0).children(part.items.iter().map(|item| {
            let name = meta(p, tool_name(&item.name)).grow(1.0).flex_basis(0.0).min_w(0.0).truncate();
            row().w_full().gap(12.0).child(name).child(meta(p, token_count(item.tokens.0)))
        }))
    });
    fold(s, p, format!("part-{}", part.name), false, head, items)
}

/// What the call did: the tools that it asked for, or the answer (`didOf`).
fn did(call: &ModelCall, run: &RunCalls) -> String {
    if !call.tools.is_empty() {
        return call.tools.iter().map(|tool| tool_name(&tool.name)).collect::<Vec<_>>().join(", ");
    }
    match (call.ended_at, run.ended_at) {
        (Some(_), _) => "Answer",
        (None, None) => "Working",
        (None, Some(_)) => "Stopped",
    }
    .into()
}

/// Where the call stands in its run. With no start there is only its end (`barOf`).
fn call_bar(p: &Palette, call: &ModelCall, run: &RunCalls, end: f64, width: f32) -> El {
    let from = call.started_at.or(call.ended_at).map(|at| at.0);
    let to = call.ended_at.map(|at| at.0).or(if run.ended_at.is_none() { Some(end) } else { from });
    let whole = (end - run.started_at.0).max(1.0);
    match (from, to) {
        (Some(from), Some(to)) => {
            let point = if call.started_at.is_none() { f64::from(6.0 / width) } else { 0.0 };
            let left = (from - run.started_at.0) / whole - point;
            bar(width, left, ((to - from) / whole).max(point), p.track.c(), p.ink3.c())
        }
        _ => el().size(width, 6.0).radius(tokens::RADIUS_PILL).fill(p.track.c()),
    }
}

fn call_row(s: &State, p: &Palette, call: &ModelCall, run: &RunCalls, end: f64, room: f32) -> El {
    let narrow = room < 572.0;
    let or_dash = |text: Option<String>| text.unwrap_or_else(|| "–".into());
    let took = call.started_at.zip(call.ended_at).map(|(from, to)| to.0 - from.0);
    let part = |value: Option<Num>| value.map_or(0.0, |value| value.0);
    let input = call.input_tokens.map(|new| new.0 + part(call.cache_read_tokens) + part(call.cache_write_tokens));
    let agent = call.agent.as_ref().map(|agent| {
        let name = label(agent, sans(tokens::TYPE_MICRO, 16.0, 400.0), p.ink2.c());
        row().px(7.0).py(1.0).radius(tokens::RADIUS_PILL).fill(p.sunken.c()).child(name)
    });
    // A provider that gives no cost of a call has no column for it.
    let priced = run.calls.iter().any(|call| call.cost_usd.is_some());
    let head = line()
        .child(
            row()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .children(agent)
                .child(name(p, &did(call, run))),
        )
        .child(call_bar(p, call, run, end, bar_width(room)))
        .child(number(p, 52.0, or_dash(took.map(seconds))))
        .children((!narrow).then(|| number(p, 64.0, or_dash(input.map(|input| format!("{} in", token_count(input)))))))
        .children(
            (!narrow)
                .then(|| number(p, 64.0, or_dash(call.output_tokens.map(|out| format!("{} out", token_count(out.0)))))),
        )
        .children(priced.then(|| number(p, 52.0, or_dash(call.cost_usd.map(|usd| money(usd.0))))));
    let facts = [
        ("Model", call.model.as_deref().map_or(MISSING.into(), model_name)),
        ("Time", took.map_or(MISSING.into(), seconds)),
        ("Cost", call.cost_usd.map_or(MISSING.into(), |usd| money(usd.0))),
        ("New input tokens", count(call.input_tokens)),
        ("Read from cache", count(call.cache_read_tokens)),
        ("Written to cache", count(call.cache_write_tokens)),
        ("Output tokens", count(call.output_tokens)),
    ];
    let small = sans(13.0, 19.5, 400.0);
    let facts = col().w_full().pt(4.0).pr(24.0).pb(12.0).pl(16.0).gap(6.0).children(facts.map(|(name, value)| {
        let name = label(name, small, p.ink3.c());
        row().w_full().gap(12.0).justify_between().child(name).child(label(value, small, p.ink.c()))
    }));
    fold(s, p, format!("call-{}-{}", run.id, call.id), false, head, Some(facts))
}

fn bar_width(room: f32) -> f32 {
    (room * if room < 572.0 { 0.24 } else { 0.34 }).round()
}

fn run_block(s: &State, p: &Palette, run: &RunCalls, newest: bool, room: f32) -> El {
    let end = run.ended_at.map_or(s.now.max(run.started_at.0), |at| at.0);
    let dropped = run.dropped.0 as usize;
    let time = if run.ended_at.is_some() { duration(end - run.started_at.0) } else { "Working".into() };
    let about = [date_time(run.started_at.0), time, plural(run.calls.len() + dropped, "model call")].join(" · ");
    let prompt = if run.prompt.is_empty() { "No text" } else { &run.prompt };
    let title = label(prompt, sans(14.0, 21.0, 400.0), p.ink2.c()).max_w_full().truncate();
    let cost = match (run.cost_usd, run.ended_at) {
        (Some(usd), _) => money(usd.0),
        (None, Some(_)) => "No cost reported".into(),
        (None, None) => String::new(),
    };
    let head = row()
        .w_full()
        .py(12.0)
        .gap(12.0)
        .items_center()
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(title).child(meta(p, about)))
        .child(label(cost, sans(13.0, 19.5, 500.0), p.ink.c()));
    let first =
        (dropped > 0).then(|| note(p, &format!("The first {} of this run are not kept.", plural(dropped, "call"))));
    let calls = col()
        .w_full()
        .pb(10.0)
        .children(first)
        .children(run.calls.iter().map(|call| call_row(s, p, call, run, end, room - 30.0)));
    el().w_full().px(14.0).child(fold(s, p, format!("run-{}", run.id), newest, head, Some(calls)))
}

/// The section's own heading, or its key: the first one has none (`titleOf`).
fn title_of(section: &PromptSection) -> String {
    let first = section.text.lines().next().unwrap_or_default();
    let title = first.trim_start_matches('#');
    if title.len() < first.len() && title.starts_with(' ') {
        return title.trim().to_owned();
    }
    let words = section.key.replace('-', " ");
    let mut letters = words.chars();
    letters.next().map(|letter| letter.to_uppercase().collect::<String>() + letters.as_str()).unwrap_or_default()
}

fn section_row(s: &State, p: &Palette, section: &PromptSection) -> El {
    let change = section.change.map(|change| match change {
        PromptSectionChange::Changed => "Changed later",
        PromptSectionChange::Added => "Added later",
        PromptSectionChange::Removed => "Removed later",
    });
    let head = line().child(name(p, &title_of(section))).children(change.map(|change| meta(p, change))).child(number(
        p,
        52.0,
        token_count(section.tokens.0),
    ));
    let text = label(&section.text, mono(tokens::TYPE_META, 19.4, 400.0), p.ink2.c());
    let text = col()
        .w_full()
        .px(14.0)
        .py(12.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .child(text.wraps().selectable(true).w_full());
    let key = format!("section-{}-{}", section.key, change.unwrap_or_default());
    fold(s, p, key, false, head, Some(el().w_full().pt(2.0).pb(12.0).child(text)))
}

fn sections(s: &State, p: &Palette, found: &ThreadInspection, room: f32) -> Vec<El> {
    let context = &found.context;
    let used = context.used_tokens.map(|used| used.0);
    let window = context.window_tokens.map(|window| window.0);
    let total = match (used, window) {
        (None, _) => "Not known yet".into(),
        (Some(used), None) => format!("{} tokens", token_count(used)),
        (Some(used), Some(window)) => format!("{} of {} tokens", token_count(used), token_count(window)),
    };
    let share = used.zip(window).filter(|(_, window)| *window > 0.0).map(|(used, window)| used / window);
    let most = context.parts.first().map_or(0.0, |part| part.tokens.0);
    let rows = context.parts.iter().map(|part| part_row(s, p, part, most, bar_width(room)));
    let context = section(
        [
            heading(p, "Context", (!context.parts.is_empty()).then_some(context.note.as_str())),
            label(total, sans(13.0, 19.5, 400.0), p.ink.c()),
        ]
        .into_iter()
        .chain(share.map(|share| bar(room, 0.0, share, p.track.c(), p.ink3.c())))
        .chain([col().w_full().children(rows)]),
    );

    let right = s.right;
    let shown = if s.inspector.older { found.runs.len() } else { found.runs.len().min(SHOWN) };
    let runs = if found.runs.is_empty() {
        note(p, "No calls yet. Runs from before this view have no list.")
    } else {
        let blocks = found.runs[..shown].iter().enumerate().flat_map(|(at, run)| {
            let rule = (at > 0).then(|| el().w_full().h(1.0).fill(p.line.c()));
            rule.into_iter().chain([run_block(s, p, run, at == 0, room)])
        });
        elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()).children(blocks), p.e1)
    };
    let older = (shown < found.runs.len()).then(|| {
        let more = button(p, "Show older runs", false, 32.0)
            .key(s.at("inspect-older"))
            .on_press(move |s: &mut State| s.side(right).inspector.older = true);
        row().w_full().justify_center().child(more)
    });
    let about = "A bar is the time of one call in its run. Tools work in the gaps.";
    let calls = section([heading(p, "Model calls", Some(about)), runs].into_iter().chain(older));

    let about = if found.prompt.sent {
        "What Farstep told the agent. The sizes are estimates."
    } else {
        "What Farstep tells the agent with the next message. The sizes are estimates."
    };
    let texts = found.prompt.sections.iter().map(|section| section_row(s, p, section));
    let prompt = section(
        [heading(p, "Prompt", Some(about))]
            .into_iter()
            .chain(found.prompt.unseen.as_ref().map(|unseen| note(p, unseen)))
            .chain([col().w_full().children(texts)]),
    );
    vec![context, calls, prompt]
}

/// `room`: the width of the thread's page, without its panel.
pub fn view(s: &State, p: &Palette, room: f32) -> El {
    let inner = room.min(WIDEST) - 48.0;
    let parts = match &s.inspector.found {
        None => vec![note(p, "Loading")],
        Some(Err(())) => vec![super::failed::part(p, "This session did not load", crate::inspector::try_again)],
        Some(Ok(found)) => sections(s, p, found, inner),
    };
    let column = col().w_full().max_w(WIDEST).pt(28.0).px(24.0).pb(48.0).gap(36.0).children(parts);
    col()
        .key(s.at("thread-inspector"))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().child(column))
}
