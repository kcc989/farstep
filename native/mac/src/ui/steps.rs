//! A block of agent steps (`stepsView` in `ThreadPage.ts`): one summary line, "Searched the
//! web, read a page", that opens to one row a step. A search row opens to its sources, a
//! page row to its text, and a run of commands or edits to the single steps.

use std::collections::HashMap;

use rune::{El, Tx, col, el, row};

use super::parts::{icon, label, spinner};
use crate::app::{State, ask_favicons};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};
use crate::web::{
    Source, StepKind, group_steps, host_of, is_diff, is_search_tool, result_of, sources_of, step_group_label,
    steps_live, steps_summary, target_of, url_of, verb_of,
};

/// One tool call of a block.
#[derive(Clone, Copy)]
pub struct Call<'a> {
    pub id: &'a str,
    pub call_id: &'a str,
    pub name: &'a str,
    pub input: &'a str,
}

/// A tool call's output and whether it failed, by call id.
pub type Results<'a> = HashMap<&'a str, (&'a str, bool)>;

/// The most text of one output a row draws: the web app scrolls the rest.
const OUTPUT_LIMIT: usize = 4000;

/// How a step's key in `State::open_steps` is spelled.
pub fn step_key(id: &str) -> String {
    format!("step-{id}")
}

fn group_key(first: &str) -> String {
    format!("group-{first}")
}

/// Every source the block's search steps found, in order, once each.
pub fn block_sources(calls: &[Call<'_>], results: &Results<'_>) -> Vec<Source> {
    let mut seen = std::collections::HashSet::new();
    calls
        .iter()
        .filter(|call| is_search_tool(call.name))
        .filter_map(|call| results.get(call.call_id).filter(|(_, failed)| !failed))
        .flat_map(|(output, _)| sources_of(output))
        .filter(|source| seen.insert(source.url.clone()))
        .collect()
}

/// The hosts whose icons the block shows now: the summary's four, and those of opened rows.
pub fn hosts_on_show(s: &State, block_id: &str, calls: &[Call<'_>], results: &Results<'_>) -> Vec<String> {
    let mut hosts: Vec<String> =
        block_sources(calls, results).iter().take(4).map(|source| host_of(&source.url)).collect();
    if s.step_open(block_id) {
        for call in calls.iter().filter(|call| s.step_open(&step_key(call.id))) {
            if is_search_tool(call.name) {
                let found = results.get(call.call_id).filter(|(_, failed)| !failed);
                hosts.extend(found.iter().flat_map(|(output, _)| sources_of(output)).map(|s| host_of(&s.url)));
            } else {
                hosts.push(host_of(&url_of(call.input)));
            }
        }
    }
    hosts
}

/// Opens or closes the row with `key`, and fetches the icons it now shows.
fn toggle(key: String) -> impl Fn(&mut State, &mut Tx) {
    move |s: &mut State, _: &mut Tx| {
        if !s.open_steps.remove(&key) {
            s.open_steps.insert(key.clone());
        }
        ask_favicons(s, false);
    }
}

/// The chevron of a row: right when closed, down when open (the web app turns it).
fn chevron(p: &Palette, open: bool) -> El {
    icon(if open { &icons::CHEVRON_DOWN_W24 } else { &icons::CHEVRON_RIGHT_W24 }, 12.0, p.ink3.c())
}

/// `.source-mark`: the site's favicon; its first letter shows when the site has none.
fn mark(s: &State, p: &Palette, url: &str, strip: bool) -> El {
    let host = host_of(url);
    let (size, radius, text) = if strip { (16.0, 999.0, 9.0) } else { (18.0, 5.0, 10.0) };
    let tile =
        el().size(size, size).center().radius(radius).clip_rounded(radius).fill(p.raised.c()).border(1.0, p.line.c());
    match s.favicons.get(&host).filter(|image| image.is_ready() && image.error().is_none()) {
        Some(image) => tile.child(el().size(size - 2.0, size - 2.0).pixels_fit(image.pixels(), rune::SurfaceFit::Fit)),
        None => {
            let letter: String = host.chars().take(1).flat_map(char::to_uppercase).collect();
            tile.child(label(letter, sans(text, text, 600.0), p.ink2.c()))
        }
    }
}

/// `.source-strip`: "· [G][M][W] 12 sources" beside the summary, as Claude shows it.
fn source_strip(s: &State, p: &Palette, sources: &[Source]) -> Option<El> {
    if sources.is_empty() {
        return None;
    }
    let style = sans(14.0, 21.0, 400.0);
    let marks = sources.iter().take(4).enumerate().map(|(index, source)| {
        let one = mark(s, p, &source.url, true);
        if index == 0 { one } else { one.ml(-5.0) }
    });
    let count = if sources.len() == 1 { "1 source".to_owned() } else { format!("{} sources", sources.len()) };
    Some(row().gap(6.0).items_center().child(label("·", style, p.ink3.c())).child(row().children(marks)).child(label(
        count,
        style,
        p.ink3.c(),
    )))
}

/// `.source`: one result, which opens its page in the browser.
fn source_link(s: &State, p: &Palette, source: &Source) -> El {
    let url = source.url.clone();
    let style = sans(13.5, 20.25, 400.0);
    row()
        .w_full()
        .h(32.0)
        .px(8.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.raised.c())
        .child(mark(s, p, &source.url, false))
        .child(label(&source.title, style, p.ink2.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(host_of(&source.url), style, p.ink3.c()))
        .on_press(move |_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&url);
        })
}

/// `.code`: a tool's input or output as it was written.
fn code(p: &Palette, text: &str) -> El {
    let shown: String = text.chars().take(OUTPUT_LIMIT).collect();
    el().w_full()
        .py(10.0)
        .px(12.0)
        .radius(10.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        // A long word, as one line of JSON is, breaks inside the box.
        .child(label(shown, mono(tokens::TYPE_CODE, 20.0, 400.0), p.ink2.c()).wrap_anywhere().w_full())
}

/// `.diff`: an edit's output, with added and removed lines tinted.
fn diff(p: &Palette, text: &str) -> El {
    let style = mono(tokens::TYPE_CODE, 21.0, 400.0);
    let lines = text.split('\n').take(400).map(|line| {
        let (sign, body) = match line.chars().next() {
            Some('+') => ("+", &line[1..]),
            Some('-') => ("−", &line[1..]),
            _ => ("", line),
        };
        let ink = match sign {
            "−" => p.diff_del_ink.c(),
            _ if line.starts_with("@@") => p.ink3.c(),
            _ => p.ink.c(),
        };
        let mut line_row = row()
            .w_full()
            .pr(14.0)
            .child(el().w(28.0).center().child(label(sign, style, p.ink3.c())))
            .child(label(body, style, ink).grow(1.0).flex_basis(0.0).min_w(0.0).truncate());
        line_row = match sign {
            "+" => line_row.fill(p.diff_add.c()),
            "−" => line_row.fill(p.diff_del.c()),
            _ => line_row,
        };
        line_row
    });
    col()
        .w_full()
        .py(8.0)
        .radius(tokens::RADIUS_CARD)
        .clip_rounded(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .children(lines)
}

/// `.step-row`: verb, target, result and the chevron. `inner` rows sit in an opened group.
fn step_row(
    p: &Palette,
    verb: String,
    target: Option<El>,
    result: Option<(String, bool)>,
    open: bool,
    inner: bool,
) -> El {
    let style = sans(13.5, 20.25, 400.0);
    let mut line = row()
        .w_full()
        .min_h(if inner { 36.0 } else { 40.0 })
        .px(if inner { 12.0 } else { 14.0 })
        .gap(10.0)
        .items_center()
        .hover_fill(p.sunken.c())
        .child(label(verb, style, p.ink3.c()));
    if let Some(target) = target {
        line = line.child(target.shrink().min_w(0.0).truncate());
    }
    if let Some((text, failed)) = result {
        // `.step-result` has `margin-left: auto`: it and the chevron go to the right edge.
        line = line.child(el().grow(1.0)).child(
            label(text, sans(13.0, 19.5, 400.0), if failed { p.danger.c() } else { p.ink3.c() })
                .max_w(180.0)
                .truncate(),
        );
    }
    line.child(chevron(p, open))
}

/// The content under an opened row: 10px from the sides and the foot of its step.
fn under(content: El) -> El {
    el().w_full().px(10.0).pb(10.0).child(content)
}

/// A search step lists its sources; a fetch step links the page. No raw JSON.
fn web_step(s: &State, p: &Palette, call: &Call<'_>, results: &Results<'_>) -> El {
    let search = is_search_tool(call.name);
    let result = results.get(call.call_id);
    let sources = match result {
        Some((output, false)) if search => sources_of(output),
        _ => Vec::new(),
    };
    let url = url_of(call.input);
    let refused = |output: &str| output.starts_with("Web search failed") || output.starts_with("Fetch failed");
    let status = match result {
        None => Some(("running".to_owned(), false)),
        Some((output, failed)) if *failed || refused(output) => Some(("failed".to_owned(), true)),
        Some(_) => None,
    };
    let key = step_key(call.id);
    let open = s.step_open(&key);
    let verb = if search {
        "Searched the web".to_owned()
    } else if url.is_empty() {
        "Read".to_owned()
    } else {
        format!("Read {}", host_of(&url))
    };
    let target = if search || url.is_empty() { target_of(call.input) } else { url.clone() };
    let head = step_row(p, verb, Some(label(target, sans(13.5, 20.25, 400.0), p.ink.c())), status, open, false)
        .key(key.clone())
        .on_press(toggle(key));
    let mut step = col().w_full().child(head);
    if !open {
        return step;
    }
    let output = result.map(|(output, _)| *output);
    if search && sources.is_empty() {
        return step.child(under(code(p, output.unwrap_or_default())));
    }
    let mut list = col().w_full().py(8.0).px(6.0).gap(2.0).radius(tokens::RADIUS_CONTROL).fill(p.sunken.c());
    if search {
        list = list
            .child(el().pt(2.0).px(8.0).pb(4.0).child(label(
                "Results",
                sans(tokens::TYPE_META, 18.75, 400.0),
                p.ink3.c(),
            )))
            .children(sources.iter().map(|source| source_link(s, p, source).key(source.url.clone())));
    } else {
        if !url.is_empty() {
            list = list.child(source_link(s, p, &Source { title: url.clone(), url }));
        }
        if let Some(output) = output {
            list = list.child(el().w_full().mt(6.0).child(code(p, output)));
        }
    }
    step = step.child(under(list));
    step
}

/// One step, opening to its input and output. `abstract_row` rows name only the kind of step
/// (and the file, for file steps): a command's text is detail for whoever opens the row.
fn plain_step(s: &State, p: &Palette, call: &Call<'_>, results: &Results<'_>, abstract_row: bool) -> El {
    let kind = crate::web::step_kind_of(call.name);
    let result = results.get(call.call_id);
    let failed = result.is_some_and(|(_, failed)| *failed);
    let key = step_key(call.id);
    let open = s.step_open(&key);
    let verb = if abstract_row { step_group_label(kind, 1) } else { verb_of(call.name) };
    let target = (!abstract_row || matches!(kind, StepKind::File | StepKind::Edit))
        .then(|| label(target_of(call.input), mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c()));
    let status = match (abstract_row, result) {
        (true, None) => Some(("running".to_owned(), false)),
        (true, Some(_)) => failed.then(|| ("failed".to_owned(), true)),
        (false, None) => Some(("running".to_owned(), false)),
        (false, Some((output, _))) => Some((if failed { "failed".to_owned() } else { result_of(output) }, failed)),
    };
    let head = step_row(p, verb, target, status, open, !abstract_row).key(key.clone()).on_press(toggle(key));
    let mut step = col().w_full().child(head);
    if open {
        step = step.child(under(code(p, call.input)));
        if let Some((output, _)) = result {
            step = step.child(under(if is_diff(output) { diff(p, output) } else { code(p, output) }));
        }
    }
    step
}

/// Rows with a hairline between each (`.step + .step`).
fn separated(p: &Palette, rows: impl IntoIterator<Item = El>) -> impl Iterator<Item = El> {
    let line = p.line.c();
    rows.into_iter().enumerate().map(move |(index, step)| {
        if index == 0 { step } else { step.border_sides([1.0, 0.0, 0.0, 0.0], line).border_layout() }
    })
}

/// Several steps of one kind under one row.
fn group(s: &State, p: &Palette, kind: StepKind, steps: &[Call<'_>], results: &Results<'_>) -> El {
    let first = steps[0];
    let failed = steps.iter().any(|call| results.get(call.call_id).is_some_and(|(_, failed)| *failed));
    let running = steps.iter().any(|call| !results.contains_key(call.call_id));
    let status =
        if running { Some(("running".to_owned(), false)) } else { failed.then(|| ("failed".to_owned(), true)) };
    let key = group_key(first.id);
    let open = s.step_open(&key);
    let head = step_row(p, step_group_label(kind, steps.len()), None, status, open, false)
        .key(key.clone())
        .on_press(toggle(key));
    let mut step = col().w_full().child(head);
    if open {
        let rows = steps.iter().map(|call| plain_step(s, p, call, results, false));
        step = step.child(under(
            col()
                .w_full()
                .radius(tokens::RADIUS_CONTROL)
                .clip_rounded(tokens::RADIUS_CONTROL)
                .border(1.0, p.line.c())
                .border_layout()
                .children(separated(p, rows)),
        ));
    }
    step
}

/// `.steps`: the summary line, and under it the list of steps when it is open.
pub fn view(s: &State, p: &Palette, block_id: &str, calls: &[Call<'_>], results: &Results<'_>, live: bool) -> El {
    let open = s.step_open(block_id);
    let text = if live {
        // Between two steps the model thinks: a step that is over does not run any more.
        let running = calls.iter().any(|call| !results.contains_key(call.call_id));
        steps_live(calls.last().filter(|_| running).map(|call| call.name)).to_owned()
    } else {
        steps_summary(calls.iter().map(|call| call.name))
    };
    let mut summary = row().min_h(28.0).gap(6.0).items_center();
    if live {
        summary = summary.child(spinner(13.0, p, p.ink3.c()));
    }
    summary = summary
        .child(label(text, sans(14.0, 21.0, 400.0), p.ink3.c()))
        .children(source_strip(s, p, &block_sources(calls, results)))
        .child(chevron(p, open))
        .key(format!("steps-{block_id}"))
        .on_press(toggle(block_id.to_owned()));
    let mut block = col().w_full().child(row().child(summary));
    if open {
        let rows = group_steps(calls, |call| call.name.to_owned()).into_iter().map(|(kind, steps)| {
            if matches!(kind, StepKind::Search | StepKind::Page) {
                web_step(s, p, &steps[0], results)
            } else if steps.len() == 1 {
                // One step reads as its kind ("Ran a command"); its text shows when it is opened.
                plain_step(s, p, &steps[0], results, true)
            } else {
                group(s, p, kind, &steps, results)
            }
        });
        block = block.child(
            col()
                .w_full()
                .mt(8.0)
                .radius(tokens::RADIUS_CARD)
                .clip_rounded(tokens::RADIUS_CARD)
                .border(1.0, p.line.c())
                .border_layout()
                .children(separated(p, rows)),
        );
    }
    block
}
