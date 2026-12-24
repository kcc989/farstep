//! A document in the page panel (`Document.ts`): the text, with a comment under the part that it
//! is about, and the comments that wait at the foot. Edit turns the text into its Markdown.

use rune::{El, Key, ScrollSpec, Tx, col, el, row, text_input};

use super::parts::{button, icon, icon_button, label, quiet_button};
use super::prose::{Mark, Part, parts};
use crate::app::State;
use crate::document::{self, About, Edit, Pane};
use crate::generated::contract::{ArtifactView, DocumentComment, ReactionBy};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::page::Frame;
use crate::theme::{mono, sans};

const META: rune::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);
/// `.doc-text`'s widest line.
const TEXT_WIDTH: f32 = 680.0;
/// The room at the right of the text for the button that comments on a part.
const COMMENT_ROOM: f32 = 36.0;

/// Edit, or what ends an edit.
pub fn head_buttons(p: &Palette, frame: &Frame, view: &ArtifactView) -> Option<El> {
    document::text_of(view)?;
    let button = icon_button(p, &icons::PEN).help("Edit").key("doc-edit").on_press(document::edit);
    frame.document.edit.is_none().then_some(button)
}

pub fn body(s: &State, p: &Palette, pane: &Pane, view: &ArtifactView) -> El {
    let notice = pane.notice.as_ref().map(|notice| {
        el().w_full().py(8.0).px(16.0).child(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()).wrap())
    });
    let body = col().w_full().grow(1.0).min_h(0.0);
    match &pane.edit {
        Some(edit) => body.child(edit_bar(p, pane, edit, view)).children(notice).child(field(p, edit)),
        None => body.children(notice).child(text(s, p, pane, view)).child(foot(p, pane)),
    }
}

/* ---------- The text ---------- */

fn text(s: &State, p: &Palette, pane: &Pane, view: &ArtifactView) -> El {
    let markdown = document::text_of(view).unwrap_or_default();
    let title = (!markdown.trim_start().starts_with("# "))
        .then(|| label(&view.current.title, sans(tokens::TYPE_TITLE, 31.2, 600.0), p.ink.c()).wrap().mb(20.0));
    let parts = parts(markdown);
    let texts: Vec<String> = parts.iter().map(Part::text).collect();
    let comments = pane.comments.as_deref().unwrap_or_default();
    let (closed, open): (Vec<_>, Vec<_>) = comments.iter().partition(|comment| comment.resolved);
    let placed: Vec<_> = open.into_iter().map(|comment| (document::place_of(&texts, comment), comment)).collect();

    let mut before: Option<f32> = None;
    let rows: Vec<El> = parts
        .into_iter()
        .enumerate()
        .map(|(index, part)| {
            let here: Vec<_> =
                placed.iter().filter_map(|(at, comment)| Some((at.filter(|at| at.0 == index)?.1, *comment))).collect();
            // The card of a comment on the whole part is right under it, which says enough.
            let marked = here.iter().filter(|(_, comment)| comment.quote != texts[index]);
            let marks: Vec<Mark> = marked.map(|(nth, comment)| Mark::new(comment.quote.clone(), *nth)).collect();
            let (view, above, below) = part.view(p, &marks);
            let space = before.map_or(0.0, |below| below.max(above));
            before = Some(below);
            let asks = document::passage(&texts, index).map(|(quote, nth)| {
                icon_button(p, &icons::CHAT)
                    .size(28.0, 28.0)
                    .help("Comment")
                    .key(format!("doc-comment-{index}"))
                    .group_opacity(0.0, 1.0)
                    .on_press(move |s: &mut State, tx: &mut Tx| {
                        document::write(s, tx, About::Part(index, quote.clone(), nth));
                    })
                    .pin(None, Some(0.0), Some(0.0), None)
            });
            let writes =
                pane.writing.as_ref().filter(|(about, _)| matches!(about, About::Part(at, ..) if *at == index));
            // A comment on the words of the whole part does not repeat them.
            let cards = here.iter().map(|(_, comment)| card(p, pane, comment, comment.quote != texts[index]));
            let cards: Vec<El> = cards.chain(writes.map(|_| el().w_full().child(composer(s, p, pane)))).collect();
            let cards = (!cards.is_empty()).then(|| col().w_full().mt(8.0).mb(8.0).gap(8.0).children(cards));
            col()
                .w_full()
                .mt(space)
                .child(
                    el().w_full()
                        .hover_group()
                        .child(view.grow(1.0).flex_basis(0.0).min_w(0.0).mr(COMMENT_ROOM))
                        .children(asks),
                )
                .children(cards.map(|cards| el().w_full().pr(COMMENT_ROOM).child(cards)))
        })
        .collect();

    let elsewhere = placed.iter().filter(|(at, _)| at.is_none()).map(|(_, comment)| card(p, pane, comment, true));
    let whole = pane.writing.as_ref().filter(|(about, _)| *about == About::Whole).map(|_| composer(s, p, pane));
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
    let closed = closed.into_iter().filter(|_| pane.resolved).map(|comment| card(p, pane, comment, true));
    let rest: Vec<El> = elsewhere.chain(whole).chain(resolved).chain(closed).collect();
    let rest = (!rest.is_empty()).then(|| col().w_full().mt(28.0).pr(COMMENT_ROOM).gap(8.0).children(rest));

    let column = col().w_full().max_w(TEXT_WIDTH + COMMENT_ROOM).children(title).children(rows).children(rest);
    col()
        .key("doc-text")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().pt(28.0).pr(12.0).pb(48.0).pl(24.0).child(column))
}

/* ---------- Comments ---------- */

fn frame(p: &Palette) -> El {
    col().w_full().py(10.0).px(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()).border(1.0, p.line.c())
}

fn said(p: &Palette, by: Option<&str>, text: &str, ink: rune::Color) -> El {
    col()
        .w_full()
        .children(by.map(|by| label(by, META, p.ink3.c())))
        .child(label(text, sans(14.0, 21.0, 400.0), ink).wrap_anywhere().selectable(true).w_full())
}

/// One comment with its answers (`card`).
fn card(p: &Palette, pane: &Pane, comment: &DocumentComment, names: bool) -> El {
    let ink = if comment.resolved { p.ink3.c() } else { p.ink.c() };
    let quote = if comment.quote.is_empty() { "The whole document" } else { &comment.quote };
    let author = comment.author.as_ref().map(|author| author.name.as_str());
    let replies = comment.replies.iter().map(|reply| {
        let by = match (reply.by, &reply.author) {
            (ReactionBy::Agent, _) => "Agent",
            (_, Some(author)) => author.name.as_str(),
            _ => "You",
        };
        said(p, Some(by), &reply.text, ink).mt(10.0)
    });
    let small = |text: &str, key: &str| {
        let button = quiet_button(p, text).h(28.0).px(8.0).key(format!("doc-{key}-{}", comment.id));
        if pane.busy { button.opacity(0.45) } else { button }
    };
    let (answered, turned, deleted) = (comment.id.clone(), comment.id.clone(), comment.id.clone());
    let resolved = !comment.resolved;
    let foot = row()
        .w_full()
        .mt(4.0)
        .items_center()
        .children((comment.waiting && !comment.resolved).then(|| label("Not sent yet", META, p.ink3.c())))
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
                .hover_fill(p.sunken.c())
                .child(icon(&icons::TRASH, 14.0, p.ink3.c()))
                .help("Delete")
                .key(format!("doc-delete-{}", comment.id))
                .on_press(move |s: &mut State| document::delete(s, deleted.clone())),
        );
    let answers = pane.writing.as_ref().is_some_and(|(about, _)| *about == About::Comment(comment.id.clone()));
    frame(p)
        .key(format!("doc-card-{}", comment.id))
        .children(names.then(|| label(quote, META, p.ink3.c()).truncate().w_full().mb(4.0)))
        .child(said(p, author, &comment.text, ink))
        .children(replies)
        .child(if answers { field_of(p, pane).mt(10.0) } else { foot })
}

/// The box for a new comment (`composer`).
fn composer(_: &State, p: &Palette, pane: &Pane) -> El {
    frame(p).key("doc-composer").child(field_of(p, pane))
}

fn field_of(p: &Palette, pane: &Pane) -> El {
    let Some((about, text)) = &pane.writing else { return el() };
    let (hint, name) = match about {
        About::Part(..) => ("What should change here?", "Comment"),
        About::Whole => ("Comment on the whole document", "Comment"),
        About::Comment(_) => ("Reply", "Reply"),
    };
    let input = text_input(text, sans(14.0, 21.0, 400.0))
        .key("doc-comment")
        .label(name)
        .w_full()
        .min_h(42.0)
        .max_len(document::TEXT_LIMIT)
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
        .on_edit(document::typed)
        .on_key_preview(|s: &mut State, ev, _: &mut Tx| {
            let adds = ev.key == Key::Enter && ev.mods.cmd;
            if adds {
                document::submit(s);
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
        .child(quiet_button(p, "Cancel").h(30.0).key("doc-cancel").on_press(document::stop_writing))
        .child(if ready { add.on_press(document::submit) } else { add.opacity(0.45) });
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
        .child(label(count_of(open), sans(13.0, 16.0, 500.0), p.ink2.c()))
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

/* ---------- The edit ---------- */

/// `.doc-bar`: what a save does now, and the ways out of the edit.
fn edit_bar(p: &Palette, pane: &Pane, edit: &Edit, view: &ArtifactView) -> El {
    let changed = edit.is_changed(document::text_of(view).unwrap_or_default());
    let behind = edit.is_behind(view) && changed;
    let (says, drop, save) = match (behind, changed) {
        (true, _) => ("There is a newer version. Yours is not saved yet.", "Use the newest", "Save mine over it"),
        (_, true) => ("Your changes are not saved yet.", "Discard", "Save"),
        _ => ("You edit the Markdown of this document.", "Cancel", "Save"),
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
        .child(label(says, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap().grow(1.0).flex_basis(0.0).min_w(0.0))
        .child(quiet_button(p, drop).h(30.0).key("doc-discard").on_press(document::stop_editing))
        .child(if pane.busy || !changed { save.opacity(0.45) } else { save.on_press(document::save) })
}

fn field(p: &Palette, edit: &Edit) -> El {
    let input = text_input(&edit.text, mono(tokens::TYPE_CODE, 21.25, 400.0))
        .key("doc-markdown")
        .label("Markdown of the document")
        .w_full()
        .min_h(400.0)
        .color(p.prose.c())
        .on_edit(document::edited)
        .on_key_preview(|s: &mut State, ev, _: &mut Tx| {
            let saves = ev.key == Key::Command('s');
            if saves {
                document::save(s);
            }
            saves
        });
    col()
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().padding(24.0).child(input))
}
