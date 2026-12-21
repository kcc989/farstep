//! Markdown as the web app's `.prose` sets it: paragraphs, lists, code, bold, italics, links.

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use rune::{El, Span, TextHighlight, col, el, rich, row};

use super::parts::label;
use crate::generated::tokens::Palette;
use crate::theme::{mono, sans};

/// 15.5px / 1.65 for prose; paragraphs and lists are 0.75em of the font size apart.
const SIZE: f32 = 15.5;
/// `.prose pre` is 12.5px, so its bottom margin is 0.75 × 12.5.
const CODE_GAP: f32 = 12.5 * 0.75;

struct Inline {
    /// The font size; the line is 1.65 of it.
    size: f32,
    text: String,
    spans: Vec<Span>,
    /// Inline code boxes: `.prose code`'s sunken fill and hairline ring.
    boxes: Vec<TextHighlight>,
    bold: usize,
    italic: usize,
    link: usize,
    /// The text is being written: new words fade in.
    live: bool,
}

/// How long a new word takes to fade in, in seconds.
const WORD_FADE: f32 = 0.22;

impl Inline {
    /// Inline code: 5px of padding each side (two no-break spaces at 10px), then the code in a box.
    fn push_code(&mut self, content: &str, p: &Palette) {
        let start = self.text.len();
        self.pad();
        self.push(content, p, true);
        self.pad();
        let end = self.text.len();
        self.boxes
            .push(TextHighlight::new(start..end, p.sunken.c()).ring(p.line.c(), 1.0).radius(5.0).pad(0.0).vpad(2.0));
    }

    fn pad(&mut self) {
        let start = self.text.len();
        self.text.push_str("\u{a0}\u{a0}");
        self.spans.push(Span::new(start, self.text.len()).size(10.0));
    }

    fn push(&mut self, content: &str, p: &Palette, code: bool) {
        let start = self.text.len();
        self.text.push_str(content);
        let end = self.text.len();
        let mut span = Span::new(start, end);
        let mut styled = false;
        if self.bold > 0 {
            span = span.weight(600.0).color(p.ink.c());
            styled = true;
        }
        if self.italic > 0 {
            span = span.italic();
            styled = true;
        }
        if self.link > 0 {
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

    fn take(&mut self, p: &Palette) -> Option<El> {
        if self.text.is_empty() {
            return None;
        }
        let text = std::mem::take(&mut self.text);
        let spans = std::mem::take(&mut self.spans);
        let boxes = std::mem::take(&mut self.boxes);
        let block = rich(text, spans)
            .font(sans(self.size, self.size * 1.65, 400.0))
            .color(p.prose.c())
            .wrap()
            .text_highlights(boxes);
        Some(if self.live { block.reveal(WORD_FADE).wrap_greedy() } else { block })
    }
}

/// The blocks of `markdown`, stacked with the prose spacing.
pub fn prose(markdown: &str, p: &Palette) -> El {
    prose_sized(markdown, p, SIZE)
}

/// `prose` for an answer that is still being written (`liveProse`).
pub fn live_prose(markdown: &str, p: &Palette) -> El {
    blocks_of(&crate::reveal::steady_markdown(markdown), p, SIZE, true)
}

/// `prose` at another font size (`.mem-prose` is 15px).
pub fn prose_sized(markdown: &str, p: &Palette, size: f32) -> El {
    blocks_of(markdown, p, size, false)
}

fn blocks_of(markdown: &str, p: &Palette, size: f32, live: bool) -> El {
    let gap = size * 0.75;
    // Each block with its bottom margin: 0.75em of its own font size.
    let mut blocks: Vec<(El, f32)> = Vec::new();
    let mut inline =
        Inline { size, text: String::new(), spans: Vec::new(), boxes: Vec::new(), bold: 0, italic: 0, link: 0, live };
    let mut list: Option<Vec<El>> = None;
    let mut code: Option<String> = None;
    let mut ends_with_list = false;

    for event in Parser::new_ext(markdown, Options::ENABLE_STRIKETHROUGH) {
        match event {
            Event::Start(Tag::Strong) => inline.bold += 1,
            Event::End(TagEnd::Strong) => inline.bold -= 1,
            Event::Start(Tag::Emphasis) => inline.italic += 1,
            Event::End(TagEnd::Emphasis) => inline.italic -= 1,
            Event::Start(Tag::Link { .. }) => inline.link += 1,
            Event::End(TagEnd::Link) => inline.link -= 1,
            Event::Start(Tag::CodeBlock(_)) => {
                ends_with_list = false;
                code = Some(String::new());
            }
            Event::End(TagEnd::CodeBlock) => {
                if let Some(source) = code.take() {
                    blocks.push((code_block(source.trim_end_matches('\n'), p), CODE_GAP));
                }
            }
            Event::Text(content) => match code.as_mut() {
                Some(source) => source.push_str(&content),
                None => inline.push(&content, p, false),
            },
            Event::Code(content) => inline.push_code(&content, p),
            Event::SoftBreak => inline.push(" ", p, false),
            Event::HardBreak => inline.push("\n", p, false),
            Event::End(TagEnd::Paragraph) | Event::End(TagEnd::Heading(_)) => {
                if let Some(block) = inline.take(p) {
                    match list.as_mut() {
                        Some(items) => items.push(block),
                        None => blocks.push((block, gap)),
                    }
                }
            }
            Event::Start(Tag::List(_)) => list = Some(Vec::new()),
            Event::Start(Tag::Paragraph) if list.is_none() => ends_with_list = false,
            Event::End(TagEnd::Item) => {
                if let Some(block) = inline.take(p)
                    && let Some(items) = list.as_mut()
                {
                    items.push(block);
                }
            }
            Event::End(TagEnd::List(_)) => {
                if let Some(items) = list.take() {
                    blocks.push((bullets(items, p, size), gap));
                    ends_with_list = true;
                }
            }
            _ => {}
        }
    }
    if let Some(block) = inline.take(p) {
        blocks.push((block, gap));
    }
    // A loose list keeps its last paragraph's bottom margin at the end of the prose: the
    // empty block adds one more gap.
    if ends_with_list {
        blocks.push((el(), 0.0));
    }
    let mut above = 0.0;
    col().w_full().children(blocks.into_iter().map(|(block, below)| {
        let block = block.mt(above);
        above = below;
        block
    }))
}

/// A bulleted list: 1.3em indent, a disc in the gutter, items 0.75em apart (loose list).
fn bullets(items: Vec<El>, p: &Palette, size: f32) -> El {
    col().w_full().gap(size * 0.75).children(items.into_iter().map(|item| {
        row()
            .w_full()
            .child(
                el().w(size * 1.3)
                    .h(size * 1.65)
                    .items_center()
                    .pl(7.0)
                    .child(el().size(5.0, 5.0).radius(999.0).fill(p.prose.c())),
            )
            .child(item.grow(1.0).shrink())
    }))
}

/// `.prose pre`: a sunken box in Geist Mono 12.5px / 1.7.
fn code_block(source: &str, p: &Palette) -> El {
    col()
        .w_full()
        .pt(12.0)
        .pb(12.0)
        .px(14.0)
        .radius(12.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .children(source.lines().map(|line| label(line, mono(12.5, 21.25, 400.0), p.prose.c())))
}
