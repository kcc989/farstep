//! The review pane (`Review.ts`): the diff of a thread's change, with comments on its lines.

use super::parts::Words as _;
use rune::{El, Key, ScrollSpec, Span, TextEdit, Tx, col, el, rich, row, text_input};

use super::general::select_box;
use super::parts::{TEXT_BOX, button, comment_card, hide_button, icon, label, quiet_button, segmented, spinner};
use super::prose::{color_of, written_words};
use super::reviews::severity_word;
use crate::app::State;
use crate::beside::on_side;
use crate::code::{language_of_path, pieces};
use crate::find;
use crate::generated::contract::{
    BranchDiff, DiffFile, DiffFileStatus, DiffScope, Finding, ReviewComment, ThreadChange,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::review::{self, MAX_TEXT, Pane, Place, Row, RowKind, Shown};
use crate::select::Options;
use crate::theme::{mono, sans};

/// `--text-meta` in the pane.
const META: rune::tok::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);
const CODE: rune::tok::TextStyle = mono(tokens::TYPE_CODE, 21.0, 400.0);
const LINE: f32 = 21.0;

/// The pane's width in the `room` that it shares with the chat; all of it where there is no
/// space for both.
pub fn width(room: f32, narrow: bool) -> f32 {
    if narrow { room } else { (room * 0.58).min(900.0).round() }
}

fn hint(text: &str, p: &Palette) -> El {
    label(text, META, p.ink3.c())
}

/// `.review-counts`.
fn counts(p: &Palette, additions: f64, deletions: f64) -> El {
    let style = mono(tokens::TYPE_META, 16.0, 400.0);
    row().gap(6.0).child(label(format!("+{additions}"), style, p.diff_add_ink.c())).child(label(
        format!("−{deletions}"),
        style,
        p.diff_del_ink.c(),
    ))
}

/// The gray over the line under the pointer. The color of an added or removed line stays under it.
fn shade(p: &Palette) -> El {
    el().fill(p.ink.c().alpha(0.06)).pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
}

/// `.review-comment` and `.review-compose`.
fn card(p: &Palette) -> El {
    comment_card(p).gap(8.0)
}

/// `hint` on a comment.
fn comment_hint(text: &str, p: &Palette) -> El {
    label(text, META, p.comment_ink.c())
}

/// `.review-thread`: what stands under a line. It stays in view when the code goes sideways.
fn under(at: f32, content: impl IntoIterator<Item = El>) -> El {
    col().w(at).pt(8.0).pr(12.0).pb(10.0).pl(52.0).sticky_left(0.0).children(content)
}

fn found_card(p: &Palette, agent: &str, finding: &Finding) -> El {
    let (word, ink) = severity_word(finding.severity, p);
    card(p)
        .mb(8.0)
        .child(
            row()
                .w_full()
                // In a narrow panel the title gets lines of its own.
                .flex_wrap()
                .gap(8.0)
                .items_center()
                .child(el().min_w(48.0).child(label(word, sans(tokens::TYPE_MICRO, 16.5, 600.0), ink)))
                .child(label(&finding.title, sans(13.0, 18.2, 500.0), p.ink.c()).wraps().min_w(0.0))
                .child(el().grow(1.0))
                .child(comment_hint(agent, p)),
        )
        .child(written_words(&finding.explanation, p, crate::theme::UI, p.ink))
}

fn saved_card(p: &Palette, id: &str, comment: &ReviewComment) -> El {
    let (edited, removed) = (comment.clone(), comment.clone());
    let edit = quiet_button(p, "Edit")
        .hover_fill(p.comment_mark.c())
        .key(format!("review-edit-{id}"))
        .on_press(move |s: &mut State, tx: &mut Tx| review::edit(s, tx, edited.clone()));
    let remove = quiet_button(p, "Remove")
        .hover_fill(p.comment_mark.c())
        .key(format!("review-remove-{id}"))
        .on_press(move |s: &mut State| review::remove_comment(s, &removed));
    card(p)
        .child(written_words(&comment.text, p, crate::theme::UI, p.ink))
        .child(row().gap(8.0).items_center().child(edit).child(remove))
}

/// `.review-compose`: the box for a comment on one line.
fn comment_box(s: &State, p: &Palette, text: &TextEdit) -> El {
    let right = s.right;
    let input = text_input(text, crate::theme::UI)
        .key(s.at("review-comment"))
        .label("Comment")
        .w_full()
        .min_h(63.0)
        .max_len(MAX_TEXT)
        .placeholder("Tell the agent what to change on this line", p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| {
            let s = s.side(right);
            let open = s.review.as_mut().and_then(|pane| pane.editing.as_mut());
            open.map_or(&mut s.unused_edit, |(_, text)| text)
        })
        .on_key_preview(move |s: &mut State, ev, tx: &mut Tx| {
            let adds = ev.key == Key::Enter && ev.mods.cmd;
            if adds {
                on_side(s, right, review::add_comment);
                tx.blur();
            }
            adds
        });
    let cancel = button(p, "Cancel", false, 32.0).key(s.at("review-cancel")).on_press(|s: &mut State| {
        if let Some(pane) = &mut s.review {
            pane.editing = None;
        }
    });
    let add = button(p, "Add comment", true, 32.0).key(s.at("review-add"));
    let add = if text.text.trim().is_empty() { add.opacity(0.45) } else { add.on_press(review::add_comment) };
    let foot = row().w_full().gap(8.0).items_center().child(comment_hint("⌘ Enter to add", p));
    card(p).role(TEXT_BOX).child(input).child(foot.child(el().grow(1.0)).child(cancel).child(add))
}

/// The code of one line, in the colors of its language.
fn code(p: &Palette, text: &str, language: &str, ink: rune::Color) -> El {
    if text.is_empty() {
        return el().h(LINE);
    }
    let spans = pieces(text, language)
        .into_iter()
        .map(|(range, kind)| Span::new(range.start, range.end).color(color_of(kind, p)))
        .collect();
    rich(text.to_owned(), spans).font(CODE).color(ink)
}

/// What the lines of one file draw with.
struct FileLook<'a> {
    file: &'a DiffFile,
    /// The name of the file in the keys of its controls.
    id: String,
    language: String,
    comments: Vec<&'a ReviewComment>,
    found: Vec<(&'a str, &'a Finding)>,
    editing: Option<&'a (ReviewComment, TextEdit)>,
    /// The lines show with nothing under them.
    hidden: bool,
    /// The width of what stands under a line.
    under: f32,
}

fn line(s: &State, p: &Palette, look: &FileLook<'_>, index: usize, item: &Row) -> Vec<El> {
    let number = |line: Option<u32>| {
        let text = line.map(|line| line.to_string()).unwrap_or_default();
        row().w(44.0).pr(8.0).justify_end().child(label(text, CODE, p.ink3.c()))
    };
    let Some(anchor) = item.anchor() else {
        let head = row().w_full().mt(4.0).h(LINE).pl(88.0).pr(28.0).child(label(&item.text, CODE, p.ink3.c()));
        return vec![head];
    };
    let path = &look.file.path;
    let (sign, fill, ink) = match item.kind {
        RowKind::Add => ("+", Some(p.diff_add.c()), p.ink.c()),
        RowKind::Del => ("−", Some(p.diff_del.c()), p.diff_del_ink.c()),
        RowKind::Context | RowKind::Hunk => ("", None, p.ink.c()),
    };
    let saved = look.comments.iter().find(|comment| review::is_at(comment, path, anchor));
    let editing = look.editing.filter(|(comment, _)| review::is_at(comment, path, anchor));
    let found: Vec<El> = (look.found.iter())
        .filter(|(_, finding)| {
            finding.path == *path && finding.side == anchor.0 && finding.line.0 == f64::from(anchor.1)
        })
        .map(|(agent, finding)| found_card(p, agent, finding))
        .collect();
    let comment = review::comment_on(path, anchor, &item.text);
    let mark = row().size(18.0, 18.0).center().radius(tokens::RADIUS_SMALL).fill(p.ink.c()).child(icon(
        &icons::PLUS_W24,
        12.0,
        p.on_ink.c(),
    ));
    let line = row()
        .key(format!("review-line-{}-{index}", look.id))
        .label("Comment on this line")
        .w_full()
        .h(LINE)
        .pr(6.0)
        .items_center()
        .hover_group()
        .child(shade(p).group_opacity(0.0, 1.0))
        .child(number(item.old))
        .child(number(item.new))
        .child(row().w(22.0).justify_center().child(label(sign, CODE, p.ink3.c())))
        .child(code(p, &item.text, &look.language, ink))
        .child(el().grow(1.0).min_w(8.0))
        .child(mark.group_opacity(0.0, 1.0).sticky_right(6.0))
        .on_press(move |s: &mut State, tx: &mut Tx| review::edit(s, tx, comment.clone()));
    let mut lines = vec![match fill {
        Some(fill) => line.fill(fill),
        None => line,
    }];
    if look.hidden {
        return lines;
    }
    if !found.is_empty() {
        lines.push(under(look.under, found));
    }
    if let Some((_, text)) = editing {
        lines.push(under(look.under, [comment_box(s, p, text)]));
    } else if let Some(comment) = saved {
        lines.push(under(look.under, [saved_card(p, &format!("{}-{index}", look.id), comment)]));
    }
    lines
}

/// `.review-file`: the head of a file, and its lines unless it is closed.
fn file(s: &State, p: &Palette, pane: &Pane, look: &FileLook<'_>, rows: &[Row]) -> El {
    let file = look.file;
    let closed = pane.is_closed(&file.path, rows.len());
    let name = match &file.previous_path {
        Some(before) => format!("{before} → {}", file.path),
        None => file.path.clone(),
    };
    let status = match file.status {
        DiffFileStatus::Added => Some("Added"),
        DiffFileStatus::Modified => None,
        DiffFileStatus::Removed => Some("Deleted"),
        DiffFileStatus::Renamed => Some("Renamed"),
    };
    let noted = match look.comments.len() {
        0 => None,
        1 => Some("1 comment".to_owned()),
        count => Some(format!("{count} comments")),
    };
    let path = file.path.clone();
    let head = row()
        .key(format!("review-file-{}", look.id))
        .w_full()
        .h(38.0)
        .pr(12.0)
        .pl(10.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .sticky_top(0.0)
        .child(icon(if closed { &icons::CHEVRON_RIGHT_W22 } else { &icons::CHEVRON_DOWN_W22 }, 14.0, p.ink3.c()))
        .child(label(name, mono(tokens::TYPE_CODE, 16.0, 500.0), p.ink.c()).shrink().min_w(0.0).truncate().elide_head())
        .children(status.map(|text| hint(text, p)))
        .children(noted.map(|text| label(text, META, p.comment_ink.c())))
        .child(el().grow(1.0))
        .child(counts(p, file.additions.0, file.deletions.0))
        .on_press(move |s: &mut State| review::toggle_file(s, &path));
    let head = find::mark(s, p, &format!("review-head-{}", look.id), head);
    let empty = |text: &str| row().w_full().pt(10.0).px(14.0).pb(12.0).child(hint(text, p).wraps());
    let body = if closed {
        None
    } else if file.patch.is_none() {
        Some(empty("No text diff: a binary file, a rename with no edits, or a file too large to show."))
    } else if rows.is_empty() {
        Some(empty("No changed lines."))
    } else {
        let lines = || {
            let lines = rows.iter().enumerate().flat_map(|(index, item)| line(s, p, look, index, item));
            row().w_full().pt(4.0).pb(8.0).scroll_x().child(col().grow(1.0).children(lines))
        };
        // Only the file with the open comment box is built again while the person types.
        Some(if look.editing.is_some() {
            find::mark(s, p, &format!("review-rows-{}", look.id), lines())
        } else {
            let comments: Vec<_> =
                look.comments.iter().map(|item| (item.line.0.to_bits(), item.side, &item.text)).collect();
            let found: Vec<_> = look.found.iter().map(|(_, finding)| (&finding.id, &finding.title)).collect();
            let version = (&file.path, &file.patch, p.sheet.rgb, look.under.to_bits(), look.hidden, comments, found);
            let part = format!("review-rows-{}", look.id);
            find::kept(s, part.clone(), version, || find::mark(s, p, &part, lines()))
        })
    };
    col().w_full().radius(tokens::RADIUS_CARD).fill(p.sunken.c()).border(1.0, p.line.c()).child(head).children(body)
}

fn files(s: &State, p: &Palette, pane: &Pane, diff: &BranchDiff, rows: &[Vec<Row>], width: f32) -> El {
    let found = review::found(s, pane);
    let note = diff.truncated.then(|| {
        hint("This diff is large. Only the first files are shown here; the code host has the rest.", p).wraps()
    });
    let files = diff.files.iter().zip(rows).enumerate().map(|(index, (item, rows))| {
        let look = FileLook {
            file: item,
            id: s.at(&index.to_string()),
            language: language_of_path(&item.path),
            comments: pane.comments.iter().filter(|comment| comment.path == item.path).collect(),
            found: found.iter().filter(|(_, finding)| finding.path == item.path).copied().collect(),
            editing: pane.editing.as_ref().filter(|(comment, _)| comment.path == item.path),
            hidden: pane.hidden,
            under: (width - 27.0).min(680.0),
        };
        file(s, p, pane, &look, rows)
    });
    col()
        .key(s.at("review-files"))
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().padding(12.0).gap(10.0).children(note).children(files))
}

/// A button of the pane's head: 32px, with a quiet icon.
fn head_button(p: &Palette, glyph: El) -> El {
    row().size(32.0, 32.0).center().radius(tokens::RADIUS_CONTROL).hover_fill(p.sunken.c()).child(glyph)
}

fn head(s: &State, p: &Palette, pane: &Pane) -> El {
    let diff = if let Shown::Diff(diff, _) = &pane.shown { Some(diff) } else { None };
    let sub = diff.map(|diff| {
        let files = match diff.files.len() {
            1 => "1 file".to_owned(),
            count => format!("{count} files"),
        };
        let text = match pane.scope {
            DiffScope::Turn => format!("Since your last message · {files}"),
            DiffScope::All => format!("{} → {} · {files}", diff.head, diff.base),
        };
        let sum = |count: fn(&DiffFile) -> f64| diff.files.iter().map(count).sum::<f64>();
        row().w_full().gap(8.0).items_center().child(hint(&text, p).shrink().min_w(0.0).truncate()).child(counts(
            p,
            sum(|file| file.additions.0),
            sum(|file| file.deletions.0),
        ))
    });
    let has_comments = diff.is_some() && !(pane.comments.is_empty() && review::found(s, pane).is_empty());
    let refresh = if pane.reading {
        head_button(p, spinner(14.0, p, p.ink2.c()))
    } else {
        head_button(p, icon(&icons::REWIND, 15.0, p.ink3.c())).on_press(review::read)
    };
    let host = diff.and_then(|diff| diff.url.clone()).map(|url| {
        head_button(p, icon(&icons::EXTERNAL, 16.0, p.ink3.c())).help("Open on the code host").on_press(
            move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&url);
            },
        )
    });
    row()
        .w_full()
        .min_h(56.0)
        .py(8.0)
        .pr(10.0)
        .pl(16.0)
        .gap(6.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(icon(&icons::PULL_REQUEST, 16.0, p.ink2.c()))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .pl(4.0)
                .child(label("Review changes", sans(14.0, 21.0, 600.0), p.ink.c()).truncate())
                .children(sub),
        )
        .children(
            has_comments
                .then(|| hide_button(p, 32.0, pane.hidden).key(s.at("review-hide")).on_press(review::toggle_hidden)),
        )
        .child(refresh.key(s.at("review-refresh")).help("Read the diff again"))
        .children(host)
        .child(
            head_button(p, icon(&icons::CLOSE, 16.0, p.ink3.c()))
                .key(s.at("review-close"))
                .help("Close")
                .on_press(review::close),
        )
}

/// Beside the merge button: the agents still hold something against this change (`problemsHint`).
fn problems_hint(problems: usize) -> String {
    match problems {
        1 => "1 serious problem is open. You can still merge.".into(),
        count => format!("{count} serious problems are open. You can still merge."),
    }
}

/// `.review-foot`: comments that lost their line, the note, and Send review.
fn foot(s: &State, p: &Palette, pane: &Pane) -> El {
    let right = s.right;
    let orphans = if pane.hidden { Vec::new() } else { pane.orphans() };
    let lost = match orphans.len() {
        0 => None,
        1 => Some("1 comment is on a line the diff no longer shows. It is still sent.".to_owned()),
        count => Some(format!("{count} comments are on lines the diff no longer shows. They are still sent.")),
    };
    let lost = lost.map(|text| {
        let lines = orphans.into_iter().enumerate().map(|(index, comment)| {
            let removed = comment.clone();
            let at = format!("{}:{}", comment.path, comment.line.0);
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(label(at, mono(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
                .child(
                    label(crate::replies::snippet(&comment.text), META, p.ink.c())
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .child(
                    quiet_button(p, "Remove")
                        .key(s.at(&format!("review-orphan-{index}")))
                        .on_press(move |s: &mut State| review::remove_comment(s, &removed)),
                )
        });
        col()
            .key(s.at("review-orphans"))
            .w_full()
            .max_h(120.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().w_full().gap(4.0).child(hint(&text, p).wraps()).children(lines))
    });
    let note = text_input(&pane.note, crate::theme::UI)
        .key(s.at("review-note"))
        .label("Note for the whole review")
        .w_full()
        .min_h(38.0)
        .max_h(120.0)
        .py(8.0)
        .px(10.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .max_len(MAX_TEXT)
        .placeholder("Add a note for the whole review (optional)", p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| {
            let s = s.side(right);
            s.review.as_mut().map_or(&mut s.unused_edit, |pane| &mut pane.note)
        });
    // Words that are not sent go first: a merge would leave them behind.
    let is_written = pane.sending || pane.is_ready() || pane.editing.is_some();
    let thread = s.data.thread.as_ref().filter(|thread| thread.id == pane.thread_id);
    let mergeable =
        thread.filter(|_| !is_written && pane.place.change.is_none() && matches!(pane.shown, Shown::Diff(..)));
    let merge = mergeable.and_then(|thread| super::merging::queue_button(s, p, thread));
    let problems: usize = s.data.reviews.iter().map(crate::reviews::open_problems).sum();
    let waits = match (&pane.notice, pane.comments.len()) {
        (Some(notice), _) => label(notice, META, p.danger.c()),
        (None, _) if merge.is_some() && problems > 0 => hint(&problems_hint(problems), p),
        (None, 0) if pane.place.change.is_some() => {
            hint("This one has ended. The agent gets your comments as new work.", p)
        }
        (None, 0) => hint("Click a line to comment on it.", p),
        (None, 1) => hint("1 comment waits to be sent.", p),
        (None, count) => hint(&format!("{count} comments wait to be sent."), p),
    };
    let send =
        button(p, if pane.sending { "Sending" } else { "Send review" }, merge.is_none(), 36.0).key(s.at("review-send"));
    let send = if pane.is_ready() { send.on_press(review::send) } else { send.opacity(0.45) };
    col()
        .w_full()
        .pt(10.0)
        .pr(12.0)
        .pb(12.0)
        .pl(16.0)
        .gap(8.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .children(lost)
        .child(note)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(waits.wraps().grow(1.0).flex_basis(0.0).min_w(0.0))
                .child(send)
                .children(merge),
        )
}

/// `.review`.
pub fn view(s: &State, p: &Palette, pane: &Pane, width: f32) -> El {
    let empty = |text: &str| {
        row()
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .padding(24.0)
            .center()
            .child(label(text, crate::theme::UI, p.ink3.c()).wraps())
    };
    let body = match &pane.shown {
        Shown::Reading => empty("Reading the diff"),
        Shown::Failed => {
            super::failed::alone(super::failed::part(p, "The diff did not load", crate::review::try_again))
        }
        Shown::Nothing(problem) => empty(problem.as_deref().unwrap_or("There is no diff yet.")),
        Shown::Diff(diff, _) if diff.files.is_empty() => empty(&match pane.scope {
            DiffScope::Turn => "No changes since your last message.".to_owned(),
            DiffScope::All => format!("No changes on {} against {} yet.", diff.head, diff.base),
        }),
        Shown::Diff(diff, rows) => files(s, p, pane, diff, rows, width),
    };
    let scopes = [(DiffScope::All, "All changes"), (DiffScope::Turn, "Last turn")];
    let thread = s.data.thread.as_ref().filter(|thread| thread.id == pane.thread_id);
    let choices = thread.map(review::choices).filter(|choices| choices.len() > 1);
    let choice = thread.zip(choices).map(|(thread, choices)| {
        let key = review::picked(thread, &pane.place);
        let name =
            choices.iter().find(|choice| choice.key == key).map(|choice| choice.name.clone()).unwrap_or_default();
        select_box(p, &name)
            .key(s.at("review-change"))
            .label("Change to show")
            .max_w(420.0)
            .shrink()
            .min_w(0.0)
            .on_press(pick_change)
    });
    // The last turn worked on the newest change.
    let scopes = pane.place.change.is_none().then(|| segmented(p, &scopes, pane.scope, review::pick_scope));
    let scope = row()
        .w_full()
        .gap(12.0)
        .items_center()
        .justify_between()
        .py(10.0)
        .px(16.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .children(choice)
        .children(scopes);
    let explained = s.data.thread.as_ref().filter(|_| pane.scope == DiffScope::All && pane.place.change.is_none());
    let explained = explained
        .and_then(|thread| super::explain::lines(s, p, thread, pane.place.repository.as_deref(), &s.at("review")));
    let explained = explained.map(|lines| el().w_full().py(10.0).px(16.0).child(lines));
    col()
        .key(s.at("review"))
        .w(width)
        .h_full()
        .fill(p.sheet.c())
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(head(s, p, pane))
        .child(scope)
        .children(explained)
        .child(body)
        .child(foot(s, p, pane))
}

/// Opens the list of the thread's changes under its field.
fn pick_change(s: &mut State, tx: &mut Tx) {
    let Some((thread, pane)) = s.data.thread.as_ref().zip(s.review.as_ref()) else { return };
    let choices = review::choices(thread);
    let rows = choices.iter().map(|choice| (choice.key.clone(), choice.name.clone()));
    let options = Options::new(rows, review::picked(thread, &pane.place));
    let anchor = s.at("review-change");
    crate::select::open(s, tx, anchor, options, move |s: &mut State, key| {
        if let Some(choice) = choices.into_iter().find(|choice| choice.key == key) {
            review::open(s, choice.place);
        }
    });
}

/// A press that opens the diff of one of the thread's changes.
pub fn opens(element: El, s: &State, thread: &crate::generated::contract::ThreadSummary, place: Place) -> El {
    let home = crate::app::thread_on_show(s).as_ref() == Some(&thread.id);
    let (right, project_id, id) = (s.right, thread.project_id.clone(), thread.id.clone());
    element.help("Read the diff and comment on lines").on_press(move |s: &mut State| {
        if home {
            review::open(s, place.clone());
        } else {
            // Beside a reviewer's chat: the comments go to the thread that made the change,
            // so its chat comes with them.
            crate::beside::step_to_changes(s, right, project_id.clone(), id.clone(), place.clone());
        }
    })
}

/// The button of a thread with a branch and no change yet, in its panel.
pub fn opener_of_branch(s: &State, p: &Palette, thread: &crate::generated::contract::ThreadSummary) -> Option<El> {
    let button = || button(p, "Review changes", false, 36.0).key("review-open").grow(1.0);
    review::can_open(s, thread).then(|| opens(button(), s, thread, Place::default()))
}

/// "Review changes" beside the files of a change. `repository`: one of several that the thread changed.
pub fn opener_of(
    s: &State,
    p: &Palette,
    thread: &crate::generated::contract::ThreadSummary,
    repository: Option<&str>,
) -> El {
    let key = repository.map_or_else(|| "review-open".to_owned(), |name| format!("review-open-{name}"));
    let place = Place::of(repository.map(str::to_owned));
    opens(button(p, "Review changes", false, 32.0).key(key), s, thread, place)
}

/// The button on the card of a change that newer work replaced.
pub fn opener_of_earlier(
    s: &State,
    p: &Palette,
    thread: &crate::generated::contract::ThreadSummary,
    change: &ThreadChange,
) -> Option<El> {
    let key = crate::changes::key(change);
    let place = Place { repository: Some(change.repository.clone()), change: Some(key.clone()) };
    (!key.is_empty()).then(|| {
        let button = button(p, "View changes", false, 36.0).key(format!("review-open-{key}"));
        let button = opens(button, s, thread, place);
        row().w_full().child(button.help("Read the diff of this one"))
    })
}
