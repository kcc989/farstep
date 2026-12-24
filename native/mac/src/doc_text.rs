//! A document's Markdown as the text field edits it, and back (`DocumentText.ts` in the web app).
//! The way back keeps the source of every block that nobody touched, letter for letter, so that a
//! person's edit of one line changes that line only.
//!
//! The whole document is one `TextEdit`, with one line for each paragraph, list item or line of
//! code. What the field has no line for stands in it as a pill on a line of its own, an island: a
//! table with a field in each cell, or Markdown that shows as it reads and keeps its source.

use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use rune::{Block, Mark, MarkRange, TextEdit};

const OPTIONS: Options = Options::ENABLE_STRIKETHROUGH.union(Options::ENABLE_TABLES).union(Options::ENABLE_TASKLISTS);

/// `COMMENT_QUOTE_LIMIT`, in UTF-16 units as in JavaScript.
const QUOTE_LIMIT: usize = 400;
/// How deep a list can go: `rune::MAX_LIST_LEVEL`.
const DEEPEST: u8 = 3;

/// The pills: a task's box, an island by its place in `Doc::islands`, and Markdown inside a line.
pub const OPEN_TASK: &str = "task:open";
pub const DONE_TASK: &str = "task:done";
const ISLAND: &str = "island:";
const SOURCE: &str = "source:";
/// A pill needs a text. These are never seen: the field draws a box or nothing in their place.
const TASK_LABEL: &str = "\u{25a1}";
const ISLAND_LABEL: &str = "\u{25a0}";

/// One field of the document: the text itself, or a cell of a table (island, row, column).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum At {
    #[default]
    Body,
    Cell(usize, usize, usize),
}

#[derive(Clone)]
pub enum Island {
    Table(Table),
    /// Markdown that the editor can't change, but can move or take away.
    Raw(String),
}

#[derive(Clone)]
pub struct Table {
    pub aligns: Vec<Alignment>,
    pub rows: Vec<Vec<TextEdit>>,
    /// Its Markdown as this module writes it, when it was read.
    read: String,
}

/// A line of the field, on its own.
#[derive(Debug, Clone, PartialEq)]
struct Line {
    block: Block,
    /// It continues the line above it (`TextEdit::soft_breaks`), or it is a task.
    soft: bool,
    text: String,
    marks: Vec<MarkRange>,
}

/// One block at the top of the document as it was read.
struct Origin {
    source: Range<usize>,
    lines: Vec<u64>,
}

pub struct Doc {
    pub body: TextEdit,
    pub islands: Vec<Island>,
    markdown: String,
    origins: Vec<Origin>,
    /// The language of each line of code, by its line when the text was read.
    languages: HashMap<usize, String>,
}

/* ---------- From Markdown ---------- */

/// The marks and blocks that Markdown has.
fn ruled(edit: TextEdit, blocks: bool) -> TextEdit {
    let marks = [Mark::Bold, Mark::Italic, Mark::Strike, Mark::Code, Mark::Link(String::new())];
    let headings = (1..=6).map(Block::Heading);
    let kinds = [Block::Bullet(0), Block::Numbered(0), Block::Quote, Block::Code, Block::Rule];
    let edit = edit.rich().allow_marks(marks);
    if blocks { edit.allow_blocks(kinds.into_iter().chain(headings)) } else { edit.allow_blocks([]) }
}

/// Lines and marks on their way into a `TextEdit`.
#[derive(Default)]
struct Writer {
    text: String,
    marks: Vec<MarkRange>,
    blocks: Vec<Block>,
    soft: Vec<u32>,
    /// The language of each line of code that has one.
    languages: Vec<(usize, String)>,
    /// The marks that are open now, and where each one started.
    open: Vec<(usize, Mark)>,
    /// The image that is open: its pill's start and the start of its source.
    image: Option<(usize, usize)>,
    /// A line break in a cell of a table is `<br>`.
    in_cell: bool,
}

impl Writer {
    fn line(&mut self, block: Block, soft: bool) {
        if !self.blocks.is_empty() {
            self.text.push('\n');
        }
        if soft && !self.blocks.is_empty() {
            self.soft.push(self.blocks.len() as u32);
        }
        self.blocks.push(block);
    }

    fn pill(&mut self, id: String, label: &str) {
        let start = self.text.len();
        self.text.push_str(label);
        self.marks.push(MarkRange::new(start..self.text.len(), Mark::Pill(id)));
    }

    fn close(&mut self) {
        if let Some((start, mark)) = self.open.pop()
            && start < self.text.len()
        {
            self.marks.push(MarkRange::new(start..self.text.len(), mark));
        }
    }

    /// Takes an event that belongs in a line of text; the others come back.
    fn take<'e>(&mut self, event: Event<'e>, range: Range<usize>, markdown: &str) -> Option<Event<'e>> {
        if let Some((start, from)) = self.image {
            match event {
                Event::End(TagEnd::Image) => {
                    if self.text.len() == start {
                        self.text.push_str("Image");
                    }
                    let source = format!("{SOURCE}{}", &markdown[from..range.end]);
                    self.marks.push(MarkRange::new(start..self.text.len(), Mark::Pill(source)));
                    self.image = None;
                }
                Event::Text(text) | Event::Code(text) => self.text.push_str(&text.replace('\n', " ")),
                Event::SoftBreak | Event::HardBreak => self.text.push(' '),
                _ => {}
            }
            return None;
        }
        let at = self.text.len();
        match event {
            Event::Start(Tag::Strong) => self.open.push((at, Mark::Bold)),
            Event::Start(Tag::Emphasis) => self.open.push((at, Mark::Italic)),
            Event::Start(Tag::Strikethrough) => self.open.push((at, Mark::Strike)),
            Event::Start(Tag::Link { dest_url, .. }) => self.open.push((at, Mark::Link(dest_url.into_string()))),
            Event::End(TagEnd::Strong | TagEnd::Emphasis | TagEnd::Strikethrough | TagEnd::Link) => self.close(),
            Event::Start(Tag::Image { .. }) => self.image = Some((at, range.start)),
            Event::Text(text) => self.text.push_str(&text.replace('\n', " ")),
            Event::Code(text) => {
                self.text.push_str(&text.replace('\n', " "));
                self.marks.push(MarkRange::new(at..self.text.len(), Mark::Code));
            }
            Event::SoftBreak => self.text.push(' '),
            Event::InlineHtml(html) if self.in_cell && html.starts_with("<br") => self.text.push('\n'),
            Event::InlineHtml(html) => self.pill(format!("{SOURCE}{html}"), &html.replace('\n', " ")),
            Event::HardBreak => {
                // A mark does not go over the end of a line.
                let block = self.blocks.last().copied().unwrap_or_default();
                let open: Vec<Mark> = self.open.iter().map(|(_, mark)| mark.clone()).collect();
                while !self.open.is_empty() {
                    self.close();
                }
                self.line(block, true);
                self.open = open.into_iter().map(|mark| (self.text.len(), mark)).collect();
            }
            other => return Some(other),
        }
        None
    }

    fn edit(self, blocks: bool) -> TextEdit {
        let mut edit =
            ruled(TextEdit::from_parts(self.text, self.marks, self.blocks), blocks).with_soft_breaks(self.soft);
        (edit.anchor, edit.focus) = (0, 0);
        edit
    }
}

type Events<'e> = Vec<(Event<'e>, Range<usize>)>;

/// Where the lines of a block stand.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Top,
    Quote,
    /// In an item of this list. The line of its first text is there already.
    Item(Block),
}

/// Writes blocks into lines. `None`: the field has no lines for them.
fn write_blocks<'e>(
    out: &mut Writer,
    events: &mut std::iter::Peekable<impl Iterator<Item = (Event<'e>, Range<usize>)>>,
    place: Place,
    markdown: &str,
) -> Option<()> {
    // The line of an item is empty until its first text or block.
    let mut fresh = matches!(place, Place::Item(_));
    while let Some((event, range)) = events.next() {
        let Some(event) = out.take(event, range, markdown) else {
            fresh = false;
            continue;
        };
        match event {
            Event::Start(Tag::Paragraph) => match place {
                Place::Top => out.line(Block::Paragraph, false),
                Place::Quote => out.line(Block::Quote, false),
                Place::Item(_) if std::mem::take(&mut fresh) => {}
                Place::Item(block) => out.line(block, true),
            },
            Event::TaskListMarker(done) => {
                let Place::Item(Block::Bullet(_)) = place else { return None };
                out.pill(if done { DONE_TASK } else { OPEN_TASK }.into(), TASK_LABEL);
                if out.blocks.len() > 1 {
                    out.soft.push(out.blocks.len() as u32 - 1);
                }
                fresh = false;
            }
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_)) => {}
            Event::Start(Tag::Heading { level, .. }) if place == Place::Top => {
                out.line(Block::Heading(level_of(level)), false);
            }
            Event::Rule if place == Place::Top => out.line(Block::Rule, false),
            Event::Start(Tag::CodeBlock(kind)) if place != Place::Quote => {
                let language = match kind {
                    CodeBlockKind::Fenced(language) => language.into_string(),
                    CodeBlockKind::Indented => String::new(),
                };
                let mut code = String::new();
                for (event, _) in events.by_ref() {
                    match event {
                        Event::Text(text) => code.push_str(&text),
                        _ => break,
                    }
                }
                for line in code.strip_suffix('\n').unwrap_or(&code).split('\n') {
                    if !language.is_empty() {
                        out.languages.push((out.blocks.len(), language.clone()));
                    }
                    out.line(Block::Code, matches!(place, Place::Item(_)));
                    out.text.push_str(line);
                }
                fresh = false;
            }
            Event::Start(Tag::List(first)) if place != Place::Quote => {
                let level = match place {
                    Place::Item(block) => block.list_level()? + 1,
                    _ => 0,
                };
                // Below the top a list always counts from 1 in the field.
                if level > DEEPEST || (level > 0 && first.is_some_and(|first| first != 1)) {
                    return None;
                }
                let block = if first.is_some() { Block::Numbered(level) } else { Block::Bullet(level) };
                while let Some((Event::Start(Tag::Item), _)) = events.next() {
                    out.line(block, false);
                    write_blocks(out, events, Place::Item(block), markdown)?;
                }
                fresh = false;
            }
            Event::Start(Tag::BlockQuote(None)) if place == Place::Top => {
                write_blocks(out, events, Place::Quote, markdown)?;
            }
            Event::End(TagEnd::Item | TagEnd::BlockQuote(_)) => break,
            _ => return None,
        }
    }
    Some(())
}

fn level_of(level: HeadingLevel) -> u8 {
    level as u8
}

fn table_of(events: Events<'_>, markdown: &str) -> Option<Table> {
    let mut aligns = Vec::new();
    let mut rows: Vec<Vec<TextEdit>> = Vec::new();
    let mut cell = Writer { in_cell: true, ..Writer::default() };
    for (event, range) in events {
        let Some(event) = cell.take(event, range, markdown) else { continue };
        match event {
            Event::Start(Tag::Table(sides)) => aligns = sides,
            Event::Start(Tag::TableHead | Tag::TableRow) => rows.push(Vec::new()),
            Event::Start(Tag::TableCell) => cell = Writer { in_cell: true, ..Writer::default() },
            Event::End(TagEnd::TableCell) => {
                let done = std::mem::take(&mut cell);
                rows.last_mut()?.push(cell_of(TextEdit::from_parts(done.text, done.marks, Vec::new())));
            }
            Event::End(TagEnd::TableHead | TagEnd::TableRow | TagEnd::Table) => {}
            _ => return None,
        }
    }
    let mut table = Table { aligns, rows, read: String::new() };
    table.read = table.markdown();
    Some(table)
}

fn cell_of(edit: TextEdit) -> TextEdit {
    let mut edit = ruled(edit, false);
    (edit.anchor, edit.focus) = (0, 0);
    edit
}

/// The events of each block at the top, with the place of its source.
fn top_blocks(markdown: &str) -> Vec<(Range<usize>, Events<'_>)> {
    let mut blocks: Vec<(Range<usize>, Events<'_>)> = Vec::new();
    let mut depth = 0;
    for (event, range) in Parser::new_ext(markdown, OPTIONS).into_offset_iter() {
        if depth == 0 {
            // The spaces ahead of a block belong to it.
            let start = markdown[..range.start].rfind('\n').map_or(0, |at| at + 1);
            let end = range.start + markdown[range.clone()].trim_end().len();
            blocks.push((start..end, Vec::new()));
        }
        match &event {
            Event::Start(_) => depth += 1,
            Event::End(_) => depth -= 1,
            _ => {}
        }
        if let Some((_, events)) = blocks.last_mut() {
            events.push((event, range));
        }
    }
    blocks
}

/// The lines since the last number of a list, when a list that goes on from that number follows
/// them. They then count as a part of that item, as the person sees them.
fn joined(out: &mut Writer, first: u64) -> bool {
    let is_soft = |out: &Writer, at: usize| out.soft.binary_search(&(at as u32)).is_ok();
    let Some(last) = (0..out.blocks.len()).rev().find(|at| out.blocks[*at] == Block::Numbered(0) && !is_soft(out, *at))
    else {
        return false;
    };
    let count = (0..=last)
        .rev()
        .take_while(|at| out.blocks[*at].is_list() || is_soft(out, *at))
        .filter(|at| out.blocks[*at] == Block::Numbered(0) && !is_soft(out, *at))
        .count();
    let islands: HashSet<usize> = {
        let starts: Vec<usize> = std::iter::once(0).chain(out.text.match_indices('\n').map(|(at, _)| at + 1)).collect();
        let is_island = |mark: &MarkRange| matches!(&mark.mark, Mark::Pill(id) if id.starts_with(ISLAND));
        out.marks
            .iter()
            .filter(|mark| is_island(mark))
            .map(|m| starts.partition_point(|at| *at <= m.start) - 1)
            .collect()
    };
    let between = last + 1..out.blocks.len();
    let fits = |at: usize| match out.blocks[at] {
        Block::Paragraph => !islands.contains(&at),
        Block::Code => true,
        Block::Bullet(level) => level < DEEPEST,
        Block::Numbered(level) => level > 0 || is_soft(out, at),
        _ => false,
    };
    if count as u64 + 1 != first || !between.clone().all(fits) {
        return false;
    }
    for at in between {
        match out.blocks[at] {
            // The deeper lines of these lists follow their parents.
            Block::Bullet(level) => out.blocks[at] = Block::Bullet(level + 1),
            Block::Paragraph | Block::Code => out.soft.push(at as u32),
            _ => {}
        }
    }
    out.soft.sort_unstable();
    out.soft.dedup();
    true
}

/// Two of these in a row would run into each other in the field.
fn runs_on(before: Block, after: Block) -> bool {
    matches!(
        (before, after),
        (Block::Code, Block::Code)
            | (Block::Quote, Block::Quote)
            | (Block::Bullet(_), Block::Bullet(0))
            | (Block::Numbered(_), Block::Numbered(0))
    )
}

impl Doc {
    pub fn read(markdown: &str) -> Self {
        let markdown = markdown.replace("\r\n", "\n");
        let mut out = Writer::default();
        let mut islands = Vec::new();
        let mut languages = HashMap::new();
        // Each block's source, its lines in the field, and its lines without those that only separate.
        let mut read = 0;
        let mut placed: Vec<(Range<usize>, Range<usize>)> = Vec::new();
        for (source, events) in top_blocks(&markdown) {
            let mut block = Writer::default();
            let first = match &events[0].0 {
                Event::Start(Tag::List(Some(first))) => *first,
                _ => 1,
            };
            let is_table = matches!(events[0].0, Event::Start(Tag::Table(_)));
            let table = is_table.then(|| table_of(events.clone(), &markdown)).flatten();
            let written = !is_table
                && write_blocks(&mut block, &mut events.into_iter().peekable(), Place::Top, &markdown).is_some()
                && !block.blocks.is_empty()
                && (first == 1 || joined(&mut out, first));
            if !written {
                block = Writer::default();
                block.line(Block::Paragraph, false);
                block.pill(format!("{ISLAND}{}", islands.len()), ISLAND_LABEL);
                islands.push(table.map_or_else(|| Island::Raw(markdown[source.clone()].to_owned()), Island::Table));
            }
            if first == 1 && out.blocks.last().is_some_and(|before| runs_on(*before, block.blocks[0])) {
                out.line(Block::Paragraph, false);
            }
            let (line, at) = (out.blocks.len(), out.text.len() + usize::from(!out.blocks.is_empty()));
            if line > 0 {
                out.text.push('\n');
            }
            out.text.push_str(&block.text);
            out.marks.extend(block.marks.into_iter().map(|m| MarkRange::new(m.start + at..m.end + at, m.mark)));
            out.soft.extend(block.soft.iter().map(|soft| soft + line as u32));
            out.blocks.append(&mut block.blocks);
            languages.extend(block.languages.into_iter().map(|(at, language)| (read + at, language)));
            read += out.blocks.len() - line;
            placed.push((source, line..out.blocks.len()));
        }
        if out.blocks.is_empty() {
            out.line(Block::Paragraph, false);
        }
        let mut doc = Self { body: out.edit(true), islands, markdown, origins: Vec::new(), languages };
        let lines = doc.lines();
        let ids: Vec<u64> = lines.iter().map(|line| doc.id_of(line)).collect();
        doc.origins = placed.into_iter().map(|(source, at)| Origin { source, lines: ids[at].to_vec() }).collect();
        doc
    }

    fn lines(&self) -> Vec<Line> {
        lines_of(&self.body)
    }

    /// The same number for the same line. A table that changed is another line.
    fn id_of(&self, line: &Line) -> u64 {
        let mut hasher = DefaultHasher::new();
        (line.block, line.soft, &line.text, &line.marks).hash(&mut hasher);
        if let Some(Island::Table(table)) = island_of(line).and_then(|at| self.islands.get(at)) {
            let now = table.markdown();
            if now != table.read {
                now.hash(&mut hasher);
            }
        }
        hasher.finish()
    }
}

fn lines_of(edit: &TextEdit) -> Vec<Line> {
    let blocks = edit.blocks();
    let soft = edit.soft_breaks();
    let mut start = 0;
    let mut marks = edit.marks().iter().peekable();
    let mut going: Vec<&MarkRange> = Vec::new();
    edit.text
        .split('\n')
        .enumerate()
        .map(|(at, text)| {
            let end = start + text.len();
            while let Some(mark) = marks.next_if(|mark| mark.start <= end) {
                going.push(mark);
            }
            let here = going.iter().filter_map(|mark| {
                let (from, to) = (mark.start.max(start), mark.end.min(end));
                (from < to).then(|| MarkRange::new(from - start..to - start, mark.mark.clone()))
            });
            let line = Line {
                block: blocks.get(at).copied().unwrap_or_default(),
                soft: soft.binary_search(&(at as u32)).is_ok(),
                text: text.to_owned(),
                marks: here.collect(),
            };
            going.retain(|mark| mark.end > end);
            start = end + 1;
            line
        })
        .collect()
}

fn pill_at(line: &Line) -> Option<&str> {
    line.marks.iter().find(|mark| mark.start == 0).and_then(|mark| mark.mark.pill_id())
}

fn island_of(line: &Line) -> Option<usize> {
    line.marks.iter().find_map(|mark| island_id(&mark.mark))
}

fn island_id(mark: &Mark) -> Option<usize> {
    mark.pill_id()?.strip_prefix(ISLAND)?.parse().ok()
}

/// The pill stands for a table, or for Markdown that keeps its source.
pub fn is_island(id: &str) -> bool {
    id.starts_with(ISLAND)
}

fn is_task(line: &Line) -> bool {
    pill_at(line).is_some_and(|id| id == OPEN_TASK || id == DONE_TASK)
}

/* ---------- To Markdown ---------- */

impl Line {
    /// It belongs to the item above it.
    fn continues(&self) -> bool {
        self.soft && !is_task(self)
    }

    /// This line and the next one are one block in Markdown.
    fn runs_into(&self, next: &Line) -> bool {
        next.continues()
            || (self.block.is_list() && next.block.is_list())
            || (self.block == next.block && matches!(self.block, Block::Code | Block::Quote))
    }
}

/// The pairs of lines that are the same in `old` and `new`, in order: what stayed.
fn stayed(old: &[u64], new: &[u64]) -> Vec<(usize, usize)> {
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (a, b) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    let mut pairs: Vec<(usize, usize)> = (0..head).map(|at| (at, at)).collect();
    // A document that is another one altogether is not worth the time.
    if a.len() * b.len() <= 4_000_000 {
        let width = b.len() + 1;
        let mut best = vec![0u32; (a.len() + 1) * width];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                best[i * width + j] = if a[i] == b[j] {
                    best[(i + 1) * width + j + 1] + 1
                } else {
                    best[(i + 1) * width + j].max(best[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() && j < b.len() {
            if a[i] == b[j] {
                pairs.push((head + i, head + j));
                (i, j) = (i + 1, j + 1);
            } else if best[(i + 1) * width + j] >= best[i * width + j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.extend((0..tail).map(|at| (old.len() - tail + at, new.len() - tail + at)));
    pairs
}

impl Doc {
    /// The document as Markdown. Blocks that are still the same keep their source.
    pub fn markdown(&self) -> String {
        let lines = self.lines();
        let ids: Vec<u64> = lines.iter().map(|line| self.id_of(line)).collect();
        let old: Vec<u64> = self.origins.iter().flat_map(|origin| origin.lines.iter().copied()).collect();
        // The lines that separate two blocks only in the field are in `ids` and not in `old`.
        let pairs = stayed(&old, &ids);
        let mut from: Vec<Option<usize>> = vec![None; lines.len()];
        for (before, now) in &pairs {
            from[*now] = Some(*before);
        }

        // A line of code that changed has the language of the line that stood there.
        let mut languages = vec![""; lines.len()];
        let mut next = 0;
        for (at, before) in from.iter().enumerate() {
            let old = before.unwrap_or(next);
            languages[at] = self.languages.get(&old).map_or("", String::as_str);
            next = before.map_or(next, |before| before + 1);
        }

        // Where each block stands now, when all its lines are there and in one piece.
        let mut kept: Vec<Option<Range<usize>>> = Vec::with_capacity(self.origins.len());
        let mut pair = 0;
        let mut first_line = 0;
        for origin in &self.origins {
            let count = origin.lines.len();
            while pairs.get(pair).is_some_and(|(before, _)| *before < first_line) {
                pair += 1;
            }
            let whole = pairs.get(pair..pair + count).filter(|own| {
                own.iter().enumerate().all(|(at, (before, now))| *before == first_line + at && *now == own[0].1 + at)
            });
            kept.push(whole.map(|own| own[0].1..own[0].1 + count));
            first_line += count;
        }
        let mut holder: Vec<Option<usize>> = vec![None; lines.len()];
        for (at, range) in kept.iter().enumerate() {
            for line in range.clone().into_iter().flatten() {
                holder[line] = Some(at);
            }
        }
        // A line that was typed at the edge of a list, a quote or code is a part of it.
        loop {
            let mut changed = false;
            for at in 1..lines.len() {
                if holder[at - 1].is_some() != holder[at].is_some() && lines[at - 1].runs_into(&lines[at]) {
                    let gone = holder[at - 1].or(holder[at]);
                    holder.iter_mut().filter(|own| **own == gone).for_each(|own| *own = None);
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }

        let numbers = numbers_of(&lines);
        let mut out = String::new();
        let mut before: Option<usize> = None;
        let mut wrote = false;
        let mut at = 0;
        while at < lines.len() {
            let (piece, own, next) = if let Some(own) = holder[at] {
                let origin = &self.origins[own];
                (self.markdown[origin.source.clone()].to_owned(), Some(own), at + origin.lines.len())
            } else {
                let mut end = at + 1;
                while end < lines.len() && holder[end].is_none() && lines[end - 1].runs_into(&lines[end]) {
                    end += 1;
                }
                (self.write(&lines[at..end], &numbers[at..end], &languages[at..end]), None, end)
            };
            at = next;
            // An empty line that the person left has no Markdown.
            if piece.is_empty() {
                continue;
            }
            let follows = own.is_some_and(|own| match before {
                Some(before) => own == before + 1,
                None => own == 0 && !wrote,
            });
            if follows && let Some(own) = own {
                let start = before.map_or(0, |before| self.origins[before].source.end);
                out.push_str(&self.markdown[start..self.origins[own].source.start]);
            } else if wrote {
                out.push_str("\n\n");
            }
            out.push_str(&piece);
            (before, wrote) = (own, true);
        }
        match before.filter(|own| own + 1 == self.origins.len()) {
            Some(own) => out.push_str(&self.markdown[self.origins[own].source.end..]),
            None if wrote => out.push('\n'),
            None => {}
        }
        // The addresses of links that are named elsewhere stand between the blocks.
        let there: HashSet<&str> = out.lines().collect();
        let is_address = |line: &&str| {
            let line = line.trim_start();
            line.starts_with('[') && line.split_once("]:").is_some_and(|(_, address)| !address.trim().is_empty())
        };
        let lost: Vec<&str> = self.markdown.lines().filter(is_address).filter(|line| !there.contains(line)).collect();
        if !lost.is_empty() {
            out = format!("{}\n\n{}\n", out.trim_end(), lost.join("\n"));
        }
        out
    }

    /// Lines that are one block, or one list, in Markdown.
    fn write(&self, lines: &[Line], numbers: &[usize], languages: &[&str]) -> String {
        let first = &lines[0];
        if let Some(island) = island_of(first).and_then(|at| self.islands.get(at)) {
            return match island {
                Island::Table(table) => table.markdown(),
                Island::Raw(source) => source.clone(),
            };
        }
        match first.block {
            Block::Heading(level) => {
                let text: Vec<String> = lines.iter().map(|line| line_text(line, false)).collect();
                format!("{} {}", "#".repeat(level.into()), text.join(" ")).trim_end().to_owned()
            }
            Block::Rule => "---".into(),
            Block::Code => fenced(lines, languages),
            Block::Quote => {
                let mut out = String::from("> ");
                for (at, line) in lines.iter().enumerate() {
                    if at > 0 {
                        out.push_str(if line.soft { "\\\n> " } else { "\n>\n> " });
                    }
                    out.push_str(&line_text(line, true));
                }
                out
            }
            block if block.is_list() => list(lines, numbers, languages),
            _ => lines.iter().map(|line| line_text(line, true)).collect::<Vec<_>>().join("\\\n"),
        }
    }
}

/// The number of each line of a numbered list, as the field counts them.
fn numbers_of(lines: &[Line]) -> Vec<usize> {
    let mut counts = [0usize; DEEPEST as usize + 1];
    lines
        .iter()
        .map(|line| {
            let Some(level) = line.block.list_level().map(usize::from) else {
                if !line.soft {
                    counts = Default::default();
                }
                return 0;
            };
            counts[level + 1..].fill(0);
            if let Block::Bullet(_) = line.block {
                counts[level] = 0;
            } else if !line.soft {
                counts[level] += 1;
            }
            counts[level]
        })
        .collect()
}

fn fenced(lines: &[Line], languages: &[&str]) -> String {
    let language = languages.iter().find(|language| !language.is_empty()).copied().unwrap_or_default();
    let longest = lines.iter().flat_map(|line| line.text.split(|c| c != '`').map(str::len)).max().unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    let code: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
    format!("{fence}{language}\n{}\n{fence}", code.join("\n"))
}

/// A list with all that is in its items, tight.
fn list(lines: &[Line], numbers: &[usize], languages: &[&str]) -> String {
    let mut out = String::new();
    // How far the text of each open item is from the edge.
    let mut indents: Vec<usize> = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        let line = &lines[at];
        if !line.continues()
            && let Some(level) = line.block.list_level()
        {
            // The first item can stand deeper than a list may start.
            indents.truncate(level.into());
            let indent = indents.last().copied().unwrap_or(0);
            let mark = match line.block {
                Block::Numbered(_) => format!("{}. ", numbers[at]),
                _ => "- ".into(),
            };
            if at > 0 {
                out.push('\n');
            }
            out.push_str(&" ".repeat(indent));
            out.push_str(&mark);
            out.push_str(&line_text(line, true));
            indents.push(indent + mark.len());
            at += 1;
            continue;
        }
        let pad = " ".repeat(indents.last().copied().unwrap_or(0));
        if line.block == Block::Code {
            let count = lines[at..].iter().take_while(|line| line.block == Block::Code).count();
            for code in fenced(&lines[at..at + count], &languages[at..at + count]).lines() {
                out.push('\n');
                if !code.is_empty() {
                    out.push_str(&pad);
                }
                out.push_str(code);
            }
            at += count;
            continue;
        }
        let breaks =
            line.block.is_list() && at > 0 && lines[at - 1].block == line.block && !lines[at - 1].text.is_empty();
        out.push_str(if breaks { "\\\n" } else { "\n\n" });
        out.push_str(&pad);
        out.push_str(&line_text(line, true));
        at += 1;
    }
    out
}

impl Table {
    /// A new table with a head and one row.
    pub fn new(columns: usize) -> Self {
        let row = || (0..columns).map(|_| cell_of(TextEdit::default())).collect();
        Self { aligns: vec![Alignment::None; columns], rows: vec![row(), row()], read: String::new() }
    }

    pub fn columns(&self) -> usize {
        self.rows.iter().map(Vec::len).max().unwrap_or(0)
    }

    pub fn add_row(&mut self, at: usize) {
        let row = (0..self.columns()).map(|_| cell_of(TextEdit::default())).collect();
        self.rows.insert(at.min(self.rows.len()), row);
    }

    pub fn add_column(&mut self, at: usize) {
        for row in &mut self.rows {
            row.insert(at.min(row.len()), cell_of(TextEdit::default()));
        }
        self.aligns.insert(at.min(self.aligns.len()), Alignment::None);
    }

    pub fn remove_column(&mut self, at: usize) {
        for row in &mut self.rows {
            if at < row.len() {
                row.remove(at);
            }
        }
        if at < self.aligns.len() {
            self.aligns.remove(at);
        }
    }

    fn markdown(&self) -> String {
        let mut out = String::new();
        for (at, row) in self.rows.iter().enumerate() {
            let cells: Vec<String> = row
                .iter()
                .map(|cell| {
                    let lines: Vec<String> = lines_of(cell).iter().map(|line| line_text(line, false)).collect();
                    lines.join("<br>").replace("\\|", "|").replace('|', "\\|")
                })
                .collect();
            if at > 0 {
                out.push('\n');
            }
            out.push_str(&format!("| {} |", cells.join(" | ")));
            if at == 0 {
                let rule = (0..row.len()).map(|at| match self.aligns.get(at) {
                    Some(Alignment::Left) => ":--",
                    Some(Alignment::Center) => ":-:",
                    Some(Alignment::Right) => "--:",
                    _ => "---",
                });
                out.push_str(&format!("\n| {} |", rule.collect::<Vec<_>>().join(" | ")));
            }
        }
        out
    }
}

/// The text of a line with its marks as signs. `starts`: it stands where a block can start.
fn line_text(line: &Line, starts: bool) -> String {
    let text = &line.text;
    // A sign beside a space is not a mark in Markdown, so the spaces go out of the mark.
    let mut marks: Vec<MarkRange> = line
        .marks
        .iter()
        .filter_map(|mark| {
            if matches!(mark.mark, Mark::Pill(_) | Mark::Code) {
                return Some(mark.clone());
            }
            let inside = &text[mark.start..mark.end];
            let start = mark.end - inside.trim_start().len();
            let end = mark.start + inside.trim_end().len();
            (start < end).then(|| MarkRange::new(start..end, mark.mark.clone()))
        })
        .collect();
    // The longer one is outside; code is the innermost.
    marks.sort_by_key(|mark| (mark.start, matches!(mark.mark, Mark::Code), usize::MAX - mark.end));
    let mut edges: Vec<usize> = marks.iter().flat_map(|mark| [mark.start, mark.end]).chain([0, text.len()]).collect();
    edges.sort_unstable();
    edges.dedup();

    let mut out = String::new();
    let mut open: Vec<&MarkRange> = Vec::new();
    for (index, from) in edges.iter().copied().enumerate() {
        // Close what ends here, and what stands inside of it.
        while open.iter().any(|mark| mark.end <= from) {
            if let Some(mark) = open.pop() {
                out.push_str(&sign(mark, text, false));
            }
        }
        let Some(to) = edges.get(index + 1).copied() else { break };
        let here: Vec<&MarkRange> = marks.iter().filter(|mark| mark.start <= from && mark.end >= to).collect();
        if let Some(id) = here.iter().find_map(|mark| mark.mark.pill_id()) {
            match id {
                OPEN_TASK => out.push_str("[ ] "),
                DONE_TASK => out.push_str("[x] "),
                _ => out.push_str(id.strip_prefix(SOURCE).unwrap_or(&text[from..to])),
            }
            continue;
        }
        for mark in &here {
            if !open.iter().any(|other| std::ptr::eq(*other, *mark)) {
                out.push_str(&sign(mark, text, true));
                open.push(mark);
            }
        }
        if here.iter().any(|mark| mark.mark == Mark::Code) {
            out.push_str(&text[from..to]);
        } else {
            escape(&mut out, text, from..to);
        }
    }
    let has_task = is_task(line);
    if has_task {
        // One space stands between the box and the text, however many the field has.
        let (sign, rest) = out.split_at(4);
        return format!("{sign}{}", rest.trim_start()).trim_end().to_owned()
            + if rest.trim().is_empty() { " " } else { "" };
    }
    if starts { start_escaped(&out) } else { out }
}

fn sign(mark: &MarkRange, text: &str, opens: bool) -> String {
    match &mark.mark {
        Mark::Bold => "**".into(),
        Mark::Italic => "*".into(),
        Mark::Strike => "~~".into(),
        Mark::Code => {
            let code = &text[mark.start..mark.end];
            let longest = code.split(|c| c != '`').map(str::len).max().unwrap_or(0);
            let ticks = "`".repeat(longest + 1);
            let space = if code.starts_with('`') || code.ends_with('`') { " " } else { "" };
            if opens { format!("{ticks}{space}") } else { format!("{space}{ticks}") }
        }
        Mark::Link(_) if opens => "[".into(),
        Mark::Link(url) if url.contains([' ', '(', ')', '<', '>']) => {
            format!("](<{}>)", url.replace('<', "%3C").replace('>', "%3E"))
        }
        Mark::Link(url) => format!("]({url})"),
        _ => String::new(),
    }
}

/// Letters that would be signs get a backslash.
fn escape(out: &mut String, text: &str, range: Range<usize>) {
    for (at, letter) in text[range.clone()].char_indices() {
        let at = range.start + at;
        let before = text[..at].chars().next_back();
        let after = text[at + letter.len_utf8()..].chars().next();
        let in_word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
        let is_sign = match letter {
            '\\' | '`' | '*' | '~' | '[' | ']' => true,
            '_' => !(in_word(before) && in_word(after)),
            '<' => after.is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?')),
            '&' => {
                let rest = &text[at + 1..];
                let name = rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '#').unwrap_or(rest.len());
                name > 0 && rest[name..].starts_with(';')
            }
            _ => false,
        };
        if is_sign {
            out.push('\\');
        }
        out.push(letter);
    }
}

/// A line of text that would read as a heading, a list, a quote or a rule.
fn start_escaped(text: &str) -> String {
    let digits = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
    let rest = &text[digits..];
    let ends = |sign: usize| rest.len() == sign || rest[sign..].starts_with([' ', '\t']);
    if digits > 0 && digits < 10 && rest.starts_with(['.', ')']) && ends(1) {
        return format!("{}\\{rest}", &text[..digits]);
    }
    let hashes = text.len() - text.trim_start_matches('#').len();
    let is_sign = digits == 0
        && ((1..=6).contains(&hashes) && ends(hashes)
            || text.starts_with(['-', '+']) && ends(1)
            || text.starts_with('>')
            || text.len() >= 3 && ["-", "="].iter().any(|sign| text.trim_end().replace(sign, "").is_empty()));
    if is_sign { format!("\\{text}") } else { text.to_owned() }
}

/* ---------- The fields ---------- */

impl Doc {
    pub fn field(&self, at: At) -> Option<&TextEdit> {
        match at {
            At::Body => Some(&self.body),
            At::Cell(island, row, column) => self.table(island)?.rows.get(row)?.get(column),
        }
    }

    pub fn field_mut(&mut self, at: At) -> Option<&mut TextEdit> {
        match at {
            At::Body => Some(&mut self.body),
            At::Cell(island, row, column) => self.table_mut(island)?.rows.get_mut(row)?.get_mut(column),
        }
    }

    pub fn table(&self, island: usize) -> Option<&Table> {
        self.islands.get(island).and_then(|island| match island {
            Island::Table(table) => Some(table),
            Island::Raw(_) => None,
        })
    }

    pub fn table_mut(&mut self, island: usize) -> Option<&mut Table> {
        self.islands.get_mut(island).and_then(|island| match island {
            Island::Table(table) => Some(table),
            Island::Raw(_) => None,
        })
    }

    /// Mixes in all that the fields hold, for a quick look whether something changed.
    pub fn hash_fields(&self, hasher: &mut impl Hasher) {
        self.body.hash(hasher);
        for island in &self.islands {
            if let Island::Table(table) = island {
                table.rows.hash(hasher);
            }
        }
    }

    /// Gives each table that is there twice, after a paste, a place of its own.
    pub fn settle(&mut self) {
        let mut seen = HashSet::new();
        let twice: Vec<usize> =
            self.places().filter(|(_, island)| !seen.insert(*island)).map(|(place, _)| place.start).collect();
        if twice.is_empty() {
            return;
        }
        let mut marks = self.body.marks().to_vec();
        for mark in marks.iter_mut().filter(|mark| twice.contains(&mark.start)) {
            let Some(island) = island_id(&mark.mark).and_then(|at| self.islands.get(at)).cloned() else { continue };
            mark.mark = Mark::Pill(format!("{ISLAND}{}", self.islands.len()));
            self.islands.push(island);
        }
        self.body.set_marks(marks);
    }

    /// Puts Markdown in place of the selected text, as what it says.
    pub fn paste(&mut self, markdown: &str) {
        let mut other = Self::read(markdown);
        let base = self.islands.len();
        let mut marks = other.body.marks().to_vec();
        for mark in &mut marks {
            if let Some(island) = island_id(&mark.mark) {
                mark.mark = Mark::Pill(format!("{ISLAND}{}", base + island));
            }
        }
        other.body.set_marks(marks);
        self.islands.append(&mut other.islands);
        self.body.paste_html_with_pills(&other.body.to_html(), markdown);
    }

    /// The pills as text, for a copy of the text: what each one is in Markdown.
    pub fn pill_texts(&self) -> HashMap<String, String> {
        let pills = self.body.marks().iter().filter_map(|mark| mark.mark.pill_id());
        pills
            .map(|id| {
                let island = id.strip_prefix(ISLAND).and_then(|at| self.islands.get(at.parse::<usize>().ok()?));
                let text = match (id, island) {
                    (OPEN_TASK, _) => "[ ] ".into(),
                    (DONE_TASK, _) => "[x] ".into(),
                    (_, Some(Island::Table(table))) => table.markdown(),
                    (_, Some(Island::Raw(source))) => source.clone(),
                    _ => id.strip_prefix(SOURCE).unwrap_or_default().to_owned(),
                };
                (id.to_owned(), text)
            })
            .collect()
    }

    /// Where each island stands in the text.
    pub fn places(&self) -> impl Iterator<Item = (Range<usize>, usize)> + '_ {
        self.body.marks().iter().filter_map(|mark| Some((mark.range(), island_id(&mark.mark)?)))
    }

    /// Puts a new table in place of the line of the cursor when it is empty, else after it.
    pub fn insert_table(&mut self) -> usize {
        let island = self.islands.len();
        self.islands.push(Island::Table(Table::new(2)));
        let body = &mut self.body;
        body.undo_group(|body| {
            let line = body.line_range(body.line_of_byte(body.focus));
            body.set_caret(line.end);
            if !line.is_empty() {
                body.insert("\n");
            }
            body.set_block(Block::Paragraph);
            body.insert_pill(format!("{ISLAND}{island}"), ISLAND_LABEL);
            body.insert("\n");
            body.set_block(Block::Paragraph);
        });
        island
    }

    /// Takes the line of an island out of the text.
    pub fn remove_island(&mut self, island: usize) {
        let Some((place, _)) = self.places().find(|(_, own)| *own == island) else { return };
        self.body.undo_group(|body| {
            body.set_selection(place.start, place.end);
            body.insert("");
        });
    }
}

/* ---------- Tasks ---------- */

/// The task on this line: the place of its box, and whether it is done.
pub fn task_on(edit: &TextEdit, line: usize) -> Option<(Range<usize>, bool)> {
    let start = edit.line_range(line).start;
    let mark = edit.marks().iter().find(|mark| mark.start == start && mark.mark.pill_id().is_some())?;
    match mark.mark.pill_id()? {
        OPEN_TASK => Some((mark.range(), false)),
        DONE_TASK => Some((mark.range(), true)),
        _ => None,
    }
}

/// The lines that the selection touches.
fn selected_lines(edit: &TextEdit) -> std::ops::RangeInclusive<usize> {
    let (from, to) = edit.range();
    let last = edit.line_of_byte(to);
    let first = edit.line_of_byte(from);
    first..=if to > from && edit.line_range(last).start == to { last - 1 } else { last }
}

pub fn has_tasks(edit: &TextEdit) -> bool {
    selected_lines(edit).all(|line| task_on(edit, line).is_some())
}

fn set_task(edit: &mut TextEdit, line: usize, done: Option<bool>) {
    let (from, to) = (edit.anchor, edit.focus);
    let start = edit.line_range(line).start;
    let old = task_on(edit, line).map_or(0, |(place, _)| place.len());
    let mut soft: Vec<u32> = edit.soft_breaks().iter().copied().filter(|at| *at != line as u32).collect();
    let new = match done {
        Some(done) => {
            edit.replace_with_pill(start..start + old, if done { DONE_TASK } else { OPEN_TASK }, TASK_LABEL);
            soft.push(line as u32);
            TASK_LABEL.len()
        }
        None => {
            edit.set_selection(start, start + old);
            edit.insert("");
            0
        }
    };
    soft.sort_unstable();
    edit.set_soft_breaks(soft);
    let moved = |at: usize| if at >= start + old { at - old + new } else { at.min(start + new).max(at.min(start)) };
    edit.set_selection(moved(from), moved(to));
}

/// Turns the selected lines into tasks, or back into text.
pub fn toggle_tasks(edit: &mut TextEdit) {
    let on = !has_tasks(edit);
    let lines = selected_lines(edit);
    edit.undo_group(|edit| {
        if on {
            edit.set_block(Block::Bullet(0));
        }
        for line in lines.rev() {
            if on == task_on(edit, line).is_none() {
                set_task(edit, line, on.then_some(false));
            }
        }
        if !on {
            edit.set_block(Block::Paragraph);
        }
    });
}

/// Gives the selected lines this kind, or takes it from them. A box goes with its list.
pub fn toggle_block(edit: &mut TextEdit, block: Block) {
    let lines = selected_lines(edit);
    edit.undo_group(|edit| {
        let mut had_tasks = false;
        for line in lines.rev() {
            if task_on(edit, line).is_some() {
                set_task(edit, line, None);
                had_tasks = true;
            }
        }
        if had_tasks { edit.set_block(block) } else { edit.toggle_block(block) }
    });
}

/// Checks or clears the box on this line.
pub fn turn_task(edit: &mut TextEdit, line: usize) {
    if let Some((_, done)) = task_on(edit, line) {
        edit.undo_group(|edit| set_task(edit, line, Some(!done)));
    }
}

/// Backspace right after a box takes the box away and leaves the item. `true`: it did.
pub fn drop_task(edit: &mut TextEdit) -> bool {
    let line = edit.line_of_byte(edit.focus);
    let is_there = edit.anchor == edit.focus && task_on(edit, line).is_some_and(|(place, _)| place.end >= edit.focus);
    if is_there {
        edit.undo_group(|edit| set_task(edit, line, None));
    }
    is_there
}

/// Return in a task: an empty one ends the list, else the next line is a task too. `true`: it did.
pub fn next_task(edit: &mut TextEdit) -> bool {
    let line = edit.line_of_byte(edit.focus);
    let Some((place, _)) = task_on(edit, line) else { return false };
    let empty = edit.line_range(line) == place;
    let level = edit.blocks().get(line).copied().unwrap_or(Block::Bullet(0));
    edit.undo_group(|edit| {
        if empty {
            set_task(edit, line, None);
            edit.set_block(Block::Paragraph);
        } else {
            if edit.anchor == edit.focus && edit.focus < place.end {
                edit.set_caret(place.end);
            }
            edit.insert("\n");
            edit.set_block(level);
            let next = edit.line_of_byte(edit.focus);
            set_task(edit, next, Some(false));
            edit.set_caret(edit.line_range(next).start + TASK_LABEL.len());
        }
    });
    true
}

/* ---------- Markdown signs while typing ---------- */

/// Turns a sign that the person just finished into what it means, as the web app's rules do.
pub fn apply_signs(edit: &mut TextEdit, blocks: bool) {
    let caret = edit.focus;
    if edit.anchor != caret {
        return;
    }
    let line = edit.line_of_byte(caret);
    let start = edit.line_range(line).start;
    let block = edit.blocks().get(line).copied().unwrap_or_default();
    if block == Block::Code || edit.active_marks().contains(&Mark::Code) {
        return;
    }
    let typed = edit.text[start..caret].to_owned();
    let mut begin = |to: Block| {
        edit.undo_group(|edit| {
            edit.set_selection(start, caret);
            edit.insert("");
            edit.set_block(to);
        });
    };
    if blocks && block == Block::Paragraph {
        match typed.as_str() {
            "# " | "## " | "### " | "#### " => return begin(Block::Heading(typed.len() as u8 - 1)),
            "- " | "* " => return begin(Block::Bullet(0)),
            "1. " => return begin(Block::Numbered(0)),
            "> " => return begin(Block::Quote),
            "```" => return begin(Block::Code),
            _ => {}
        }
    }
    if blocks && matches!(block, Block::Bullet(_)) && matches!(typed.as_str(), "[ ] " | "[] " | "[x] " | "[X] ") {
        edit.undo_group(|edit| {
            edit.set_selection(start, caret);
            edit.insert("");
            set_task(edit, line, Some(typed.contains(['x', 'X'])));
            edit.set_caret(start + TASK_LABEL.len());
        });
        return;
    }
    let sign = [("**", Mark::Bold), ("~~", Mark::Strike), ("`", Mark::Code), ("*", Mark::Italic)];
    for (sign, mark) in sign {
        let Some(inside) = typed.strip_suffix(sign) else { continue };
        let Some(open) = inside.rfind(sign) else { continue };
        let text = &inside[open + sign.len()..];
        let doubled = sign == "*" && (inside[..open].ends_with('*') || inside.ends_with('*'));
        if text.is_empty() || text.starts_with(' ') || text.ends_with(' ') || doubled {
            continue;
        }
        let from = start + open;
        let to = from + text.len();
        edit.undo_group(|edit| {
            edit.set_selection(caret - sign.len(), caret);
            edit.insert("");
            edit.set_selection(from, from + sign.len());
            edit.insert("");
            edit.set_selection(from, to);
            edit.set_mark(mark.clone());
            edit.set_caret(to);
        });
        // What the person types next is not marked.
        if edit.has_mark(&mark) {
            edit.toggle_mark(mark);
        }
        return;
    }
    if let Some(inside) = typed.strip_suffix(')')
        && let Some((head, url)) = inside.rsplit_once("](")
        && let Some(open) = head.rfind('[')
        && ["https://", "http://", "mailto:"].iter().any(|scheme| url.starts_with(scheme))
        && !url.contains(' ')
        && open + 1 < head.len()
    {
        let (from, to) = (start + open, start + head.len() - 1);
        let url = url.to_owned();
        edit.undo_group(|edit| {
            edit.set_selection(to + 1, caret);
            edit.insert("");
            edit.set_selection(from, from + 1);
            edit.insert("");
            edit.set_selection(from, to);
            edit.set_link(Some(&url));
            edit.set_caret(to);
        });
        if edit.active_link().is_some() {
            edit.toggle_mark(Mark::Link(String::new()));
        }
    }
}

/* ---------- Passages, for comments ---------- */

/// The text as it reads, on one line (`flatText`), and the place in the fields of each byte.
pub struct Flat {
    text: String,
    places: Vec<(At, u32)>,
}

impl Flat {
    fn add(&mut self, text: &str, at: At, place: impl Fn(usize) -> usize) {
        for (index, letter) in text.char_indices() {
            let letter = if letter.is_whitespace() { ' ' } else { letter };
            if letter == ' ' && (self.text.is_empty() || self.text.ends_with(' ')) {
                continue;
            }
            self.text.push(letter);
            self.places.extend(std::iter::repeat_n((at, place(index) as u32), letter.len_utf8()));
        }
    }

    fn add_line(&mut self, line: &Line, at: At, start: usize) {
        self.add(" ", at, |_| start);
        let mut from = 0;
        for mark in line.marks.iter().filter(|mark| matches!(mark.mark, Mark::Pill(_))) {
            let source = mark.mark.pill_id().and_then(|id| id.strip_prefix(SOURCE));
            let base = start + from;
            self.add(&line.text[from..mark.start], at, |index| base + index);
            // The web app shows HTML as the text it is, and an image has no text.
            let shown = source.filter(|source| source.starts_with('<')).unwrap_or(" ");
            self.add(shown, at, |_| start + mark.start);
            from = mark.end;
        }
        self.add(&line.text[from..], at, |index| start + from + index);
    }
}

/// The text of Markdown that the editor shows and does not change.
fn raw_text(source: &str) -> String {
    let mut text = String::new();
    for event in Parser::new_ext(source, OPTIONS) {
        match event {
            Event::Text(more) | Event::Code(more) | Event::Html(more) | Event::InlineHtml(more) => text.push_str(&more),
            Event::Start(Tag::Paragraph | Tag::Heading { .. } | Tag::Item | Tag::TableCell | Tag::CodeBlock(_))
            | Event::SoftBreak
            | Event::HardBreak
            | Event::TaskListMarker(_) => text.push(' '),
            _ => {}
        }
    }
    text
}

/// Where a passage starts, each time that it is there.
fn starts_of(text: &str, quote: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut from = 0;
    while let Some(found) = text[from..].find(quote) {
        starts.push(from + found);
        from += found + quote.chars().next().map_or(1, char::len_utf8);
    }
    starts
}

impl Doc {
    pub fn flat(&self) -> Flat {
        let mut flat = Flat { text: String::new(), places: Vec::new() };
        let mut start = 0;
        for line in self.lines() {
            match island_of(&line).and_then(|at| Some((at, self.islands.get(at)?))) {
                Some((at, Island::Table(table))) => {
                    for (row, cells) in table.rows.iter().enumerate() {
                        for (column, cell) in cells.iter().enumerate() {
                            let mut start = 0;
                            for line in lines_of(cell) {
                                flat.add_line(&line, At::Cell(at, row, column), start);
                                start += line.text.len() + 1;
                            }
                        }
                    }
                }
                Some((_, Island::Raw(source))) => {
                    flat.add(" ", At::Body, |_| start);
                    flat.add(&raw_text(source), At::Body, |_| start);
                }
                None => flat.add_line(&line, At::Body, start),
            }
            start += line.text.len() + 1;
        }
        flat
    }
}

impl Flat {
    /// The selected text as a comment names it (`passageAt`): its words, and which one it is of
    /// those that are the same.
    pub fn passage(&self, at: At, range: Range<usize>) -> Option<(String, usize)> {
        let inside = |(own, byte): &(At, u32)| *own == at && range.contains(&(*byte as usize));
        let first = self.places.iter().position(inside)?;
        let last = self.places.iter().rposition(inside)? + 1;
        let first = first + self.text[first..last].len() - self.text[first..last].trim_start().len();
        let mut units = 0;
        let fits = |letter: &char| {
            units += letter.len_utf16();
            units <= QUOTE_LIMIT
        };
        let quote = self.text[first..last].chars().take_while(fits).collect::<String>().trim().to_owned();
        if quote.is_empty() {
            return None;
        }
        let nth = starts_of(&self.text, &quote).iter().position(|start| *start == first).unwrap_or(0);
        Some((quote, nth))
    }

    /// Where a passage stands now (`findPassages`), field by field. Empty: the text does not have it.
    pub fn find(&self, quote: &str, nth: usize) -> Vec<(At, Range<usize>)> {
        if quote.is_empty() {
            return Vec::new();
        }
        let found = starts_of(&self.text, quote);
        let Some(start) = found.get(nth).or(found.last()).copied() else { return Vec::new() };
        let mut spots: Vec<(At, Range<usize>)> = Vec::new();
        for (at, letter) in self.text[start..start + quote.len()].char_indices() {
            let (own, byte) = self.places[start + at];
            let byte = byte as usize;
            match spots.last_mut().filter(|(last, _)| *last == own) {
                Some((_, range)) => range.end = byte + letter.len_utf8(),
                None => spots.push((own, byte..byte + letter.len_utf8())),
            }
        }
        spots
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "\
# Plan

Use a **local
queue** and _wait_, see [the docs][docs].

[docs]: https://example.com/a

| A | B |
|:-:|---|
| 1 week | `a \\| b` |

* [x] Done `now`
* Next
    1. One
    2. Two

       ```sh
       ls
       ```

> A quote
> goes on

```ts
const a = 1;

```

1. First

Between.

2. Second

Last  
line
";

    fn pick(doc: &mut Doc, text: &str) {
        let at = doc.body.text.find(text).unwrap();
        doc.body.set_selection(at, at + text.len());
    }

    /// The text after a change of the body.
    fn after(change: impl FnOnce(&mut Doc)) -> String {
        let mut doc = Doc::read(TEXT);
        change(&mut doc);
        doc.markdown()
    }

    #[test]
    fn a_text_that_nobody_changed_comes_back_letter_for_letter() {
        for text in [TEXT, "", "\n\nHi", "- a\n\n- b\n\n\n", "~~~\na\n~~~\n```\nb\n```\n", "<div>\n\nHi <b>you</b>\n"] {
            assert_eq!(Doc::read(text).markdown(), text);
        }
    }

    #[test]
    fn an_edit_changes_its_own_block_only() {
        let now = after(|doc| {
            pick(doc, "Between");
            doc.body.insert("In between");
        });
        assert_eq!(now, TEXT.replace("Between", "In between").replace("1. First\n\nIn", "1. First\n\n   In"));
        let now = after(|doc| {
            pick(doc, "A quote");
            doc.body.toggle_mark(Mark::Bold);
        });
        assert_eq!(now, TEXT.replace("> A quote\n> goes on", "> **A quote** goes on"));
        let now = after(|doc| {
            pick(doc, "const a");
            doc.body.insert("let a");
        });
        assert_eq!(now, TEXT.replace("const a", "let a"));
        let now = after(|doc| doc.table_mut(0).unwrap().rows[1][0].insert("About "));
        // The address stood before the table. It goes to the end, as in the web app.
        let address = "[docs]: https://example.com/a\n\n";
        let text = TEXT.replace(address, "") + "\n" + address.trim_end() + "\n";
        assert_eq!(now, text.replace("| 1 week |", "| About 1 week |").replace("|:-:|---|", "| :-: | --- |"));
    }

    #[test]
    fn a_list_that_was_changed_is_written_again_whole() {
        let now = after(|doc| {
            pick(doc, "Next");
            doc.body.insert("Later");
        });
        let list = "- [x] Done `now`\n- Later\n  1. One\n  2. Two\n     ```sh\n     ls\n     ```";
        let start = TEXT.find("* [x]").unwrap();
        let end = TEXT.find("> A quote").unwrap();
        assert_eq!(now, format!("{}{list}\n\n{}", &TEXT[..start], &TEXT[end..]));
    }

    #[test]
    fn what_is_written_reads_the_same() {
        for text in [
            "Letters: *a* _b_ snake_case \\*x\\* `` ` `` <b> &amp; [x] 1. a\n",
            "**bold *and italic* text** ~~gone~~ [a **b**](https://example.com/a_(b))\n",
            "\\# no heading\n\n1\\. no list\n\n\\- no\n",
            "- a\\\n  b\n- [ ] c\n  - d\n",
        ] {
            let mut doc = Doc::read(text);
            // With no origins every block is written again.
            doc.origins.clear();
            let written = doc.markdown();
            let again = Doc::read(&written);
            assert_eq!(again.lines(), doc.lines(), "{written}");
        }
    }

    #[test]
    fn markdown_signs_work_while_typing() {
        let typed = |text: &str| {
            let mut doc = Doc::read("");
            for letter in text.chars() {
                if letter == '\n' {
                    if !next_task(&mut doc.body) {
                        doc.body.insert("\n");
                        doc.body.set_block(Block::Paragraph);
                    }
                } else {
                    doc.body.insert(&letter.to_string());
                    apply_signs(&mut doc.body, true);
                }
            }
            doc.markdown()
        };
        assert_eq!(typed("## Hi\nA **b** c"), "## Hi\n\nA **b** c\n");
        assert_eq!(typed("- [ ] One\nTwo\n\nEnd"), "- [ ] One\n- [ ] Two\n\nEnd\n");
        assert_eq!(typed("See [it](https://a.example) now"), "See [it](https://a.example) now\n");
    }

    #[test]
    fn a_comment_names_a_passage_by_the_words_that_the_web_app_reads() {
        let doc = Doc::read(TEXT);
        let flat = doc.flat();
        assert!(flat.text.starts_with("Plan Use a local queue and wait, see the docs. A B 1 week a | b Done now Next"));
        let at = doc.body.text.find("Second").unwrap();
        assert_eq!(flat.passage(At::Body, at..at + 6), Some(("Second".into(), 0)));
        assert_eq!(flat.find("local queue", 0), [(At::Body, 11..22)]);
        assert_eq!(flat.find("1 week", 0), [(At::Cell(0, 1, 0), 0..6)]);
        // One of two went away: the last one that is there counts.
        assert_eq!(flat.find("Plan", 4), [(At::Body, 0..4)]);
        assert_eq!(flat.find("Gone", 0), []);
    }

    #[test]
    fn boxes_turn_and_go() {
        let now = after(|doc| {
            let line = doc.body.line_of_byte(doc.body.text.find("Done").unwrap());
            turn_task(&mut doc.body, line);
        });
        assert!(now.contains("- [ ] Done `now`\n- Next"), "{now}");
        let now = after(|doc| {
            pick(doc, "Between.");
            toggle_tasks(&mut doc.body);
        });
        assert!(now.contains("- [ ] Between."), "{now}");
    }
}
