//! The Context tab of the project chat (`ContextPanel.ts`), beside the chat in place of the
//! threads: instructions, repositories, pinned files, all files, and an open file (`FileView.ts`).

use super::parts::Words as _;
use std::path::PathBuf;

use rune::{El, ScrollSpec, TextEdit, Tx, col, el, row, text_input};

use super::parts::{button, icon, label, link, quiet_button, spinner};
use super::prose::prose_sized;
use crate::app::{Route, State, ago};
use crate::context::{self, Entry, Kind, Panel, Sort, Zone};
use crate::files::MAX_FILE_BYTES;
use crate::generated::contract::{ArtifactFormat, ArtifactSummary, ProjectFile, ProjectStorage, Repository};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::pictures::{self, Full, ROW};
use crate::theme::{mono, sans};

/// "820 bytes", "12 KB", "1.4 MB", "53.7 GB" (`formatBytes`).
pub fn format_bytes(bytes: f64) -> String {
    const UNITS: [&str; 5] = ["bytes", "KB", "MB", "GB", "TB"];
    let (mut value, mut unit) = (bytes, 0);
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    let shown = if unit == 0 || value >= 100.0 { value.round() } else { (value * 10.0).round() / 10.0 };
    format!("{shown} {}", UNITS[unit])
}

/// "Markdown", "PNG", "TS" (`kindOf`).
fn type_of(file: &ProjectFile) -> String {
    let extension = file.path.rsplit_once('.').map(|(_, ext)| ext.to_lowercase()).unwrap_or_default();
    match extension.as_str() {
        "md" | "markdown" => "Markdown".into(),
        "" => "File".into(),
        other => other.to_uppercase(),
    }
}

/// "6h ago", "now" (`agoText`).
fn ago_text(at: f64, now: f64) -> String {
    let text = ago(at, now);
    if text == "now" { text } else { format!("{text} ago") }
}

const PAD: f32 = 20.0;
/// The Edited column.
const TIME: f32 = 92.0;

pub fn panel(s: &State, p: &Palette, width: f32) -> El {
    let now = &s.context;
    let out =
        col().w(width).h_full().border_sides([0.0, 0.0, 0.0, 1.0], p.line.c()).border_layout().child(head(p, now));
    if let Some((screen, file)) = crate::screen::of_context(s) {
        let notice = now.notice.as_ref().map(|text| label(text, sans(13.0, 19.5, 400.0), p.danger.c()).wraps());
        let about = col().w_full().px(PAD).pt(16.0).pb(8.0).gap(8.0).children(notice).child(about(s, p, file));
        return out.child(about).child(super::screen::view(p, screen, s.screen.as_deref()));
    }
    let body = match context::open_file(now) {
        Some(file) => file_view(s, p, file, width - 1.0 - 2.0 * PAD),
        None => listing(s, p),
    };
    let mut out = out.child(
        col()
            // Each folder and file has its own place in the scroll.
            .key(format!("ctx-scroll-{}-{}", now.folder, now.file.as_deref().unwrap_or_default()))
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .px(PAD)
            .pt(16.0)
            .pb(16.0)
            .gap(16.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .children(now.notice.as_ref().map(|text| label(text, sans(13.0, 19.5, 400.0), p.danger.c()).wraps()))
            .children(body),
    );
    if let Some(storage) = now.storage.as_ref().filter(|_| context::open_file(now).is_none()) {
        out = out.child(storage_box(p, now, storage));
    }
    out
}

/// Files dropped anywhere on `panel`, the side panel while Context is on show, go to the project and
/// not to the message of the chat around it.
pub fn takes_files(s: &State, p: &Palette, panel: El) -> El {
    panel
        .on_drop_files(|s: &mut State, paths: &[PathBuf], _: &mut Tx| context::upload(s, paths, false))
        .on_drop_hover(|s: &mut State, over, _| context::dragged(s, Zone::All, over))
        .children(drop_hint(s, p))
}

/// `.ctx-drop-hint`: the line around the panel. The panel stays clear, because Pinned takes files too.
fn drop_hint(s: &State, p: &Palette) -> Option<El> {
    let over = s.context.over == Some(Zone::All);
    if !over && !s.files_near {
        return None;
    }
    let hint = row()
        .pin(Some(6.0), Some(6.0), Some(6.0), Some(6.0))
        .pb(16.0)
        .items_end()
        .justify_center()
        .radius(tokens::RADIUS_CARD)
        .inert();
    Some(if over {
        hint.border(2.0, p.ink.c()).child(
            row()
                .h(36.0)
                .px(14.0)
                .gap(8.0)
                .center()
                .radius(tokens::RADIUS_PILL)
                .fill(p.ink.c())
                .child(icon(&icons::PLUS_W2, 16.0, p.on_ink.c()))
                .child(label("Drop to add to the project", sans(14.0, 16.0, 500.0), p.on_ink.c())),
        )
    } else {
        hint.border(2.0, p.ink3.c()).border_dash(6.0, 5.0)
    })
}

/// `.icon-button.ctx-small`: a 28px square around a small icon.
fn small_button(p: &Palette, glyph: &'static rune::Icon, size: f32, on: bool, help: &str) -> El {
    el().size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.bubble.c())
        .child(icon(glyph, size, if on { p.ink.c() } else { p.ink3.c() }))
        .help(help)
}

/// The path to what is open, and what can be done here.
fn head(p: &Palette, now: &Panel) -> El {
    let file = context::open_file(now);
    let path = file.map_or(now.folder.as_str(), |file| file.path.as_str());
    let parts: Vec<&str> = if path.is_empty() { Vec::new() } else { path.split('/').collect() };
    let style = sans(14.0, 21.0, 500.0);
    let crumb = |text: &str, key: String, to: String, last: bool| {
        let crumb = label(text, style, if last { p.ink.c() } else { p.ink3.c() });
        if last {
            crumb.shrink().min_w(0.0).truncate()
        } else {
            crumb.key(key).on_press(move |s: &mut State| context::open_folder(s, to.clone()))
        }
    };
    let mut crumbs = row().grow(1.0).flex_basis(0.0).min_w(0.0).gap(4.0).items_center().child(crumb(
        "All files",
        "ctx-crumb".into(),
        String::new(),
        parts.is_empty(),
    ));
    // A deep path keeps its last two parts: the rest would push the name out.
    let first = parts.len().saturating_sub(2);
    for (index, name) in parts.iter().enumerate().skip(first) {
        let skipped = (index == first && first > 0).then(|| label("…", style, p.ink3.c()));
        crumbs = crumbs.child(icon(&icons::CHEVRON_RIGHT, 13.0, p.ink3.c())).children(skipped).child(crumb(
            name,
            format!("ctx-crumb-{index}"),
            parts[..=index].join("/"),
            index + 1 == parts.len(),
        ));
    }
    let tools = match file {
        Some(file) => file_actions(p, now, file, "head"),
        None => row()
            .gap(4.0)
            .child(small_button(p, &icons::PLUS, 17.0, false, "Add files").key("ctx-add").on_press(context::add_menu))
            .child(
                small_button(p, &icons::SEARCH, 16.0, now.query.is_some(), "Search files")
                    .key("ctx-find")
                    .on_press(context::toggle_search),
            )
            .child(
                small_button(p, &icons::SORT, 17.0, now.sort != Sort::Edited, "Sort files")
                    .key("ctx-sort")
                    .on_press(context::sort_menu),
            ),
    };
    let busy = now.busy.map(|text| {
        row().gap(6.0).items_center().child(spinner(13.0, p, p.ink2.c())).child(label(
            text,
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        ))
    });
    row()
        .w_full()
        .h(48.0)
        .pl(PAD)
        .pr(PAD - 5.0)
        .gap(6.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(crumbs)
        .children(busy)
        .child(tools)
}

/// Pin, download and delete, for the open file and for a row.
fn file_actions(p: &Palette, now: &Panel, file: &ProjectFile, place: &str) -> El {
    let (path, copy) = (file.path.clone(), file.path.clone());
    let pinned = file.pinned;
    row()
        .gap(2.0)
        .child(
            small_button(
                p,
                &icons::PIN,
                14.0,
                pinned,
                if pinned { "Unpin" } else { "Pin: agents see it in every message" },
            )
            .key(format!("ctx-pin-{place}-{path}"))
            .on_press(move |s: &mut State| context::pin(s, path.clone(), !pinned)),
        )
        .child(
            small_button(p, &icons::DOWNLOAD, 14.0, false, "Download")
                .key(format!("ctx-save-{place}-{copy}"))
                .on_press(move |s: &mut State, tx: &mut Tx| context::save_copy(s, tx, copy.clone())),
        )
        .child(delete_button(p, now, &file.path, place))
}

/// The first press turns the button into the word, the second deletes.
fn delete_button(p: &Palette, now: &Panel, path: &str, place: &str) -> El {
    let of = path.to_owned();
    delete_look(p, now.confirm.as_deref() == Some(path), 28.0)
        .key(format!("ctx-delete-{place}-{path}"))
        .on_press(move |s: &mut State| context::delete(s, of.clone()))
}

/// A button that asks for a second press before it deletes.
pub fn delete_look(p: &Palette, asking: bool, size: f32) -> El {
    if asking {
        row().h(size).px(8.0).center().radius(tokens::RADIUS_CONTROL).fill(p.bubble.c()).child(label(
            "Delete",
            sans(tokens::TYPE_META, 18.75, 500.0),
            p.danger.c(),
        ))
    } else {
        small_button(p, &icons::TRASH, size / 2.0, false, "Delete").size(size, size)
    }
}

/// `.ctx-row-actions`: what a row can do, at its right end in place of the time. It shows while the
/// pointer is on the row, and while Delete waits for its second press.
fn row_actions(p: &Palette, actions: El, asking: bool) -> El {
    row()
        .h(28.0)
        .min_w(TIME)
        .pl(8.0)
        .justify_end()
        .fill(p.sheet.c())
        .child(actions)
        .group_opacity(if asking { 1.0 } else { 0.0 }, 1.0)
        .pin(None, Some(16.0), Some(0.0), None)
}

/// `.ctx-card`: a sunken box with a hairline.
fn card(p: &Palette) -> El {
    col()
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(6.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .border_layout()
}

fn card_title(p: &Palette, text: &str) -> El {
    label(text, sans(14.0, 21.0, 600.0), p.ink.c())
}

fn note(p: &Palette, text: &str) -> El {
    label(text, sans(13.0, 19.5, 400.0), p.ink3.c()).wraps()
}

/// A field of the panel's forms.
fn field(p: &Palette, text: &TextEdit, key: &'static str, name: &str, hint: &str, height: f32, code: bool) -> El {
    text_input(text, if code { mono(tokens::TYPE_CODE, 20.0, 400.0) } else { sans(13.0, 19.5, 400.0) })
        .key(key)
        .label(name)
        .w_full()
        .min_h(height)
        .py(8.0)
        .px(10.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sheet.c())
        .border(1.0, p.line.c())
        .placeholder(hint, p.ink3.c())
        .color(p.ink.c())
}

/// Cancel and Save under a form.
fn save_row(p: &Palette, key: &str, busy: bool, cancel: fn(&mut State), save: fn(&mut State)) -> El {
    let done = button(p, "Save", true, 32.0).key(format!("{key}-save"));
    row()
        .w_full()
        .gap(6.0)
        .justify_end()
        .items_center()
        .child(quiet_button(p, "Cancel").key(format!("{key}-cancel")).on_press(cancel))
        .child(if busy { done.opacity(0.45) } else { done.on_press(save) })
}

fn instructions_card(s: &State, p: &Palette) -> El {
    if let Some(edit) = &s.context.instructions {
        return card(p)
            .gap(10.0)
            .child(card_title(p, "Instructions"))
            .child(
                field(
                    p,
                    edit,
                    "ctx-instructions",
                    "Project instructions",
                    "Tell your agent how to work in this project.",
                    160.0,
                    false,
                )
                .on_edit(|s: &mut State| s.context.instructions.as_mut().unwrap_or(&mut s.unused_edit)),
            )
            .child(save_row(
                p,
                "ctx-instructions",
                false,
                |s| s.context.instructions = None,
                context::save_instructions,
            ));
    }
    let text = s.data.project.as_ref().map_or("", |project| project.instructions.as_str());
    let empty = text.trim().is_empty();
    let shown = if empty { "Tell your agent how to work in this project." } else { text };
    let current = text.to_owned();
    // `.ctx-doc`: the top of a page that goes on below the edge.
    let page = col()
        .w_full()
        .h(96.0)
        .pt(14.0)
        .px(16.0)
        .gap(4.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .child(card_title(p, "Instructions"))
        .child(label(shown, sans(13.0, 19.5, 400.0), if empty { p.ink3.c() } else { p.ink2.c() }).wraps().max_lines(4));
    let clear = rune::Color { a: 0.0, ..p.raised.c() };
    let fade = el().h(34.0).linear_gradient(1.57, [(0.0, clear), (1.0, p.raised.c())]);
    col()
        .key("ctx-instructions-card")
        .w_full()
        .h(112.0)
        .pt(16.0)
        .px(16.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .clip_rounded(tokens::RADIUS_CARD)
        .child(page)
        .child(fade.pin(None, Some(17.0), Some(0.0), Some(17.0)))
        .on_press(move |s: &mut State, tx: &mut Tx| {
            s.context.instructions = Some(TextEdit::new(current.clone()));
            tx.focus("ctx-instructions", false);
        })
}

/// The repositories; Project settings adds and removes them.
fn repos_card(s: &State, p: &Palette) -> El {
    let repos: &[Repository] = s.data.project.as_ref().map_or(&[], |project| project.repositories.as_slice());
    let settings = Route::ProjectSettings(s.route.project_id().unwrap_or_default().to_owned());
    let change = small_button(p, &icons::PLUS, 15.0, false, "Add or remove repositories");
    let head = row()
        .w_full()
        .mt(-4.0)
        .mb(-4.0)
        .mr(-8.0)
        .justify_between()
        .items_center()
        .child(card_title(p, "Repositories"))
        .child(link(change, settings).key("ctx-repos"));
    let body = card(p).child(head);
    if repos.is_empty() {
        return body.child(note(p, "Add repositories every thread can read."));
    }
    body.child(col().w_full().children(repos.iter().map(|repo| {
        let slug = label(&repo.slug, mono(tokens::TYPE_CODE, 17.0, 400.0), p.ink.c());
        row()
            .key(repo.slug.clone())
            .w_full()
            .min_h(30.0)
            .gap(8.0)
            .items_center()
            .child(slug.grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
            .child(label(&repo.default_branch, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
    })))
}

/// A row of the list on its way to Pinned: the file's path.
struct DraggedFile(String);

/// The Pinned drop zone: dashed, with the pinned files listed in it.
fn pinned(p: &Palette, files: &[ProjectFile], over: bool) -> El {
    let pins: Vec<&ProjectFile> = files.iter().filter(|file| file.pinned).collect();
    let zone = col()
        .key("ctx-pinned-zone")
        .w_full()
        .padding(10.0)
        .radius(tokens::RADIUS_CARD)
        .border(1.0, p.ink3.c())
        .border_layout()
        .border_dash(3.0, 3.0)
        .on_drop_files(|s: &mut State, paths: &[PathBuf], _: &mut Tx| context::upload(s, paths, true))
        .on_drop_hover(|s: &mut State, over, _| context::dragged(s, Zone::Pinned, over))
        .on_payload_drop_as(|s: &mut State, path: &DraggedFile, _, _: &mut Tx| {
            context::pin(s, path.0.clone(), true);
        });
    let zone = if over { zone.fill(p.sunken.c()).border(1.0, p.ink2.c()) } else { zone };
    let zone = if pins.is_empty() {
        zone.min_h(72.0).center().child(note(p, "Drag a file here to pin it"))
    } else {
        zone.children(pins.iter().map(|file| {
            let (open, unpin) = (file.path.clone(), file.path.clone());
            let name = label(&file.path, sans(13.0, 19.5, 400.0), p.ink.c());
            row()
                .key(format!("ctx-pinned-{}", file.path))
                .w_full()
                .h(28.0)
                .gap(8.0)
                .items_center()
                .child(icon(&icons::PIN, 13.0, p.ink2.c()))
                .child(
                    row()
                        .key(format!("ctx-pinned-open-{}", file.path))
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .child(name.shrink().min_w(0.0).truncate())
                        .on_press(move |s: &mut State| context::open(s, open.clone())),
                )
                .child(
                    small_button(p, &icons::CLOSE, 12.0, false, "Unpin")
                        .key(format!("ctx-unpin-{}", file.path))
                        .on_press(move |s: &mut State| context::pin(s, unpin.clone(), false)),
                )
        }))
    };
    col().w_full().gap(8.0).child(label("Pinned", sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c())).child(zone)
}

/// The documents and pages the agents made (`pagesSection`). The chat has a card for each, but a card scrolls away.
fn pages(p: &Palette, pages: &[ArtifactSummary], confirm: Option<&str>, now: f64) -> El {
    let rows = pages.iter().map(|page| {
        let (id, gone) = (page.id.clone(), page.id.clone());
        let asking = confirm == Some(page.id.as_str());
        let is_document = page.format == Some(ArtifactFormat::Markdown);
        let glyph = if is_document { &icons::FILE } else { &icons::ARTIFACT };
        let open = row()
            .key(format!("ctx-page-{id}"))
            .w_full()
            .py(10.0)
            .gap(12.0)
            .items_center()
            .child(el().size(32.0, 40.0).center().child(icon(glyph, 16.0, p.ink2.c())))
            .child(
                label(&page.title, sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink.c())
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0)
                    .truncate(),
            )
            .child(label(ago_text(page.updated_at.0, now), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).w(TIME))
            .on_press(move |s: &mut State| crate::page::show_listed(s, id.clone()));
        let delete = delete_look(p, asking, 28.0)
            .key(format!("ctx-page-delete-{}", page.id))
            .on_press(move |s: &mut State| crate::page::delete(s, gone.clone()));
        let delete = row_actions(p, delete, asking);
        col()
            .w_full()
            .hover_group()
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .border_layout()
            .child(open)
            .child(delete)
    });
    let head = label("Artifacts", sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c());
    col().w_full().child(head).child(col().w_full().children(rows))
}

fn note_form(p: &Palette, now: &Panel, name: &TextEdit, body: &TextEdit) -> El {
    card(p)
        .gap(10.0)
        .child(card_title(p, "New note"))
        .child(
            field(p, name, "ctx-note-name", "File name", "notes/plan.md", 36.0, false)
                .on_edit(|s: &mut State| s.context.note.as_mut().map_or(&mut s.unused_edit, |(name, _)| name)),
        )
        .child(
            field(p, body, "ctx-note-body", "Note text", "", 120.0, false)
                .on_edit(|s: &mut State| s.context.note.as_mut().map_or(&mut s.unused_edit, |(_, body)| body)),
        )
        .child(save_row(p, "ctx-note", now.busy.is_some(), |s| s.context.note = None, context::save_note))
}

fn listing(s: &State, p: &Palette) -> Vec<El> {
    let now = &s.context;
    let files: &[ProjectFile] = now.storage.as_ref().map_or(&[], |storage| storage.files.as_slice());
    let query = now.query.as_ref().map_or("", |query| query.text.trim());
    let searching = !query.is_empty();
    let mut out = Vec::new();
    if let Some(query) = &now.query {
        out.push(
            field(p, query, "ctx-search", "Search files", "Search files", 36.0, false)
                .on_edit(|s: &mut State| s.context.query.as_mut().unwrap_or(&mut s.unused_edit)),
        );
    }
    if let Some((name, body)) = &now.note {
        out.push(note_form(p, now, name, body));
    }
    if now.folder.is_empty() && !searching {
        // The cards show what the project holds, so they wait for it.
        if s.data.project.is_some() {
            out.extend([instructions_card(s, p), repos_card(s, p)]);
        }
        out.push(pinned(p, files, now.over == Some(Zone::Pinned)));
        out.extend((!now.pages.is_empty()).then(|| pages(p, &now.pages, s.page.confirm.as_deref(), s.now)));
    }
    let mut entries = if searching {
        context::matching(files, &now.folder, query, now.sort)
    } else {
        context::entries_in(files, &now.folder, now.sort)
    };
    if now.reversed {
        entries.reverse();
    }
    let columns = row()
        .w_full()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(column_head(p, now, Sort::Name).grow(1.0))
        .child(column_head(p, now, Sort::Edited).w(TIME));
    let list = if now.unread {
        col().w_full().pt(8.0).child(super::failed::part(p, "The files did not load", context::show))
    } else if now.storage.is_none() {
        note(p, "Loading files").mt(8.0)
    } else if entries.is_empty() {
        let text = if searching {
            "No file matches."
        } else if now.folder.is_empty() {
            "No files yet. Drop files here, or press + to add them. Every thread can read them."
        } else {
            "This folder is empty."
        };
        note(p, text).mt(8.0)
    } else {
        col().w_full().children(entries.iter().map(|entry| entry_row(s, p, entry, searching)))
    };
    out.push(col().key("ctx-files").w_full().grow(1.0).min_h(140.0).child(columns).child(list));
    out
}

/// The head of a column: a press orders the list by it, a second press turns the order around.
fn column_head(p: &Palette, now: &Panel, sort: Sort) -> El {
    let on = now.sort == sort;
    let arrow = if !on {
        ""
    } else if now.reversed {
        " ↑"
    } else {
        " ↓"
    };
    let name = if sort == Sort::Name { "Name" } else { "Edited" };
    row()
        .key(format!("ctx-column-{name}"))
        .py(8.0)
        .child(label(
            format!("{name}{arrow}"),
            sans(tokens::TYPE_META, 18.75, 400.0),
            if on { p.ink.c() } else { p.ink3.c() },
        ))
        .on_press(move |s: &mut State| context::sort_by(s, sort))
}

/// `.ctx-thumb`: a small picture of an image file, loaded when its row comes on screen.
fn small_picture(s: &State, p: &Palette, file: &ProjectFile) -> El {
    let tile = el()
        .size(ROW.0, ROW.1)
        .radius(tokens::RADIUS_SMALL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .clip_rounded(6.0);
    let right = s.right;
    match s.pictures.get(&context::small_key(file)) {
        Some(image) => {
            let key = context::small_key(file);
            let view = el().size(ROW.0, ROW.1).pixels_fit(image.pixels(), rune::SurfaceFit::Fill);
            tile.child(view.key("here").on_visible(move |s: &mut State, on, tx| {
                tx.live_only();
                if on {
                    crate::beside::on_side(s, right, |s| pictures::seen(s, &key));
                }
            }))
        }
        None => {
            let file = file.clone();
            tile.child(el().size(ROW.0, ROW.1).key("wait").on_visible(move |s: &mut State, on, tx| {
                tx.live_only();
                if on {
                    crate::beside::on_side(s, right, |s| context::ask_small(s, &file));
                }
            }))
        }
    }
}

/// A folder or a file. `searching` shows the folder a found file is in.
fn entry_row(s: &State, p: &Palette, entry: &Entry<'_>, searching: bool) -> El {
    let now = &s.context;
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let (glyph, ink, path, meta) = match entry {
        Entry::Folder { path, count, .. } => {
            let files = if *count == 1 { "1 file".to_owned() } else { format!("{count} files") };
            (&icons::FOLDER, p.ink2.c(), path.as_str(), format!("Folder · {files}"))
        }
        Entry::File { file, .. } => {
            let parent = file.path.rsplit_once('/').map(|(parent, _)| parent).filter(|_| searching);
            let what = parent.map_or_else(|| type_of(file), str::to_owned);
            let pinned = if file.pinned { " · Pinned" } else { "" };
            let meta = format!("{what} · {}{pinned}", format_bytes(file.size.0));
            (&icons::FILE, p.ink3.c(), file.path.as_str(), meta)
        }
    };
    let (of, folder) = (path.to_owned(), matches!(entry, Entry::Folder { .. }));
    let open = row()
        .key(format!("ctx-open-{path}"))
        .w_full()
        .py(10.0)
        .gap(12.0)
        .items_center()
        .child(match entry {
            Entry::File { file, .. } if context::has_thumb(file) => small_picture(s, p, file),
            _ => el().size(32.0, 40.0).center().child(icon(glyph, 22.0, ink)),
        })
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(1.0)
                .child(label(entry.name(), sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink.c()).truncate())
                .child(label(meta, small, p.ink3.c()).truncate()),
        )
        .child(label(ago_text(entry.updated_at(), s.now), small, p.ink3.c()).w(TIME))
        .on_press(
            move |s: &mut State| {
                if folder { context::open_folder(s, of.clone()) } else { context::open(s, of.clone()) }
            },
        );
    let actions = match entry {
        Entry::Folder { path, .. } => delete_button(p, now, path, "row"),
        Entry::File { file, .. } => file_actions(p, now, file, "row"),
    };
    let actions = row_actions(p, actions, now.confirm.as_deref() == Some(path));
    let open = match entry {
        Entry::File { file, name } => {
            open.drag_payload(DraggedFile(file.path.clone())).drag_preview_label((*name).to_owned())
        }
        Entry::Folder { .. } => open,
    };
    col()
        .key(format!("ctx-row-{path}"))
        .w_full()
        .hover_group()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(open)
        .child(actions)
}

/// The type, the size and the age of the open file.
fn about(s: &State, p: &Palette, file: &ProjectFile) -> El {
    let about =
        format!("{} · {} · edited {}", type_of(file), format_bytes(file.size.0), ago_text(file.updated_at.0, s.now));
    row().w_full().min_h(28.0).items_center().child(
        label(about, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate(),
    )
}

/// The open file: Markdown, text or an image. Text can be edited.
fn file_view(s: &State, p: &Palette, file: &ProjectFile, inner: f32) -> Vec<El> {
    let now = &s.context;
    if let Some(draft) = &now.draft {
        return vec![
            field(p, draft, "ctx-draft", "Text of the file", "", 320.0, true)
                .on_edit(|s: &mut State| s.context.draft.as_mut().unwrap_or(&mut s.unused_edit)),
            save_row(p, "ctx-draft", now.busy.is_some(), |s| s.context.draft = None, context::save_draft),
        ];
    }
    let kind = context::kind_of(&file.path, &file.content_type, file.size.0);
    let text = now.text.as_ref().filter(|(path, ..)| *path == file.path).map(|(.., text)| text);
    let mut meta = about(s, p, file);
    if let Some(Ok(text)) = text.filter(|_| matches!(kind, Kind::Markdown | Kind::Text)) {
        let text = text.clone();
        meta = meta.child(quiet_button(p, "Edit").key("ctx-edit").on_press(move |s: &mut State, tx: &mut Tx| {
            s.context.draft = Some(TextEdit::new(text.clone()));
            tx.focus("ctx-draft", false);
        }));
    }
    let body = match (kind, text) {
        (Kind::Other, _) => note(p, "This file has no preview here. Download it to open it. Agents can still use it."),
        (Kind::Image, _) => match now.picture.as_ref().filter(|(key, _)| *key == context::image_key(file)) {
            Some((_, Some(Ok(Full(image))))) => el()
                .size(inner, inner)
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .clip_rounded(tokens::RADIUS_CONTROL)
                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
                .image_menu(rune::ImageMenu::new(image)),
            Some((_, Some(Err(())))) => note(p, "The file could not be loaded."),
            _ => note(p, "Loading the file"),
        },
        (_, None) => note(p, "Loading the file"),
        (_, Some(Err(()))) => super::failed::part(p, "The file did not load", context::try_file),
        (_, Some(Ok(text))) if text.trim().is_empty() => note(p, "This file is empty."),
        (Kind::Markdown, Some(Ok(text))) => prose_sized(text, p, 14.0),
        (_, Some(Ok(text))) => super::prose::code(text, context::name_of(&file.path), p),
    };
    vec![meta, body]
}

/// `.ctx-storage`: what is left of the project's quota, a 72px meter, and the details.
fn storage_box(p: &Palette, now: &Panel, storage: &ProjectStorage) -> El {
    let (used, quota) = (storage.used_bytes.0, storage.quota_bytes.0);
    let share = if quota == 0.0 { 0.0 } else { (used / quota).min(1.0) };
    let fill = (share * 100.0).max(if used > 0.0 { 2.0 } else { 0.0 }) as f32 / 100.0 * 72.0;
    let line = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(label("Project storage", sans(13.0, 19.5, 500.0), p.ink.c()))
        .child(
            label(format!("{} left", format_bytes((quota - used).max(0.0))), sans(13.0, 19.5, 400.0), p.ink3.c())
                .grow(1.0),
        )
        .child(
            el().w(72.0)
                .h(4.0)
                .radius(tokens::RADIUS_PILL)
                .fill(p.line.c())
                .child(el().w(fill).h(4.0).radius(tokens::RADIUS_PILL).fill(p.ink.c())),
        )
        .child(
            small_button(p, &icons::INFO, 16.0, now.storage_open, "About project storage")
                .key("ctx-storage-about")
                .on_press(|s: &mut State| s.context.storage_open = !s.context.storage_open),
        );
    let about = now.storage_open.then(|| {
        let files = match storage.files.len() {
            1 => "1 file".to_owned(),
            count => format!("{count} files"),
        };
        let (used, quota, most) = (format_bytes(used), format_bytes(quota), format_bytes(MAX_FILE_BYTES as f64));
        let text = format!("{used} of {quota} used by {files}. A file can be up to {most}.");
        label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps()
    });
    col().w_full().px(8.0).pb(8.0).child(
        col()
            .w_full()
            .py(8.0)
            .pl(12.0)
            .pr(8.0)
            .gap(4.0)
            .radius(tokens::RADIUS_CARD)
            .fill(p.sunken.c())
            .child(line)
            .children(about),
    )
}
