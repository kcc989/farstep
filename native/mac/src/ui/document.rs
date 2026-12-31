//! A document in the page panel (`Document.ts`): the text, which the person edits in place, the bar
//! that formats it, each comment under the passage that it is about, and the comments that wait at
//! the foot.

use super::parts::Words as _;
use std::cell::RefCell;

use rune::{
    Align, Block, ClipboardContent, CodeBlockStyle, Cx, El, Icon, InlineImage, InputCause, Key, Mark, Pixels,
    RichStyle, ScrollSpec, Side, Span, TextEdit, TextHighlight, Tx, col, el, row, text_input,
};

use super::parts::{TEXT_BOX, button, comment_card, elevate, hide_button, icon, label, quiet_button};
use super::prose::{has_long_word, prose, side_of, table_cell, table_grid, written_words};
use crate::app::State;
use crate::beside::on_side;
use crate::doc_text::{self, At, DONE_TASK, Island, OPEN_TASK, Table};
use crate::document::{self, About, Edit, Format, Pane, TableChange};
use crate::find;
use crate::generated::color::Rgba;
use crate::generated::contract::{ArtifactView, DocumentComment, ReactionBy};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::page::SOUGHT_KEY;
use crate::theme::sans;
use crate::web::one_line;

const META: rune::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);
/// `.doc-text`'s widest line.
const TEXT_WIDTH: f32 = 680.0;

pub fn body(s: &State, p: &Palette, pane: &Pane, view: &ArtifactView) -> El {
    let Some(edit) = &pane.edit else { return el() };
    let notice = pane.notice.as_ref().map(|notice| {
        el().w_full().py(8.0).px(16.0).child(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()).wraps())
    });
    col()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .children(edit.is_changed().then(|| save_bar(p, pane, edit.is_behind(view))))
        .children(notice)
        .children(is_gone(s, edit).then(|| gone_bar(p)))
        .child(tools(p, edit))
        .children(edit.link.as_ref().map(|link| link_bar(s, p, link)))
        .child(text(s, p, pane, edit, view))
        .child(foot(p, pane))
}

/// The passage that the person came for is not in the text now.
fn is_gone(s: &State, edit: &Edit) -> bool {
    s.page.sought.as_ref().is_some_and(|sought| edit.doc.flat().find(&sought.quote, sought.nth).is_empty())
}

fn gone_bar(p: &Palette) -> El {
    let says = label("The text of this comment is not in the document now.", sans(13.0, 19.5, 400.0), p.ink2.c());
    let close = quiet_button(p, "Close").h(30.0).key("doc-gone-close");
    row()
        .w_full()
        .py(8.0)
        .pl(16.0)
        .pr(10.0)
        .gap(6.0)
        .items_center()
        .fill(p.sunken.c())
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(says.wraps().grow(1.0).flex_basis(0.0).min_w(0.0))
        .child(close.on_press(|s: &mut State| s.page.sought = None))
}

/// `.doc-bar`: what a save does now, and the way out of the changes.
fn save_bar(p: &Palette, pane: &Pane, behind: bool) -> El {
    let (says, drop, save) = if behind {
        ("The agent saved a newer version. Yours is not saved yet.", "Use the newest", "Save mine over it")
    } else {
        ("Your changes are not saved yet.", "Discard", "Save")
    };
    let save = button(p, save, true, 30.0).key("doc-save");
    row()
        .w_full()
        .py(8.0)
        .pl(16.0)
        .pr(10.0)
        .gap(6.0)
        .items_center()
        .fill(p.sunken.c())
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(label(says, sans(13.0, 19.5, 400.0), p.ink2.c()).wraps().grow(1.0).flex_basis(0.0).min_w(0.0))
        .child(quiet_button(p, drop).h(30.0).key("doc-discard").on_press(document::stop_editing))
        .child(if pane.busy { save.opacity(0.45) } else { save.on_press(document::save) })
}

/* ---------- The bar ---------- */

/// What a button of the bar shows.
enum Face {
    Icon(&'static Icon),
    Word(&'static str, f32),
}

fn tool(p: &Palette, face: Face, name: &str, on: bool) -> El {
    let ink = if on { p.ink.c() } else { p.ink2.c() };
    let tool = row().h(28.0).min_w(28.0).center().radius(tokens::RADIUS_SMALL).hover_fill(p.sunken.c());
    let tool = if on { tool.fill(p.sunken.c()) } else { tool };
    let tool = match face {
        Face::Icon(glyph) => tool.child(icon(glyph, 16.0, ink)),
        Face::Word(word, weight) => tool.px(6.0).child(label(word, sans(tokens::TYPE_CONTROL, 16.0, weight), ink)),
    };
    tool.help(name).label(name).key(format!("doc-tool-{}", name.to_lowercase().replace(' ', "-")))
}

/// The bar over the text (`.doc-tools`). In a table it has what a table can do.
fn tools(p: &Palette, edit: &Edit) -> El {
    let field = edit.field();
    let formats = |list: Vec<(Face, &str, Format)>| {
        let buttons = list.into_iter().map(|(face, name, format)| {
            tool(p, face, name, format.is_on(field)).on_press(move |s: &mut State| document::format(s, format))
        });
        row().gap(1.0).children(buttons)
    };
    let line = || el().w(1.0).h(16.0).mx(4.0).fill(p.line.c());
    let heading = |word, level| (Face::Word(word, 600.0), Format::Block(Block::Heading(level)));
    let headings = [heading("H1", 1), heading("H2", 2), heading("H3", 3)];
    let names = ["Heading 1", "Heading 2", "Heading 3"];
    let marks = formats(vec![
        (Face::Word("B", 700.0), "Bold", Format::Bold),
        (Face::Icon(&icons::ITALIC), "Italic", Format::Italic),
        (Face::Icon(&icons::STRIKE), "Strikethrough", Format::Strike),
        (Face::Icon(&icons::INLINE_CODE), "Code", Format::Code),
    ])
    .child(tool(p, Face::Icon(&icons::LINK), "Link", field.active_link().is_some()).on_press(document::start_link));
    let bar = row()
        .key("doc-tools")
        .role("toolbar")
        .label("Format")
        .w_full()
        .flex_wrap()
        .py(5.0)
        .px(12.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .keeps_text_selection();
    if let At::Cell(_, row_at, _) = edit.at {
        let change = |word, name, change| {
            tool(p, Face::Word(word, 500.0), name, false)
                .on_press(move |s: &mut State, tx: &mut Tx| document::change_table(s, tx, change))
        };
        return bar
            .child(marks)
            .child(line())
            .child(change("+ Row", "Add a row", TableChange::AddRow))
            .child(change("+ Column", "Add a column", TableChange::AddColumn))
            .children((row_at > 0).then(|| change("− Row", "Delete the row", TableChange::RemoveRow)))
            .child(change("− Column", "Delete the column", TableChange::RemoveColumn))
            .child(change("Delete table", "Delete the table", TableChange::Remove));
    }
    let headings = headings.into_iter().zip(names).map(|((face, format), name)| (face, name, format)).collect();
    bar.child(formats(headings))
        .child(line())
        .child(marks)
        .child(line())
        .child(formats(vec![
            (Face::Icon(&icons::BULLET_LIST), "Bullet list", Format::Block(Block::Bullet(0))),
            (Face::Icon(&icons::NUMBER_LIST), "Numbered list", Format::Block(Block::Numbered(0))),
            (Face::Icon(&icons::TASK_LIST), "Task list", Format::Tasks),
        ]))
        .child(line())
        .child(
            formats(vec![
                (Face::Icon(&icons::QUOTE), "Quote", Format::Block(Block::Quote)),
                (Face::Icon(&icons::CODE_BLOCK), "Code block", Format::Block(Block::Code)),
            ])
            .child(tool(p, Face::Icon(&icons::TABLE), "Table", false).on_press(document::add_table)),
        )
}

/// The address of a link on the selected text.
fn link_bar(s: &State, p: &Palette, link: &TextEdit) -> El {
    let right = s.right;
    let input = text_input(link, sans(14.0, 21.0, 400.0))
        .key(s.at("doc-link"))
        .label("Address of the link")
        .single_line()
        .grow(1.0)
        .flex_basis(0.0)
        .placeholder("https://", p.ink3.c())
        .color(p.ink.c())
        .on_edit_opt(move |s: &mut State| document::link_typed(s.side(right)))
        .on_input_key(move |s: &mut State, ev, tx: &mut Tx| {
            let ends = matches!(ev.key, Key::Enter | Key::Escape);
            if ends {
                on_side(s, right, |s| document::end_link(s, tx, ev.key == Key::Enter));
            }
            ends
        });
    let end = |apply| move |s: &mut State, tx: &mut Tx| document::end_link(s, tx, apply);
    row()
        .role(TEXT_BOX)
        .w_full()
        .py(6.0)
        .pl(16.0)
        .pr(10.0)
        .gap(6.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(input)
        .child(quiet_button(p, "Cancel").h(30.0).key("doc-link-cancel").on_press(end(false)))
        .child(button(p, "Set link", true, 30.0).key("doc-link-set").on_press(end(true)))
}

/// `.doc-bubble`: the small bar over selected text.
pub fn bubble(s: &State, p: &Palette, cx: &Cx<State>) -> Option<El> {
    let frame = s.page.frame.as_ref()?;
    let edit = frame.document.edit.as_ref()?;
    let rect = cx.field_selection_bounds(&s.at(&document::field_key(edit.at)))?;
    let field = edit.field();
    let formats = [
        (Face::Word("B", 700.0), "Make bold", Format::Bold),
        (Face::Icon(&icons::ITALIC), "Make italic", Format::Italic),
        (Face::Icon(&icons::INLINE_CODE), "Make code", Format::Code),
    ];
    let buttons = formats.into_iter().map(|(face, name, format)| {
        tool(p, face, name, format.is_on(field)).on_press(move |s: &mut State| document::format(s, format))
    });
    let comment = tool(p, Face::Word("Comment", 500.0), "Comment on this text", false).on_press(document::comment);
    let bar = row().key("doc-bubble").padding(3.0).gap(1.0).radius(tokens::RADIUS_CONTROL).fill(p.raised.c());
    Some(elevate(bar, p.e2).keeps_text_selection().raise().children(buttons).child(comment).anchored_rect(
        rect,
        Side::Top,
        Align::Center,
        6.0,
    ))
}

/* ---------- The text ---------- */

/// The space that each kind of line wants above and below it. Of two that meet, the larger stays.
fn space_of(block: Block) -> (f32, f32) {
    let gap = tokens::TYPE_PROSE * 0.75;
    match block {
        Block::Heading(1) => (18.0, 10.0),
        Block::Heading(2) => (32.0, 8.0),
        Block::Heading(3) => (21.6, 7.0),
        Block::Heading(_) => (18.0, 6.0),
        Block::Rule => (12.0, 12.0),
        _ => (0.0, gap),
    }
}

fn space_between(above: Block, below: Block, continues: bool) -> f32 {
    let small = tokens::TYPE_PROSE * 0.25;
    match (above, below) {
        (Block::Code, Block::Code) => 0.0,
        (Block::Bullet(_) | Block::Numbered(_), _) if continues && !below.is_list() => small,
        _ if above.is_list() && below.is_list() => small,
        // A task is a soft line too, and the first one starts a list.
        _ if continues && !below.is_list() => 0.0,
        _ => space_of(above).1.max(space_of(below).0),
    }
}

/// The box of a task (`.doc-task`), drawn into pixels: a pill in the text can only show a picture.
fn task_box(p: &Palette, done: bool) -> Pixels {
    type Key = (bool, [u8; 4]);
    thread_local!(static BOXES: RefCell<Vec<(Key, Pixels)>> = const { RefCell::new(Vec::new()) });
    // Three pixels for each point, with room at the right for the text.
    const SIZE: usize = 45;
    const WIDTH: usize = 66;
    let byte = |value: f32| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
    let ink = if done { p.ink.c() } else { p.ink3.c() };
    let mark = p.on_ink.c();
    let key = (done, [byte(ink.r), byte(ink.g), byte(ink.b), byte(ink.a)]);
    BOXES.with_borrow_mut(|boxes| {
        if let Some((_, pixels)) = boxes.iter().find(|(own, _)| *own == key) {
            return pixels.clone();
        }
        // The distance to a shape makes its edge smooth.
        let mut data = Vec::with_capacity(WIDTH * SIZE * 4);
        let to_line = |x: f32, y: f32, [ax, ay]: [f32; 2], [bx, by]: [f32; 2]| {
            let (dx, dy) = (bx - ax, by - ay);
            let t = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
            (x - ax - t * dx).hypot(y - ay - t * dy)
        };
        for at in 0..WIDTH * SIZE {
            let (x, y) = ((at % WIDTH) as f32 / 3.0 + 1.0 / 6.0, (at / WIDTH) as f32 / 3.0 + 1.0 / 6.0);
            let (qx, qy) = ((x - 7.5).abs() - 3.5, (y - 7.5).abs() - 3.5);
            let edge = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - 4.0;
            let cover = |distance: f32| (0.5 - distance * 3.0).clamp(0.0, 1.0);
            let square = cover(edge);
            let (color, alpha) = if done {
                let tick = to_line(x, y, [4.2, 7.8], [6.5, 10.1]).min(to_line(x, y, [6.5, 10.1], [10.8, 5.0]));
                let tick = cover(tick - 0.85);
                let mix = |a: f32, b: f32| a + (b - a) * tick;
                ([mix(ink.r, mark.r), mix(ink.g, mark.g), mix(ink.b, mark.b)], square)
            } else {
                ([ink.r, ink.g, ink.b], (square - cover(edge + 1.5)).max(0.0))
            };
            data.extend([byte(color[0]), byte(color[1]), byte(color[2]), byte(alpha * ink.a)]);
        }
        let pixels = Pixels::new();
        pixels.set(WIDTH as u32, SIZE as u32, data);
        boxes.push((key, pixels.clone()));
        pixels
    })
}

/// The look that a field of the text and a cell of a table share. What a field does goes to its own
/// side: the pointer can be over the other one while the person types.
fn dressed(s: &State, p: &Palette, field: El, at: At, marked: Vec<TextHighlight>) -> El {
    let right = s.right;
    let (open, done) = (task_box(p, false), task_box(p, true));
    let nothing = Pixels::new();
    nothing.set(1, 1, vec![0; 4]);
    field
        .key(s.at(&document::field_key(at)))
        .w_full()
        .caret(p.ink.c(), p.ink.c().alpha(0.14))
        .rich_style(RichStyle {
            code_fg: None,
            code_bg: p.sunken.c(),
            code_block_bg: p.sunken.c(),
            link: p.ink.c(),
            quote_bar: p.line.c(),
            marker: Some(p.prose.c()),
        })
        .pill_inline_image(move |id| {
            let image = |pixels: &Pixels| InlineImage::new(pixels.clone(), 22.0, 12.5, 2.5);
            match id {
                OPEN_TASK => Some(image(&open)),
                DONE_TASK => Some(image(&done)),
                _ if doc_text::is_island(id) => Some(InlineImage::new(nothing.clone(), 1.0, 1.0, 0.0)),
                _ => None,
            }
        })
        .pill_colors(p.sunken.c(), Some(p.ink2.c()))
        .text_highlights(marked)
        .spellcheck(true)
        .on_edit_opt(move |s: &mut State| document::field(s.side(right), at))
        .on_focus_change(move |s: &mut State, focused, _: &mut Tx| {
            if focused && let Some(edit) = document::edit(s.side(right)) {
                edit.at = at;
            }
        })
        .on_input_change(move |s: &mut State, tx: &mut Tx| {
            let Some(edit) = document::edit(s.side(right)) else { return };
            if matches!(tx.input_cause(), Some(InputCause::Typed | InputCause::ImeCommit))
                && let Some(field) = edit.doc.field_mut(at)
            {
                doc_text::apply_signs(field, at == At::Body);
            }
            edit.doc.settle();
        })
        .on_input_press(move |s: &mut State, press, tx: &mut Tx| {
            s.side(right).page.sought = None;
            let Some(field) = document::field(s.side(right), at) else { return false };
            let link = press.glyph_offset().filter(|_| press.mods().cmd).and_then(|offset| {
                let link =
                    field.marks().iter().find(|mark| mark.range().contains(&offset) && mark.mark.link_url().is_some());
                link?.mark.link_url().map(str::to_owned)
            });
            let link =
                link.filter(|url| ["https://", "http://", "mailto:"].iter().any(|scheme| url.starts_with(scheme)));
            if let Some(url) = &link {
                let _ = tx.open_url(url.as_str());
            }
            link.is_some()
        })
}

/// A key that the text and the cells of a table have in common.
fn shared_key(s: &mut State, ev: &rune::KeyEvent, tx: &mut Tx) -> bool {
    match ev.key {
        Key::Command('s') => document::save(s),
        Key::Command('k') => document::start_link(s, tx),
        Key::Command('e') => document::format(s, Format::Code),
        _ => return false,
    }
    true
}

fn text(s: &State, p: &Palette, pane: &Pane, edit: &Edit, view: &ArtifactView) -> El {
    let right = s.right;
    let doc = &edit.doc;
    let field = &doc.body;
    let titled = field.blocks().first() == Some(&Block::Heading(1));
    let title = (!titled)
        .then(|| label(&view.current.title, sans(tokens::TYPE_TITLE, 31.2, 600.0), p.ink.c()).wraps().mb(20.0));
    let comments = pane.comments.as_deref().filter(|_| !pane.hidden).unwrap_or_default();
    let writing = pane.writing.as_ref().filter(|_| !pane.hidden);
    let (closed, open): (Vec<_>, Vec<_>) = comments.iter().partition(|comment| comment.resolved);

    // Where each passage stands: what to mark, and the line that its card goes under.
    let asked = writing.and_then(|(about, _)| match about {
        About::Passage(quote, nth) => Some((quote, *nth)),
        _ => None,
    });
    let flat = (!open.is_empty() || asked.is_some()).then(|| doc.flat());
    let mut marked: Vec<(At, TextHighlight)> = Vec::new();
    let mut place = |quote: &str, nth: usize| -> Option<usize> {
        let spots = flat.as_ref()?.find(quote, nth);
        for (at, range) in &spots {
            marked.push((*at, TextHighlight::new(range.clone(), p.comment_mark.c()).radius(2.0)));
        }
        let offset = match spots.last()? {
            (At::Body, range) => range.end - 1,
            (At::Cell(island, ..), _) => doc.places().find(|(_, own)| own == island)?.0.start,
        };
        Some(field.line_of_byte(field.text.floor_char_boundary(offset)))
    };
    let mut cards: Vec<(usize, El)> = Vec::new();
    let mut elsewhere: Vec<El> = Vec::new();
    for comment in open {
        match place(&comment.quote, comment.nth.0 as usize) {
            Some(line) => cards.push((line, card(s, p, pane, comment, true))),
            None => elsewhere.push(card(s, p, pane, comment, true)),
        }
    }
    if let Some((quote, nth)) = asked {
        match place(quote, nth) {
            Some(line) => cards.push((line, composer(s, p, pane))),
            None => elsewhere.push(composer(s, p, pane)),
        }
    }
    if let Some(sought) = &s.page.sought {
        let mut key = Some(s.at(SOUGHT_KEY));
        for (at, range) in doc.flat().find(&sought.quote, sought.nth) {
            // It stands in place of the mark of an open comment on the same words.
            marked.retain(|(own, mark)| {
                *own != at || mark.end as usize <= range.start || range.end <= mark.start as usize
            });
            let mark = TextHighlight::new(range, p.signal.c().alpha(0.22)).radius(2.0).ring(p.signal.c(), 1.5);
            // The text goes to the first part.
            let mark = if let Some(key) = key.take() { mark.key(key) } else { mark };
            marked.push((at, mark));
        }
    }
    // A field is not among the texts that `find::mark` sees. They count as they are read.
    let mut count = 0;
    let mut look_in = |at: At, text: &str, part: std::ops::Range<usize>| {
        let found = find::marks_in(s, p, "document", &mut count, text, part);
        marked.extend(found.into_iter().map(|mark| (at, mark)));
    };
    let mut from = 0;
    for (place, island) in doc.places() {
        look_in(At::Body, &field.text, from..place.start);
        from = place.end;
        if let Island::Table(table) = &doc.islands[island] {
            for (row, cells) in table.rows.iter().enumerate() {
                for (column, cell) in cells.iter().enumerate() {
                    look_in(At::Cell(island, row, column), &cell.text, 0..cell.text.len());
                }
            }
        }
    }
    look_in(At::Body, &field.text, from..field.text.len());
    find::note(s, "document", count);
    let marked_in = |at: At| -> Vec<TextHighlight> {
        marked.iter().filter(|(own, _)| *own == at).map(|(_, mark)| mark.clone()).collect()
    };

    let blocks = field.blocks();
    let soft = field.soft_breaks();
    let mut spans: Vec<Span> = Vec::new();
    let mut islands: Vec<(usize, usize)> =
        doc.places().map(|(place, island)| (field.line_of_byte(place.start), island)).collect();
    islands.reverse();
    cards.sort_by_key(|(line, _)| std::cmp::Reverse(*line));
    // What stands under a line: its table, its comments and the space to the next one.
    let mut below: Vec<(usize, El)> = Vec::new();
    let mut gaps: Vec<(usize, usize, f32)> = Vec::new();
    let mut start = 0;
    for (line, text) in field.text.split('\n').enumerate() {
        let end = start + text.len();
        let block = blocks.get(line).copied().unwrap_or_default();
        let size = match block {
            Block::Heading(1) => Some(tokens::TYPE_TITLE),
            Block::Heading(2) => Some(tokens::TYPE_CARD_TITLE),
            Block::Heading(3) => Some(tokens::TYPE_HEADING),
            Block::Heading(_) => Some(tokens::TYPE_PROSE),
            Block::Code => Some(tokens::TYPE_CODE),
            _ => None,
        };
        if let Some(size) = size.filter(|_| start < end) {
            let span = Span::new(start, end).size(size);
            spans.push(if block.is_heading() { span.weight(600.0).color(p.ink.c()) } else { span });
        }
        while let Some((_, island)) = islands.pop_if(|(at, _)| *at == line) {
            let shown = match &doc.islands[island] {
                Island::Table(table) => table_view(s, p, table, island, &marked_in),
                Island::Raw(source) => prose(source, p),
            };
            below.push((end, el().w_full().key(format!("doc-island-{island}")).child(shown)));
        }
        while let Some((_, card)) = cards.pop_if(|(at, _)| *at == line) {
            below.push((end, el().w_full().py(8.0).key(format!("doc-under-{line}-{}", cards.len())).child(card)));
        }
        if let Some(next) = blocks.get(line + 1) {
            let continues = soft.binary_search(&(line as u32 + 1)).is_ok();
            // The line that a table hangs on is empty, which is space enough above it.
            let table = doc.places().any(|(place, _)| place.start == end + 1);
            let gap = if table { 0.0 } else { space_between(block, *next, continues) };
            if gap > 0.0 {
                gaps.push((line, end, gap));
            }
        }
        start = end + 1;
    }
    for mark in field.marks() {
        match &mark.mark {
            Mark::Bold => spans.push(Span::new(mark.start, mark.end).weight(600.0).color(p.ink.c())),
            Mark::Strike => spans.push(Span::new(mark.start, mark.end).color(p.ink3.c())),
            Mark::Link(_) => spans.push(Span::new(mark.start, mark.end).underline(p.ink3.c())),
            Mark::Code => spans.push(Span::new(mark.start, mark.end).size(13.5)),
            _ => {}
        }
    }

    let copied = doc.pill_texts();
    let font = sans(tokens::TYPE_PROSE, tokens::TYPE_PROSE * tokens::TYPE_PROSE_LEADING, 400.0);
    let mut input = dressed(s, p, text_input(field, font), At::Body, marked_in(At::Body))
        .label("Document text")
        .color(p.prose.c())
        .min_h(200.0)
        .return_inserts_newline(true)
        .code_block_style(CodeBlockStyle::new().padding(14.0, 12.0))
        .spans(spans)
        .pill_copy_text(move |id| copied.get(id).cloned())
        .on_pill_press(move |s: &mut State, id, press, tx: &mut Tx| {
            let is_task = id == OPEN_TASK || id == DONE_TASK;
            if is_task {
                let key = s.side(right).at(&document::field_key(At::Body));
                tx.text_offset_at(key, press.x, press.y, move |s: &mut State, offset, _| {
                    if let Some((field, offset)) = document::field(s.side(right), At::Body).zip(offset) {
                        doc_text::turn_task(field, field.line_of_byte(offset));
                    }
                });
            }
            is_task
        })
        .on_input_paste(move |s: &mut State, content: &ClipboardContent, _: &mut Tx| {
            // Text from an agent or a code editor is Markdown; from another place it has its own look.
            let markdown = content.html().is_none() && content.text().contains('\n');
            if markdown && let Some(edit) = document::edit(s.side(right)) {
                edit.doc.paste(content.text());
            }
            markdown
        })
        .on_input_key(move |s: &mut State, ev, tx: &mut Tx| {
            let plain = !(ev.mods.cmd || ev.mods.shift || ev.mods.alt || ev.mods.ctrl);
            let field = document::field(s.side(right), At::Body).filter(|_| plain);
            match (&ev.key, field) {
                (Key::Enter, Some(field)) => doc_text::next_task(field),
                (Key::Backspace, Some(field)) => doc_text::drop_task(field),
                _ => on_side(s, right, |s| shared_key(s, ev, tx)),
            }
        });
    // At one place they stand in the order in which they are added, and the space is the last.
    for (at, view) in below {
        input = input.line_widget_auto(at, view);
    }
    for (line, at, gap) in gaps {
        input = input.line_widget(at, gap, el().key(format!("doc-gap-{line}")).inert());
    }

    let whole = writing.filter(|(about, _)| *about == About::Whole).map(|_| composer(s, p, pane));
    let count = closed.len();
    let resolved = (count > 0).then(|| {
        let turn = if pane.resolved { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
        row()
            .self_start()
            .key("doc-resolved")
            .h(30.0)
            .px(8.0)
            .gap(6.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .hover_fill(p.sunken.c())
            .child(icon(turn, 13.0, p.ink3.c()))
            .child(label(format!("{count} resolved"), sans(13.0, 16.0, 500.0), p.ink2.c()))
            .on_press(document::toggle_resolved)
    });
    let closed = closed.into_iter().filter(|_| pane.resolved).map(|comment| card(s, p, pane, comment, true));
    let rest: Vec<El> = elsewhere.into_iter().chain(whole).chain(resolved).chain(closed).collect();
    let rest = (!rest.is_empty()).then(|| col().w_full().mt(28.0).gap(8.0).children(rest));

    let column = col().w_full().max_w(TEXT_WIDTH).children(title).child(input).children(rest);
    col()
        .key("doc-text")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().pt(28.0).px(24.0).pb(48.0).child(column))
}

/// A table with a field in each cell.
fn table_view(s: &State, p: &Palette, table: &Table, island: usize, marked: &dyn Fn(At) -> Vec<TextHighlight>) -> El {
    let right = s.right;
    let cells = table.rows.iter().enumerate().flat_map(|(row_at, cells)| {
        cells.iter().enumerate().map(move |(column, cell)| {
            let head = row_at == 0;
            let at = At::Cell(island, row_at, column);
            let font = sans(tokens::TYPE_UI, 23.1, if head { 600.0 } else { 400.0 });
            let input = dressed(s, p, text_input(cell, font), at, marked(at))
                .label(if head { "Head of the column" } else { "Cell" })
                .color(if head { p.ink.c() } else { p.prose.c() })
                .align(side_of(table.aligns.get(column)))
                .indent_with_tab(false)
                .on_input_key(move |s: &mut State, ev, tx: &mut Tx| {
                    on_side(s, right, |s| {
                        if let Some(edit) = document::edit(s) {
                            edit.at = at;
                        }
                        match ev.key {
                            Key::Tab => document::next_cell(s, tx, ev.mods.shift),
                            Key::Enter if !ev.mods.shift => document::next_cell(s, tx, false),
                            _ => return shared_key(s, ev, tx),
                        }
                        true
                    })
                });
            let breaks = has_long_word(&cell.text);
            let input = if breaks { input.wraps() } else { input };
            table_cell(p, row_at, column, breaks, input).role(TEXT_BOX).key(format!("cell-{row_at}-{column}"))
        })
    });
    // As wide as the text (`.doc-table table`), so the columns of a new table have room.
    table_grid(table.columns(), cells, true)
}

/* ---------- Comments ---------- */

/// The card of a comment. One that is resolved is gray again.
fn frame(p: &Palette, resolved: bool) -> El {
    let card = comment_card(p);
    if resolved { card.fill(p.sheet.c()).border(1.0, p.line.c()) } else { card }
}

fn said(p: &Palette, by: Option<&str>, text: &str, ink: Rgba, quiet: rune::Color) -> El {
    col().w_full().children(by.map(|by| label(by, META, quiet))).child(written_words(
        text,
        p,
        sans(14.0, 21.0, 400.0),
        ink,
    ))
}

/// One comment with its answers (`card`).
fn card(s: &State, p: &Palette, pane: &Pane, comment: &DocumentComment, names: bool) -> El {
    let ink = if comment.resolved { p.ink3 } else { p.ink };
    let quiet = if comment.resolved { p.ink3.c() } else { p.comment_ink.c() };
    let hover = if comment.resolved { p.sunken.c() } else { p.comment_mark.c() };
    let quote = if comment.quote.is_empty() { "The whole document" } else { &comment.quote };
    let author = comment.author.as_ref().map(|author| author.name.as_str());
    let replies = comment.replies.iter().map(|reply| {
        let by = match (reply.by, &reply.author) {
            (ReactionBy::Agent, _) => "Agent",
            (_, Some(author)) => author.name.as_str(),
            _ => "You",
        };
        said(p, Some(by), &reply.text, ink, quiet).mt(10.0)
    });
    let small = |text: &str, key: &str| {
        let button = quiet_button(p, text).h(28.0).px(8.0).hover_fill(hover).key(format!("doc-{key}-{}", comment.id));
        if pane.busy { button.opacity(0.45) } else { button }
    };
    let (answered, turned, deleted) = (comment.id.clone(), comment.id.clone(), comment.id.clone());
    let resolved = !comment.resolved;
    let foot = row()
        .w_full()
        .mt(4.0)
        .items_center()
        .children((comment.waiting && !comment.resolved).then(|| label("Not sent yet", META, quiet)))
        .child(el().grow(1.0))
        .children((!comment.resolved).then(|| {
            small("Reply", "reply").on_press(move |s: &mut State, tx: &mut Tx| {
                document::write(s, tx, About::Comment(answered.clone()));
            })
        }))
        .child(
            small(if resolved { "Resolve" } else { "Open again" }, "resolve")
                .on_press(move |s: &mut State| document::resolve(s, turned.clone(), resolved)),
        )
        .child(
            row()
                .size(28.0, 28.0)
                .center()
                .radius(tokens::RADIUS_CONTROL)
                .hover_fill(hover)
                .child(icon(&icons::TRASH, 14.0, quiet))
                .help("Delete")
                .key(format!("doc-delete-{}", comment.id))
                .on_press(move |s: &mut State| document::delete(s, deleted.clone())),
        );
    let answers = pane.writing.as_ref().is_some_and(|(about, _)| *about == About::Comment(comment.id.clone()));
    frame(p, comment.resolved)
        .key(format!("doc-card-{}", comment.id))
        .children(names.then(|| label(one_line(quote), META, quiet).truncate().w_full().mb(4.0)))
        .child(said(p, author, &comment.text, ink, quiet))
        .children(replies)
        .child(if answers { field_of(s, p, pane).mt(10.0) } else { foot })
}

/// The box for a new comment (`composer`).
fn composer(s: &State, p: &Palette, pane: &Pane) -> El {
    frame(p, false).key("doc-composer").child(field_of(s, p, pane))
}

fn field_of(s: &State, p: &Palette, pane: &Pane) -> El {
    let right = s.right;
    let Some((about, text)) = &pane.writing else { return el() };
    let (hint, name) = match about {
        About::Passage(..) => ("What should change here?", "Comment"),
        About::Whole => ("Comment on the whole document", "Comment"),
        About::Comment(_) => ("Reply", "Reply"),
    };
    let input = text_input(text, sans(14.0, 21.0, 400.0))
        .key(s.at("doc-comment"))
        .label(name)
        .w_full()
        .min_h(42.0)
        .max_len(document::TEXT_LIMIT)
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| document::typed(s.side(right)))
        .on_key_preview(move |s: &mut State, ev, _: &mut Tx| {
            let adds = ev.key == Key::Enter && ev.mods.cmd;
            if adds {
                on_side(s, right, document::submit);
            }
            adds
        });
    let add = button(p, name, true, 30.0).key("doc-add");
    let ready = !text.text.trim().is_empty() && !pane.busy;
    let foot = row()
        .w_full()
        .gap(6.0)
        .items_center()
        .child(el().grow(1.0))
        .child(quiet_button(p, "Cancel").h(30.0).key("doc-cancel").on_press(|s: &mut State, tx: &mut Tx| {
            document::stop_writing(s);
            document::back_to_text(s, tx);
        }))
        .child(if ready {
            add.on_press(|s: &mut State, tx: &mut Tx| {
                document::back_to_text(s, tx);
                document::submit(s);
            })
        } else {
            add.opacity(0.45)
        });
    col().w_full().gap(8.0).child(input).child(foot)
}

fn count_of(count: usize) -> String {
    if count == 1 { "1 comment".into() } else { format!("{count} comments") }
}

/// `.doc-side-foot`: how many comments there are, and the button that sends those that wait.
fn foot(p: &Palette, pane: &Pane) -> El {
    let comments = pane.comments.as_deref().unwrap_or_default();
    let open = comments.iter().filter(|comment| !comment.resolved).count();
    let waiting = document::waiting(comments);
    let send = (waiting > 0).then(|| {
        let send = button(p, &format!("Send {}", count_of(waiting)), true, 30.0)
            .key("doc-send")
            .help("Send to the agent as one message");
        if pane.busy { send.opacity(0.45) } else { send.on_press(document::send) }
    });
    row()
        .w_full()
        .h(48.0)
        .pl(16.0)
        .pr(10.0)
        .gap(6.0)
        .items_center()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(icon(&icons::CHAT, 14.0, p.ink2.c()))
        .child(label(
            if pane.hidden { format!("{} hidden", count_of(open)) } else { count_of(open) },
            sans(13.0, 16.0, 500.0),
            p.ink2.c(),
        ))
        .children(
            (!comments.is_empty())
                .then(|| hide_button(p, 30.0, pane.hidden).key("doc-hide").on_press(document::toggle_hidden)),
        )
        .child(el().grow(1.0))
        .child(
            quiet_button(p, "Add")
                .h(30.0)
                .help("Comment on the whole document")
                .key("doc-add-whole")
                .on_press(|s: &mut State, tx: &mut Tx| document::write(s, tx, About::Whole)),
        )
        .children(send)
}
