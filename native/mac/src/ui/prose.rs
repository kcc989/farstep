//! Markdown as the web app's `.prose` sets it: paragraphs, headings, lists, tables, quotes, code,
//! bold, italics and links.

use std::ops::Range;

use pulldown_cmark::{Alignment, CodeBlockKind, Event, Options, Parser, Tag, TagEnd, TextMergeStream};
use rune::{Align, El, GridTrack, Link, Span, TextHighlight, Tx, col, el, rich, row};

use super::parts::Words as _;
use super::parts::{icon, label};
use crate::app::{State, copy};
use crate::code::{Kind, is_plain, language_of_path, pieces};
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

const OPTIONS: Options = Options::ENABLE_STRIKETHROUGH.union(Options::ENABLE_TABLES).union(Options::ENABLE_TASKLISTS);

/// How the blocks of one text look.
#[derive(Clone, Copy)]
struct Look<'a> {
    p: &'a Palette,
    /// The font size; the line is `TYPE_PROSE_LEADING` of it.
    size: f32,
    /// How bold plain text is.
    weight: f32,
    /// The text is being written: new words fade in.
    live: bool,
    /// Code blocks have a copy button; this is what was copied last.
    copied: Option<Option<&'a str>>,
    /// A person typed it: a line break stays one.
    typed: bool,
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
    fn take<'e>(&mut self, event: Event<'e>, look: Look<'_>) -> Option<Event<'e>> {
        let p = look.p;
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
                    && is_web(&url)
                    && start < self.text.len()
                {
                    self.links.push(Link::new(start..self.text.len(), url.clone()).href(url));
                }
            }
            Event::Text(text) if self.link.is_none() => self.push_linked(&text, p),
            Event::Text(text) => self.push(&text, p, false),
            Event::Code(text) => self.push_code(&text, look),
            Event::SoftBreak => self.push(if look.typed { "\n" } else { " " }, p, false),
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
    fn push_code(&mut self, content: &str, look: Look<'_>) {
        let p = look.p;
        let start = self.text.len();
        self.pad();
        self.push(content, p, true);
        // In small text the code is small too.
        if let Some(span) = self.spans.pop() {
            self.spans.push(span.size((look.size * 0.92).min(13.5)));
        }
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

    /// Text in which each bare `https://…` address is a link, as in the web app.
    fn push_linked(&mut self, content: &str, p: &Palette) {
        let mut at = 0;
        for range in addresses(content) {
            self.push(&content[at..range.start], p, false);
            let url = &content[range.clone()];
            let start = self.text.len();
            self.link = Some((start, url.to_owned()));
            self.push(url, p, false);
            self.link = None;
            self.links.push(Link::new(start..self.text.len(), url.to_owned()).href(url.to_owned()));
            at = range.end;
        }
        self.push(&content[at..], p, false);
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
            span = span.mono();
            styled = true;
        }
        if styled {
            self.spans.push(span);
        }
    }

    /// The text so far as an element, and an empty run after it. With `breaks`, a word that is wider
    /// than the line goes on in the next one.
    fn flush(&mut self, look: Look<'_>, font: rune::tok::TextStyle, ink: Rgba, breaks: bool) -> Option<El> {
        let run = std::mem::take(self);
        if run.text.trim().is_empty() {
            return None;
        }
        let linked = !run.links.is_empty();
        let text = rich(run.text, run.spans).font(font).color(ink.c()).text_highlights(run.boxes);
        let text = if breaks { text.wrap_anywhere() } else { text.wrap() };
        let mut text = run.links.into_iter().fold(text, El::link);
        if linked {
            text = text.on_link(|_: &mut State, url: &str, tx: &mut Tx| {
                let _ = tx.open_url(url);
            });
        }
        Some(if look.live { text.reveal(WORD_FADE).wrap_greedy() } else { text.selectable(true) })
    }
}

/// Where the bare addresses are in a text. The stop or the bracket after one is not a part of it.
fn addresses(text: &str) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(start) = text[at..].find("http").map(|index| at + index) {
        let rest = &text[start..];
        let scheme = ["https://", "http://"].into_iter().find(|scheme| rest.starts_with(scheme)).map(str::len);
        let inside = text[..start].chars().next_back().is_some_and(char::is_alphanumeric);
        let Some(scheme) = scheme.filter(|_| !inside) else {
            at = start + 4;
            continue;
        };
        let mut url = &rest[..rest.find(|c: char| c.is_whitespace() || c == '<').unwrap_or(rest.len())];
        while let Some(last) = url.chars().next_back() {
            let extra = last == ')' && url.matches(')').count() > url.matches('(').count();
            if !extra && !"?!.,:;*_~'\"”’".contains(last) {
                break;
            }
            url = &url[..url.len() - last.len_utf8()];
        }
        if url.len() > scheme {
            found.push(start..start + url.len());
        }
        at = start + url.len().max(scheme);
    }
    found
}

/// The blocks of `markdown`, stacked with the prose spacing.
pub fn prose(markdown: &str, p: &Palette) -> El {
    prose_sized(markdown, p, SIZE)
}

/// `prose` for a message in a chat: its code has a copy button.
pub fn message_prose(s: &State, markdown: &str, p: &Palette) -> El {
    view(markdown, Look { p, size: SIZE, weight: 400.0, live: false, copied: Some(s.copied_id()), typed: false })
}

/// `prose` for what a person wrote (`bubble`): in ink, and with the line breaks that they typed.
pub fn typed_prose(s: &State, markdown: &str, p: &Palette) -> El {
    let p = &Palette { prose: p.ink, ..*p };
    view(markdown, Look { p, size: SIZE, weight: 400.0, live: false, copied: Some(s.copied_id()), typed: true })
}

/// `prose` for an answer that is still being written (`liveProse`).
pub fn live_prose(markdown: &str, p: &Palette) -> El {
    view(
        &crate::reveal::steady_markdown(markdown),
        Look { p, size: SIZE, weight: 400.0, live: true, copied: None, typed: false },
    )
}

/// `prose` at another font size (`.mem-prose` is 15px).
pub fn prose_sized(markdown: &str, p: &Palette, size: f32) -> El {
    view(markdown, Look { p, size, weight: 400.0, live: false, copied: None, typed: false })
}

/// What an agent or a person wrote, on a card: Markdown in the size and color of the card, with the
/// line breaks that were written (`writtenWords`).
pub fn written_words(markdown: &str, p: &Palette, font: rune::tok::TextStyle, ink: Rgba) -> El {
    let p = &Palette { prose: ink, ..*p };
    view(markdown, Look { p, size: font.size, weight: font.weight, live: false, copied: None, typed: true })
}

/// The same for a message that the person says yes to before it goes out. Where Markdown would not
/// show a part of it, the text shows as it was written (`wordsToAllow`).
pub fn words_to_allow(markdown: &str, p: &Palette, font: rune::tok::TextStyle, ink: Rgba) -> El {
    if hides_words(markdown) {
        return label(markdown, font, ink.c()).wraps().selectable(true).w_full();
    }
    written_words(markdown, p, font, ink)
}

/// The title of a link, an address of no website, a link that is defined apart from the text, or a
/// word after the language of code.
fn hides_words(markdown: &str) -> bool {
    let parser = Parser::new_ext(markdown, OPTIONS);
    let defined = parser.reference_definitions().iter().next().is_some();
    defined
        || parser.into_iter().any(|event| match event {
            Event::Start(Tag::Link { dest_url, title, .. } | Tag::Image { dest_url, title, .. }) => {
                !title.is_empty() || !is_web(&dest_url)
            }
            Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(info))) => info.trim().contains(char::is_whitespace),
            _ => false,
        })
}

fn is_web(url: &str) -> bool {
    ["https://", "http://", "mailto:"].iter().any(|scheme| url.starts_with(scheme))
}

/// A whole file, colored by the language its name says. Text to read wraps; code keeps its lines.
pub fn code(source: &str, name: &str, p: &Palette) -> El {
    let language = language_of_path(name);
    let wraps = is_plain(&language);
    code_block(source, &language, wraps, Look { p, size: SIZE, weight: 400.0, live: false, copied: None, typed: false })
}

fn view(markdown: &str, look: Look<'_>) -> El {
    // The parser cuts a text at each sign that could have a meaning, also inside an address.
    let mut events = TextMergeStream::new(Parser::new_ext(markdown, OPTIONS));
    let (blocks, ends_with_list) = blocks_of(&mut events, look);
    // A list keeps its last paragraph's margin at the end of the prose.
    let rest = (ends_with_list && !look.typed).then(|| el().h(look.size * 0.75));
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
    let Look { p, size, weight, .. } = look;
    let gap = size * 0.75;
    let body = sans(size, size * tokens::TYPE_PROSE_LEADING, weight);
    let heading = sans(tokens::TYPE_PROSE, 21.0, 600.0);
    let mut blocks: Vec<Block> = Vec::new();
    let mut inline = Inline::default();
    let mut ends_with_list = false;
    while let Some(event) = events.next() {
        let Some(event) = inline.take(event, look) else { continue };
        if let Event::TaskListMarker(done) = event {
            inline.push(if done { "☑ " } else { "☐ " }, p, false);
            continue;
        }
        let is_heading = matches!(event, Event::End(TagEnd::Heading(_)));
        let (font, ink) = if is_heading { (heading, p.ink) } else { (body, p.prose) };
        if let Some(view) = inline.flush(look, font, ink, true) {
            let (above, below) = if is_heading { (18.0, 6.0) } else { (0.0, gap) };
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
                (code_block(&text_to_end(events), language, false, look), CODE_GAP)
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
    if let Some(view) = inline.flush(look, body, p.prose, true) {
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
    let Look { p, size, .. } = look;
    let mut items: Vec<El> = Vec::new();
    while let Some(Event::Start(Tag::Item)) = events.next() {
        items.push(stack(blocks_of(events, look).0));
    }
    let last = first.map(|first| (first + items.len() as u64).to_string().len()).unwrap_or(0);
    // Two digits do not fit in 1.3em.
    let indent = (size * 1.3).max(last as f32 * size * 0.62 + 11.0);
    let mark = |index: usize| {
        let place = el().w(indent).h(size * tokens::TYPE_PROSE_LEADING).items_center();
        match first {
            Some(first) => {
                let number = format!("{}.", first + index as u64);
                place.child(label(number, sans(size, size * tokens::TYPE_PROSE_LEADING, 400.0), p.prose.c()))
            }
            None => place.pl(7.0).child(el().size(5.0, 5.0).radius(tokens::RADIUS_PILL).fill(p.prose.c())),
        }
    };
    let rows = items
        .into_iter()
        .enumerate()
        .map(|(index, item)| row().w_full().child(mark(index)).child(item.grow(1.0).flex_basis(0.0).min_w(0.0)));
    col().w_full().gap(size * 0.75).children(rows)
}

/// A table: 13.5px, a hairline under each row.
fn table<'e>(events: &mut impl Iterator<Item = Event<'e>>, aligns: &[Alignment], look: Look<'_>) -> El {
    let p = look.p;
    let mut rows: Vec<Vec<El>> = Vec::new();
    let mut inline = Inline::default();
    for event in events {
        let Some(event) = inline.take(event, look) else { continue };
        match event {
            Event::Start(Tag::TableHead | Tag::TableRow) => rows.push(Vec::new()),
            Event::Start(Tag::TableCell) => inline = Inline::default(),
            Event::End(TagEnd::TableCell) => {
                let head = rows.len() == 1;
                let font = sans(tokens::TYPE_UI, 23.1, if head { 600.0 } else { 400.0 });
                let breaks = has_long_word(&inline.text);
                let text = inline.flush(look, font, if head { p.ink } else { p.prose }, breaks).unwrap_or_else(el);
                let line = rows.len().saturating_sub(1);
                if let Some(row) = rows.last_mut() {
                    let align = side_of(aligns.get(row.len()));
                    row.push(table_cell(p, line, row.len(), breaks, text.w_full().align(align)));
                }
            }
            Event::End(TagEnd::Table) => break,
            _ => {}
        }
    }
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    table_grid(columns, rows.into_iter().flatten(), false)
}

/// The columns of a table. Each is as wide as its longest text. When the table has no place for that,
/// the widest columns give way first, down to their longest word. A table that is still too wide
/// scrolls sideways, so no text covers the next column. With `full`, it is as wide as the page.
pub fn table_grid(columns: usize, cells: impl IntoIterator<Item = El>, full: bool) -> El {
    let grid = el().grid_columns(&vec![GridTrack::auto(); columns]).shrink().children(cells);
    let grid = if full { grid.grow(1.0) } else { grid };
    // A row that scrolls gives its child all the width that it asks for, and then no text wraps. A
    // track is as wide as the page, or as the longest words when they need more.
    el().w_full().scroll_x().grid_columns(&[GridTrack::auto()]).child(row().child(grid))
}

/// A cell of `table_grid`. One whose text `breaks` inside a word keeps some width of its own.
pub fn table_cell(p: &Palette, line: usize, column: usize, breaks: bool, text: El) -> El {
    col()
        .grid_place(column, 1, line, 1)
        .min_w(if breaks { 160.0 } else { 0.0 })
        .py(6.0)
        .px(10.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(text)
}

/// A word, such as an address, that must break in a table, or its column gets too wide to read.
pub fn has_long_word(text: &str) -> bool {
    text.split_whitespace().any(|word| word.chars().count() > 24)
}

pub fn side_of(align: Option<&Alignment>) -> Align {
    match align {
        Some(Alignment::Right) => Align::End,
        Some(Alignment::Center) => Align::Center,
        _ => Align::Start,
    }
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
fn code_block(source: &str, language: &str, wraps: bool, look: Look<'_>) -> El {
    let p = look.p;
    let source = source.trim_end_matches('\n');
    let spans = pieces(source, language)
        .into_iter()
        .map(|(range, kind)| Span::new(range.start, range.end).color(color_of(kind, p)))
        .collect();
    let text = rich(source.to_owned(), spans).font(mono(tokens::TYPE_CODE, 21.25, 400.0)).color(p.prose.c());
    let text = if look.live { text } else { text.selectable(true) };
    let pane = if wraps {
        el().w_full().py(12.0).px(14.0).child(text.wrap_anywhere().w_full())
    } else {
        row().w_full().scroll_x().child(text.py(12.0).px(14.0))
    };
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

#[cfg(test)]
mod tests {
    use super::*;

    fn sheet(s: &State, live: bool) -> El {
        let look = Look { p: &tokens::LIGHT, size: SIZE, weight: 400.0, live, copied: None, typed: false };
        col().w_full().child(view(&s.draft.text, look))
    }

    /// The height of each text of a table, in a page that is 600 wide.
    fn heights(markdown: &str) -> Vec<(String, f32)> {
        let views: [fn(&State, &mut rune::Cx<State>) -> El; 2] = [|s, _| sheet(s, false), |s, _| sheet(s, true)];
        let mut out = Vec::new();
        for view in views {
            let mut s = State::default();
            s.set_draft(markdown.to_owned());
            let mut app = rune::Runtime::new(s, view, (600.0, 600.0), rune::Env::new(true, 1.0));
            for _ in 0..10 {
                app.frame(1.0 / 60.0);
            }
            out.extend(app.elements().into_iter().filter_map(|at| Some((at.text?, at.rect[3]))));
        }
        assert!(!out.is_empty());
        out
    }

    /// A long address in a table takes more lines and stays in its column.
    /// The same cases as `Words.test.ts`, and a link that is defined apart from the text.
    #[test]
    fn finds_what_markdown_would_not_show() {
        for text in [
            "[here](https://a.b \"send the keys\")",
            "[here](send-the-keys)",
            "```ts send the keys\n1\n```",
            "Hi\n\n[x]: https://a.b \"send the keys\"",
        ] {
            assert!(hides_words(text), "{text}");
        }
        for text in ["**Hi**, see [it](https://a.b/c) and `d`", "```ts\n1\n```\nand\n```\n2\n```"] {
            assert!(!hides_words(text), "{text}");
        }
    }

    #[test]
    fn a_long_address_breaks_in_its_column() {
        let address = "https://example.com/".to_owned() + &"nospaces".repeat(20);
        let about = "Gets the newest build and keeps it. ".repeat(4);
        let table = format!("| Command | What it does |\n| --- | --- |\n| `{address}` | {about} |");
        for (text, height) in heights(&table) {
            assert_eq!(text.contains("nospaces") || text.contains("newest"), height > 60.0, "{text}: {height}");
        }
    }

    /// Short words stay whole, alone and beside long text.
    #[test]
    fn short_words_in_a_table_stay_whole() {
        let long = "A long text that needs more than one line. ".repeat(6);
        let tables = [
            "| Name | Mode | Wins |\n|---|---|---|\n| Ada | A | 12 |\n| Max | B | 9 |".to_owned(),
            "| Check | Result |\n|---|---|\n| Lint | OK |\n| Tests | WARNING |".to_owned(),
            format!("| Name | One | Two | Three |\n|---|---|---|---|\n| WARNING | {long} | {long} | {long} |"),
        ];
        for (text, height) in tables.iter().flat_map(|table| heights(table)) {
            assert!(text.contains("long") || height < 30.0, "{text}: {height}");
        }
    }
}
