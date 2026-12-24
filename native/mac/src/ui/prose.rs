//! Markdown as the web app's `.prose` sets it: paragraphs, headings, lists, tables, quotes, code,
//! bold, italics and links.

use std::cell::Cell;

use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use rune::{Align, El, Link, Span, TextHighlight, Tx, col, el, rich, row};

use super::parts::{icon, label};
use crate::app::{State, copy};
use crate::code::{Kind, pieces};
use crate::generated::color::Rgba;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// 15.5px / 1.5 for prose; paragraphs and lists are 0.75em of the font size apart.
const SIZE: f32 = 15.5;
/// `.prose pre` is 12.5px, so its bottom margin is 0.75 × 12.5.
const CODE_GAP: f32 = 12.5 * 0.75;
/// How long a new word takes to fade in, in seconds.
const WORD_FADE: f32 = 0.22;

/// How the blocks of one text look.
#[derive(Clone, Copy)]
struct Look<'a> {
    p: &'a Palette,
    /// The font size; the line is `TYPE_PROSE_LEADING` of it.
    size: f32,
    /// The text is being written: new words fade in.
    live: bool,
    /// Code blocks have a copy button; this is what was copied last.
    copied: Option<Option<&'a str>>,
    /// A document, whose headings are larger than those of a message, and its marked passages.
    document: Option<&'a [Mark]>,
}

/// A passage of a part of a document that has a comment.
pub struct Mark {
    pub quote: String,
    /// The same passage can be in the part more than once: which one it is.
    pub nth: usize,
    seen: Cell<usize>,
}

impl Mark {
    pub fn new(quote: String, nth: usize) -> Self {
        Self { quote, nth, seen: Cell::new(0) }
    }
}

/// A block with the space it wants above and below it. Of two spaces that meet, the larger one
/// stays, as margins do in CSS.
struct Block {
    view: El,
    above: f32,
    below: f32,
}

/// One run of text with its styles.
#[derive(Default)]
struct Inline {
    text: String,
    spans: Vec<Span>,
    /// Inline code boxes: `.prose code`'s sunken fill and hairline ring.
    boxes: Vec<TextHighlight>,
    links: Vec<Link>,
    bold: usize,
    italic: usize,
    struck: usize,
    /// The open link: where its text starts, and its address.
    link: Option<(usize, String)>,
}

impl Inline {
    /// Takes an event that belongs in a line of text; the others come back.
    fn take<'e>(&mut self, event: Event<'e>, p: &Palette) -> Option<Event<'e>> {
        match event {
            Event::Start(Tag::Strong) => self.bold += 1,
            Event::End(TagEnd::Strong) => self.bold -= 1,
            Event::Start(Tag::Emphasis) => self.italic += 1,
            Event::End(TagEnd::Emphasis) => self.italic -= 1,
            Event::Start(Tag::Strikethrough) => self.struck += 1,
            Event::End(TagEnd::Strikethrough) => self.struck -= 1,
            Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
                self.link = Some((self.text.len(), dest_url.into_string()));
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                if let Some((start, url)) = self.link.take()
                    && ["https://", "http://", "mailto:"].iter().any(|scheme| url.starts_with(scheme))
                    && start < self.text.len()
                {
                    self.links.push(Link::new(start..self.text.len(), url.clone()).href(url));
                }
            }
            Event::Text(text) => self.push(&text, p, false),
            Event::Code(text) => self.push_code(&text, p),
            Event::SoftBreak => self.push(" ", p, false),
            Event::HardBreak => self.push("\n", p, false),
            Event::InlineHtml(html) => {
                let line = html.starts_with("<br");
                self.push(if line { "\n" } else { &html }, p, false);
            }
            other => return Some(other),
        }
        None
    }

    /// Inline code: 5px of padding each side (two no-break spaces at 10px), then the code in a box.
    fn push_code(&mut self, content: &str, p: &Palette) {
        let start = self.text.len();
        self.pad();
        self.push(content, p, true);
        self.pad();
        let end = self.text.len();
        self.boxes.push(
            TextHighlight::new(start..end, p.sunken.c())
                .ring(p.line.c(), 1.0)
                .radius(tokens::RADIUS_SMALL)
                .pad(0.0)
                .vpad(2.0),
        );
    }

    fn pad(&mut self) {
        let start = self.text.len();
        self.text.push_str("\u{a0}\u{a0}");
        self.spans.push(Span::new(start, self.text.len()).size(10.0));
    }

    fn push(&mut self, content: &str, p: &Palette, code: bool) {
        let start = self.text.len();
        self.text.push_str(content);
        let mut span = Span::new(start, self.text.len());
        let mut styled = false;
        if self.bold > 0 {
            span = span.weight(600.0).color(p.ink.c());
            styled = true;
        }
        if self.italic > 0 {
            span = span.italic();
            styled = true;
        }
        if self.struck > 0 {
            span = span.color(p.ink3.c());
            styled = true;
        }
        if self.link.is_some() {
            span = span.color(p.ink.c()).underline(p.ink3.c());
            styled = true;
        }
        if code {
            span = span.mono().size(13.5);
            styled = true;
        }
        if styled {
            self.spans.push(span);
        }
    }

    /// The text so far as an element, and an empty run after it.
    fn flush(&mut self, look: Look<'_>, font: rune::tok::TextStyle, ink: Rgba) -> Option<El> {
        let run = std::mem::take(self);
        if run.text.trim().is_empty() {
            return None;
        }
        let mut boxes = run.boxes;
        // A passage that goes over more than one line of text is not marked: its comment names it.
        for mark in look.document.unwrap_or_default() {
            for (start, found) in run.text.match_indices(&mark.quote) {
                if mark.seen.replace(mark.seen.get() + 1) == mark.nth {
                    boxes.push(TextHighlight::new(start..start + found.len(), look.p.track.c()).radius(2.0));
                }
            }
        }
        let linked = !run.links.is_empty();
        let text = rich(run.text, run.spans).font(font).color(ink.c()).wrap().text_highlights(boxes);
        let mut text = run.links.into_iter().fold(text, El::link);
        if linked {
            text = text.on_link(|_: &mut State, url: &str, tx: &mut Tx| {
                let _ = tx.open_url(url);
            });
        }
        Some(if look.live { text.reveal(WORD_FADE).wrap_greedy() } else { text.selectable(true) })
    }
}

/// The blocks of `markdown`, stacked with the prose spacing.
pub fn prose(markdown: &str, p: &Palette) -> El {
    prose_sized(markdown, p, SIZE)
}

/// `prose` for a message in a chat: its code has a copy button.
pub fn message_prose(s: &State, markdown: &str, p: &Palette) -> El {
    view(markdown, Look { p, size: SIZE, live: false, copied: Some(s.copied_id()), document: None })
}

/// `prose` for an answer that is still being written (`liveProse`).
pub fn live_prose(markdown: &str, p: &Palette) -> El {
    view(&crate::reveal::steady_markdown(markdown), Look { p, size: SIZE, live: true, copied: None, document: None })
}

/// `prose` at another font size (`.mem-prose` is 15px).
pub fn prose_sized(markdown: &str, p: &Palette, size: f32) -> El {
    view(markdown, Look { p, size, live: false, copied: None, document: None })
}

/// A whole file of code, colored by the language its name says.
pub fn code(source: &str, name: &str, p: &Palette) -> El {
    let language = name.rsplit_once('.').map_or(name, |(_, extension)| extension).to_lowercase();
    code_block(source, &language, Look { p, size: SIZE, live: false, copied: None, document: None })
}

const OPTIONS: Options = Options::ENABLE_STRIKETHROUGH.union(Options::ENABLE_TABLES).union(Options::ENABLE_TASKLISTS);

/// One part of a document that a comment can be about: a block, or one item of a list.
pub struct Part<'e> {
    events: Vec<Event<'e>>,
    item: Option<Item>,
}

#[derive(Clone, Copy)]
struct Item {
    number: Option<u64>,
    /// The digits of the last number in the list.
    digits: usize,
    /// A task, and whether it is done.
    done: Option<bool>,
    is_last: bool,
}

/// The parts of a document, in their order.
pub fn parts(markdown: &str) -> Vec<Part<'_>> {
    let mut events = Parser::new_ext(markdown, OPTIONS);
    let mut parts = Vec::new();
    while let Some(event) = events.next() {
        if let Event::Start(Tag::List(first)) = event {
            let mut items = Vec::new();
            while let Some(Event::Start(Tag::Item)) = events.next() {
                items.push(rest_of(&mut events));
            }
            let count = items.len();
            let digits = first.map_or(0, |first| (first + count as u64).to_string().len());
            for (index, mut events) in items.into_iter().enumerate() {
                let task = events.iter().take(2).position(|event| matches!(event, Event::TaskListMarker(_)));
                let done = task.map(|at| matches!(events.remove(at), Event::TaskListMarker(true)));
                let number = first.map(|first| first + index as u64);
                parts.push(Part { events, item: Some(Item { number, digits, done, is_last: index + 1 == count }) });
            }
            continue;
        }
        let mut block = vec![event];
        if matches!(block[0], Event::Start(_)) {
            block.extend(rest_of(&mut events));
        }
        parts.push(Part { events: block, item: None });
    }
    parts
}

/// The events up to the end of the one that just started. That end is left out.
fn rest_of<'e>(events: &mut impl Iterator<Item = Event<'e>>) -> Vec<Event<'e>> {
    let mut depth = 0;
    let mut rest = Vec::new();
    for event in events {
        match event {
            Event::Start(_) => depth += 1,
            Event::End(_) if depth == 0 => {
                // The end of a heading or a cell is what draws it.
                rest.push(event);
                break;
            }
            Event::End(_) => depth -= 1,
            _ => {}
        }
        rest.push(event);
    }
    rest
}

impl Part<'_> {
    /// The text as it reads, on one line (`flatText` in the web app's `DocumentText.ts`).
    pub fn text(&self) -> String {
        let mut text = String::new();
        for event in &self.events {
            match event {
                Event::Text(more) | Event::Code(more) | Event::Html(more) | Event::InlineHtml(more) => {
                    text.push_str(more);
                }
                Event::Start(Tag::Paragraph | Tag::Heading { .. } | Tag::Item | Tag::TableCell | Tag::CodeBlock(_))
                | Event::SoftBreak
                | Event::HardBreak
                | Event::TaskListMarker(_) => text.push(' '),
                _ => {}
            }
        }
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// The part as an element, with the space it wants above and below it.
    pub fn view(self, p: &Palette, marks: &[Mark]) -> (El, f32, f32) {
        let look = Look { p, size: SIZE, live: false, copied: None, document: Some(marks) };
        let blocks = blocks_of(&mut self.events.into_iter(), look).0;
        let Some(item) = self.item else {
            let above = blocks.first().map_or(0.0, |block| block.above);
            let below = blocks.last().map_or(0.0, |block| block.below);
            return (stack(blocks), above, below);
        };
        let mark = match item.done {
            Some(done) => task_box(p, done),
            None => list_mark(item.number, indent_of(item.digits, SIZE), look),
        };
        (list_row(mark, stack(blocks)), 0.0, if item.is_last { SIZE * 0.75 } else { SIZE * 0.25 })
    }
}

/// The box of a task (`.doc-task`).
fn task_box(p: &Palette, done: bool) -> El {
    let square = el().size(15.0, 15.0).center().radius(4.0);
    let square = if done {
        square.fill(p.ink.c()).child(icon(&icons::CHECK, 11.0, p.on_ink.c()))
    } else {
        square.fill(p.raised.c()).border(1.5, p.ink3.c())
    };
    el().w(SIZE * 1.3 + 3.0).h(SIZE * tokens::TYPE_PROSE_LEADING).items_center().child(square)
}

fn view(markdown: &str, look: Look<'_>) -> El {
    let (blocks, ends_with_list) = blocks_of(&mut Parser::new_ext(markdown, OPTIONS), look);
    // A list keeps its last paragraph's margin at the end of the prose.
    let rest = ends_with_list.then(|| el().h(look.size * 0.75));
    stack(blocks).children(rest)
}

fn stack(blocks: Vec<Block>) -> El {
    let mut before: Option<f32> = None;
    col().w_full().children(blocks.into_iter().map(|block| {
        let space = before.map_or(0.0, |below| below.max(block.above));
        before = Some(block.below);
        block.view.mt(space)
    }))
}

/// Reads blocks to the end of the one that holds them, and says if the last one is a list.
fn blocks_of<'e>(events: &mut impl Iterator<Item = Event<'e>>, look: Look<'_>) -> (Vec<Block>, bool) {
    let Look { p, size, .. } = look;
    let gap = size * 0.75;
    let body = sans(size, size * tokens::TYPE_PROSE_LEADING, 400.0);
    let heading = |level: HeadingLevel| match (look.document, level) {
        (Some(_), HeadingLevel::H1) => (sans(tokens::TYPE_TITLE, 31.2, 600.0), 18.0, 10.0),
        (Some(_), HeadingLevel::H2) => (sans(tokens::TYPE_CARD_TITLE, 28.0, 600.0), 32.0, 8.0),
        (Some(_), HeadingLevel::H3) => (sans(tokens::TYPE_HEADING, 25.2, 600.0), 21.6, 7.0),
        _ => (sans(tokens::TYPE_PROSE, 21.0, 600.0), 18.0, 6.0),
    };
    let mut blocks: Vec<Block> = Vec::new();
    let mut inline = Inline::default();
    let mut ends_with_list = false;
    while let Some(event) = events.next() {
        let Some(event) = inline.take(event, p) else { continue };
        if let Event::TaskListMarker(done) = event {
            inline.push(if done { "☑ " } else { "☐ " }, p, false);
            continue;
        }
        let (font, ink, above, below) = match event {
            Event::End(TagEnd::Heading(level)) => {
                let (font, above, below) = heading(level);
                (font, p.ink, above, below)
            }
            _ => (body, p.prose, 0.0, gap),
        };
        if let Some(view) = inline.flush(look, font, ink) {
            blocks.push(Block { view, above, below });
            ends_with_list = false;
        }
        ends_with_list = matches!(event, Event::Start(Tag::List(_))) || (ends_with_list && !starts_block(&event));
        let (view, below) = match event {
            Event::Start(Tag::CodeBlock(kind)) => {
                let language = match &kind {
                    CodeBlockKind::Fenced(info) => info.split([' ', ',', '{']).next().unwrap_or_default(),
                    CodeBlockKind::Indented => "",
                };
                (code_block(&text_to_end(events), language, look), CODE_GAP)
            }
            Event::Start(Tag::List(first)) => (list(events, first, look), gap),
            Event::Start(Tag::BlockQuote(_)) => {
                let quoted = stack(blocks_of(events, look).0);
                (quoted.pl(14.0).border_sides([0.0, 0.0, 0.0, 2.0], p.line.c()), gap)
            }
            Event::Start(Tag::Table(aligns)) => (table(events, &aligns, look), gap),
            Event::Start(Tag::HtmlBlock) => (label(text_to_end(events).trim_end(), body, p.prose.c()).wrap(), gap),
            Event::Rule => (el().w_full().h(1.0).fill(p.line.c()), gap),
            Event::End(TagEnd::Item | TagEnd::BlockQuote(_)) => break,
            _ => continue,
        };
        blocks.push(Block { view, above: 0.0, below });
    }
    if let Some(view) = inline.flush(look, body, p.prose) {
        blocks.push(Block { view, above: 0.0, below: gap });
        ends_with_list = false;
    }
    (blocks, ends_with_list)
}

fn starts_block(event: &Event<'_>) -> bool {
    matches!(event, Event::Start(_) | Event::Rule)
}

/// The text of a block that has only text.
fn text_to_end<'e>(events: &mut impl Iterator<Item = Event<'e>>) -> String {
    events
        .map_while(|event| match event {
            Event::Text(text) | Event::Html(text) | Event::InlineHtml(text) => Some(text.into_string()),
            _ => None,
        })
        .collect()
}

/// A list: 1.3em of indent with a disc or the number in it, items 0.75em apart.
fn list<'e>(events: &mut impl Iterator<Item = Event<'e>>, first: Option<u64>, look: Look<'_>) -> El {
    let size = look.size;
    let mut items: Vec<El> = Vec::new();
    while let Some(Event::Start(Tag::Item)) = events.next() {
        items.push(stack(blocks_of(events, look).0));
    }
    let digits = first.map_or(0, |first| (first + items.len() as u64).to_string().len());
    let indent = indent_of(digits, size);
    let rows = items.into_iter().enumerate().map(|(index, item)| {
        let number = first.map(|first| first + index as u64);
        list_row(list_mark(number, indent, look), item)
    });
    col().w_full().gap(size * 0.75).children(rows)
}

/// Two digits do not fit in 1.3em.
fn indent_of(digits: usize, size: f32) -> f32 {
    (size * 1.3).max(digits as f32 * size * 0.62 + 11.0)
}

/// The number of an item, or a disc.
fn list_mark(number: Option<u64>, indent: f32, look: Look<'_>) -> El {
    let Look { p, size, .. } = look;
    let line = size * tokens::TYPE_PROSE_LEADING;
    let place = el().w(indent).h(line).items_center();
    match number {
        Some(number) => place.child(label(format!("{number}."), sans(size, line, 400.0), p.prose.c())),
        None => place.pl(7.0).child(el().size(5.0, 5.0).radius(tokens::RADIUS_PILL).fill(p.prose.c())),
    }
}

fn list_row(mark: El, item: El) -> El {
    row().w_full().child(mark).child(item.grow(1.0).flex_basis(0.0).min_w(0.0))
}

/// A table: 13.5px, a hairline under each row. A column is as wide as its longest text asks for.
fn table<'e>(events: &mut impl Iterator<Item = Event<'e>>, aligns: &[Alignment], look: Look<'_>) -> El {
    let p = look.p;
    let mut rows: Vec<Vec<(El, usize)>> = Vec::new();
    let mut inline = Inline::default();
    for event in events {
        let Some(event) = inline.take(event, p) else { continue };
        match event {
            Event::Start(Tag::TableHead | Tag::TableRow) => rows.push(Vec::new()),
            Event::Start(Tag::TableCell) => inline = Inline::default(),
            Event::End(TagEnd::TableCell) => {
                let head = rows.len() == 1;
                let length = inline.text.chars().count();
                let font = sans(tokens::TYPE_UI, 23.1, if head { 600.0 } else { 400.0 });
                let cell = inline.flush(look, font, if head { p.ink } else { p.prose }).unwrap_or_else(el);
                if let Some(row) = rows.last_mut() {
                    row.push((cell, length));
                }
            }
            Event::End(TagEnd::Table) => break,
            _ => {}
        }
    }
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<f32> = (0..columns)
        .map(|at| {
            let longest = rows.iter().filter_map(|row| row.get(at)).map(|(_, length)| *length).max().unwrap_or(0);
            (longest as f32 * 7.4).clamp(24.0, 320.0) + 20.0
        })
        .collect();
    let lines = rows.into_iter().map(|cells| {
        let cells = cells.into_iter().enumerate().map(|(at, (cell, _))| {
            let align = match aligns.get(at) {
                Some(Alignment::Right) => Align::End,
                Some(Alignment::Center) => Align::Center,
                _ => Align::Start,
            };
            let width = widths[at];
            col().grow(width).flex_basis(0.0).min_w(0.0).py(6.0).px(10.0).child(cell.w_full().align(align))
        });
        row().w_full().border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).border_layout().children(cells)
    });
    col().w_full().max_w(widths.iter().sum()).children(lines)
}

/// `.code-comment` and the others, for the light and the dark sheet.
pub fn color_of(kind: Kind, p: &Palette) -> rune::Color {
    match kind {
        Kind::Comment => p.ink3.c(),
        Kind::Keyword => p.code_keyword.c(),
        Kind::String => p.code_string.c(),
        Kind::Number => p.code_number.c(),
    }
}

/// `.prose pre`: a sunken box in Geist Mono 12.5px / 1.7, with a copy button on hover.
fn code_block(source: &str, language: &str, look: Look<'_>) -> El {
    let p = look.p;
    let source = source.trim_end_matches('\n');
    let spans = pieces(source, language)
        .into_iter()
        .map(|(range, kind)| Span::new(range.start, range.end).color(color_of(kind, p)))
        .collect();
    let text = rich(source.to_owned(), spans).font(mono(tokens::TYPE_CODE, 21.25, 400.0)).color(p.prose.c());
    let text = if look.live { text } else { text.selectable(true) };
    let pane = row().w_full().scroll_x().child(text.py(12.0).px(14.0));
    let block =
        col().w_full().hover_group().radius(tokens::RADIUS_CARD).fill(p.sunken.c()).border(1.0, p.line.c()).child(pane);
    let Some(copied) = look.copied else { return block };
    let done = copied == Some(source);
    let glyph = icon(if done { &icons::CHECK } else { &icons::COPY }, 14.0, p.ink3.c());
    let rest = if done { 1.0 } else { 0.0 };
    let source = source.to_owned();
    let button = el()
        .size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .fill(p.sunken.c())
        .group_opacity(rest, 1.0)
        .child(glyph.group_opacity(rest, 1.0))
        .on_press(move |s: &mut State, tx: &mut Tx| copy(s, tx, source.clone(), source.clone()))
        .help(if done { "Copied" } else { "Copy" })
        .pin(None, Some(6.0), Some(6.0), None);
    block.child(button)
}
