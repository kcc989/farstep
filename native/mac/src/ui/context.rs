//! The Context tab of the project chat (`ContextPanel.ts`), beside the chat in place of the
//! threads: instructions, repositories, pinned files, all files, and an open file (`FileView.ts`).

use std::path::PathBuf;

use rune::{El, ScrollSpec, TextEdit, Tx, col, el, row, text_input};

use super::parts::{button, icon, label, link, quiet_button, spinner};
use super::prose::prose_sized;
use crate::app::{Route, State, ago};
use crate::context::{self, Entry, Kind, Panel, Sort};
use crate::generated::contract::{ProjectFile, Repository};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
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

/// "Markdown", "Image", "PDF", "TS file" (`kindOf`).
fn type_of(file: &ProjectFile) -> String {
    let extension = file.path.rsplit_once('.').map(|(_, ext)| ext.to_lowercase()).unwrap_or_default();
    if extension == "md" || extension == "markdown" {
        "Markdown".into()
    } else if file.content_type.starts_with("image/") {
        "Image".into()
    } else if file.content_type == "application/pdf" {
        "PDF".into()
    } else if extension.is_empty() {
        "File".into()
    } else {
        format!("{} file", extension.to_uppercase())
    }
}

/// The width the panel's contents have.
const INNER: f32 = tokens::RAIL_WIDTH - 1.0 - 2.0 * PAD;
const PAD: f32 = 20.0;

pub fn panel(s: &State, p: &Palette) -> El {
    let now = &s.context;
    let body = match context::open_file(now) {
        Some(file) => file_view(s, p, file),
        None => listing(s, p),
    };
    let mut out = col()
        .w(tokens::RAIL_WIDTH)
        .h_full()
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(head(p, now))
        .child(
            col()
                // Each folder and file has its own place in the scroll.
                .key(format!("ctx-scroll-{}-{}", now.folder, now.file.as_deref().unwrap_or_default()))
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .px(PAD)
                .pt(6.0)
                .pb(16.0)
                .gap(16.0)
                .scroll(ScrollSpec { stick_bottom: false })
                .children(now.notice.as_ref().map(|text| label(text, sans(13.0, 19.5, 400.0), p.danger.c()).wrap()))
                .children(body),
        );
    if let Some(storage) = now.storage.as_ref().filter(|_| context::open_file(now).is_none()) {
        out = out.child(storage_meter(p, storage.used_bytes.0, storage.quota_bytes.0));
    }
    out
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
        let text = if index == first && first > 0 { "… /" } else { "/" };
        crumbs = crumbs.child(label(text, style, p.ink3.c())).child(crumb(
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
            sans(12.0, 18.0, 400.0),
            p.ink3.c(),
        ))
    });
    row()
        .w_full()
        .pt(12.0)
        .pb(6.0)
        .pl(PAD)
        .pr(PAD - 5.0)
        .gap(6.0)
        .items_center()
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
    let button = if now.confirm.as_deref() == Some(path) {
        row().h(28.0).px(8.0).center().radius(tokens::RADIUS_CONTROL).fill(p.bubble.c()).child(label(
            "Delete",
            sans(12.0, 18.0, 500.0),
            p.danger.c(),
        ))
    } else {
        small_button(p, &icons::TRASH, 14.0, false, "Delete")
    };
    let of = path.to_owned();
    button.key(format!("ctx-delete-{place}-{path}")).on_press(move |s: &mut State| context::delete(s, of.clone()))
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
    label(text, sans(13.0, 19.5, 400.0), p.ink3.c()).wrap()
}

/// A field of the panel's forms.
fn field(p: &Palette, text: &TextEdit, key: &'static str, name: &str, hint: &str, height: f32, code: bool) -> El {
    text_input(text, if code { mono(12.5, 20.0, 400.0) } else { sans(13.0, 19.5, 400.0) })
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
                    "Tell Claude how to work in this project.",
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
    let shown = if empty { "Tell Claude how to work in this project." } else { text };
    let current = text.to_owned();
    card(p)
        .key("ctx-instructions-card")
        .child(card_title(p, "Instructions"))
        .child(label(shown, sans(13.0, 19.5, 400.0), if empty { p.ink3.c() } else { p.ink2.c() }).wrap().max_lines(4))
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
        let slug = label(&repo.slug, mono(12.5, 17.0, 400.0), p.ink.c());
        row()
            .key(repo.slug.clone())
            .w_full()
            .min_h(30.0)
            .gap(8.0)
            .items_center()
            .child(slug.grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
            .child(label(&repo.default_branch, sans(12.0, 18.0, 400.0), p.ink3.c()))
    })))
}

/// The Pinned drop zone: dashed, with the pinned files listed in it.
fn pinned(p: &Palette, files: &[ProjectFile]) -> El {
    let pins: Vec<&ProjectFile> = files.iter().filter(|file| file.pinned).collect();
    let zone = col()
        .w_full()
        .padding(10.0)
        .radius(tokens::RADIUS_CARD)
        .border(1.0, p.ink3.c())
        .border_layout()
        .border_dash(3.0, 3.0)
        .on_drop_files(|s: &mut State, paths: &[PathBuf], _: &mut Tx| context::upload(s, paths, true));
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
    col().w_full().gap(8.0).child(label("Pinned", sans(12.5, 18.75, 500.0), p.ink3.c())).child(zone)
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
        out.extend([instructions_card(s, p), repos_card(s, p), pinned(p, files)]);
    }
    let entries = if searching {
        context::matching(files, &now.folder, query, now.sort)
    } else {
        context::entries_in(files, &now.folder, now.sort)
    };
    let small = sans(12.0, 18.0, 400.0);
    let columns = row()
        .w_full()
        .py(6.0)
        .justify_between()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(label(if now.sort == Sort::Name { "Name ↓" } else { "Name" }, small, p.ink3.c()))
        .child(label(
            match now.sort {
                Sort::Edited => "Edited ↓",
                Sort::Name => "Edited",
                Sort::Size => "Edited, by size",
            },
            small,
            p.ink3.c(),
        ));
    let list = if now.storage.is_none() {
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
        col().w_full().children(entries.iter().map(|entry| entry_row(p, now, entry, s.now, searching)))
    };
    out.push(
        col()
            .key("ctx-files")
            .w_full()
            .grow(1.0)
            .min_h(140.0)
            .child(columns)
            .child(list)
            .on_drop_files(|s: &mut State, paths: &[PathBuf], _: &mut Tx| context::upload(s, paths, false)),
    );
    out
}

/// A folder or a file. `searching` shows the folder a found file is in.
fn entry_row(p: &Palette, now: &Panel, entry: &Entry<'_>, at: f64, searching: bool) -> El {
    let small = sans(12.0, 18.0, 400.0);
    let (glyph, ink, path, meta) = match entry {
        Entry::Folder { path, count, .. } => {
            let files = if *count == 1 { "1 file".to_owned() } else { format!("{count} files") };
            (&icons::FOLDER, p.signal.c(), path.as_str(), format!("Folder · {files}"))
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
        .child(el().w(24.0).h(32.0).center().child(icon(glyph, 20.0, ink)))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(1.0)
                .child(label(entry.name(), sans(13.5, 20.25, 500.0), p.ink.c()).truncate())
                .child(label(meta, small, p.ink3.c()).truncate()),
        )
        .child(label(ago(entry.updated_at(), at), small, p.ink3.c()))
        .on_press(
            move |s: &mut State| {
                if folder { context::open_folder(s, of.clone()) } else { context::open(s, of.clone()) }
            },
        );
    let actions = match entry {
        Entry::Folder { path, .. } => delete_button(p, now, path, "row"),
        Entry::File { file, .. } => file_actions(p, now, file, "row"),
    };
    let rest = if now.confirm.as_deref() == Some(path) { 1.0 } else { 0.0 };
    let actions = row().h(28.0).pl(8.0).fill(p.sheet.c()).child(actions).group_opacity(rest, 1.0).pin(
        Some(16.0),
        Some(0.0),
        None,
        None,
    );
    col()
        .key(format!("ctx-row-{path}"))
        .w_full()
        .hover_group()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(open)
        .child(actions)
}

/// The open file: Markdown, text or an image. Text can be edited.
fn file_view(s: &State, p: &Palette, file: &ProjectFile) -> Vec<El> {
    let now = &s.context;
    if let Some(draft) = &now.draft {
        return vec![
            field(p, draft, "ctx-draft", "Text of the file", "", 320.0, true)
                .on_edit(|s: &mut State| s.context.draft.as_mut().unwrap_or(&mut s.unused_edit)),
            save_row(p, "ctx-draft", now.busy.is_some(), |s| s.context.draft = None, context::save_draft),
        ];
    }
    let kind = context::kind_of(file);
    let text = now.text.as_ref().filter(|(path, ..)| *path == file.path).map(|(.., text)| text);
    let about = format!("{} · {} · edited {}", type_of(file), format_bytes(file.size.0), ago(file.updated_at.0, s.now));
    let mut meta = row()
        .w_full()
        .min_h(28.0)
        .items_center()
        .child(label(about, sans(12.0, 18.0, 400.0), p.ink3.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate());
    if let Some(Ok(text)) = text.filter(|_| matches!(kind, Kind::Markdown | Kind::Text)) {
        let text = text.clone();
        meta = meta.child(quiet_button(p, "Edit").key("ctx-edit").on_press(move |s: &mut State, tx: &mut Tx| {
            s.context.draft = Some(TextEdit::new(text.clone()));
            tx.focus("ctx-draft", false);
        }));
    }
    let body = match (kind, text) {
        (Kind::Other, _) => note(p, "This file has no preview here. Download it to open it. Agents can still use it."),
        (Kind::Image, _) => match s.thumbs.get(&context::image_key(file)) {
            Some(image) => el()
                .size(INNER, INNER)
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .clip_rounded(tokens::RADIUS_CONTROL)
                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
            None => note(p, "Loading the file"),
        },
        (_, None) => note(p, "Loading the file"),
        (_, Some(Err(()))) => note(p, "The file could not be loaded."),
        (_, Some(Ok(text))) if text.trim().is_empty() => note(p, "This file is empty."),
        (Kind::Markdown, Some(Ok(text))) => prose_sized(text, p, 14.0),
        (_, Some(Ok(text))) => super::prose::code(text, context::name_of(&file.path), p),
    };
    vec![meta, body]
}

/// `.ctx-storage`: what is left of the project's quota, and a 96px meter.
fn storage_meter(p: &Palette, used: f64, quota: f64) -> El {
    let share = if quota == 0.0 { 0.0 } else { (used / quota).min(1.0) };
    let fill = (share * 100.0).max(if used > 0.0 { 2.0 } else { 0.0 }) as f32 / 100.0 * 96.0;
    row()
        .w_full()
        .py(14.0)
        .px(PAD)
        .gap(8.0)
        .items_center()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(label("Project storage", sans(13.0, 19.5, 500.0), p.ink.c()))
        .child(
            label(format!("{} left", format_bytes((quota - used).max(0.0))), sans(13.0, 19.5, 400.0), p.ink3.c())
                .grow(1.0),
        )
        .child(
            el().w(96.0).h(4.0).radius(999.0).fill(p.line.c()).child(el().w(fill).h(4.0).radius(999.0).fill(p.ink.c())),
        )
}
