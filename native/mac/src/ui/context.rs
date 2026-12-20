//! A project's standing context (`ContextPanel.ts` on the `/p/:id/context` page):
//! instructions, repositories, pinned files, all files and the storage meter.

use rune::{El, col, el, row};

use super::parts::{icon, label};
use crate::app::{State, ago};
use crate::generated::contract::{ProjectFile, Repository};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// An entry of the file list: a folder with its file count, or a file.
enum Entry<'a> {
    Folder { name: String, count: usize, updated_at: f64 },
    File { name: &'a str, file: &'a ProjectFile },
}

impl Entry<'_> {
    fn updated_at(&self) -> f64 {
        match self {
            Entry::Folder { updated_at, .. } => *updated_at,
            Entry::File { file, .. } => file.updated_at.0,
        }
    }
}

/// The folders and files directly inside `folder`, most recently edited first (`entriesIn`).
fn entries_in<'a>(files: &'a [ProjectFile], folder: &str) -> Vec<Entry<'a>> {
    let prefix = if folder.is_empty() { String::new() } else { format!("{folder}/") };
    let mut folders: Vec<Entry<'a>> = Vec::new();
    let mut direct: Vec<Entry<'a>> = Vec::new();
    for file in files {
        let Some(rest) = file.path.strip_prefix(&prefix) else { continue };
        match rest.split_once('/') {
            None => direct.push(Entry::File { name: rest, file }),
            Some((name, _)) => {
                let known =
                    folders.iter_mut().find(|entry| matches!(entry, Entry::Folder { name: n, .. } if n == name));
                match known {
                    Some(Entry::Folder { count, updated_at, .. }) => {
                        *count += 1;
                        *updated_at = updated_at.max(file.updated_at.0);
                    }
                    _ => folders.push(Entry::Folder { name: name.to_owned(), count: 1, updated_at: file.updated_at.0 }),
                }
            }
        }
    }
    folders.extend(direct);
    folders.sort_by(|a, b| b.updated_at().total_cmp(&a.updated_at()));
    folders
}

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
fn kind_of(file: &ProjectFile) -> String {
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

pub fn view(s: &State, p: &Palette) -> El {
    let instructions = s.data.project.as_ref().map(|project| project.instructions.as_str()).unwrap_or("");
    let repos: &[Repository] = s.data.project.as_ref().map(|project| project.repositories.as_slice()).unwrap_or(&[]);
    let files: &[ProjectFile] = s.data.storage.as_ref().map(|storage| storage.files.as_slice()).unwrap_or(&[]);

    let mut ctx = col()
        .w_full()
        .mt(4.0)
        .gap(16.0)
        .child(instructions_card(p, instructions))
        .child(repos_card(p, repos))
        .child(pinned(p, files))
        .child(all_files(s, p, files));
    if let Some(storage) = &s.data.storage {
        ctx = ctx.child(storage_meter(p, storage.used_bytes.0, storage.quota_bytes.0));
    }
    let page = col()
        .w_full()
        .max_w(824.0)
        .pt(48.0)
        .px(32.0)
        .pb(72.0)
        .gap(24.0)
        .child(label("Context", sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c()))
        .child(
            label(
                "Instructions, repositories and files every thread can use at any time.",
                sans(14.0, 21.0, 400.0),
                p.ink3.c(),
            )
            .my(14.0),
        )
        .child(ctx);
    col().w_full().h_full().items_center().child(page)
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

/// `.icon-button.ctx-small`: a 28px square around a small icon.
fn small_button(glyph: &'static rune::Icon, size: f32, p: &Palette) -> El {
    el().size(28.0, 28.0).center().radius(tokens::RADIUS_CONTROL).child(icon(glyph, size, p.ink2.c()))
}

fn instructions_card(p: &Palette, instructions: &str) -> El {
    let empty = instructions.trim().is_empty();
    let text = if empty { "Tell Claude how to work in this project." } else { instructions };
    card(p)
        .child(card_title(p, "Instructions"))
        .child(label(text, sans(13.0, 19.5, 400.0), if empty { p.ink3.c() } else { p.ink2.c() }).wrap())
}

fn repos_card(p: &Palette, repos: &[Repository]) -> El {
    let head = row()
        .w_full()
        .mt(-4.0)
        .mb(-4.0)
        .mr(-8.0)
        .justify_between()
        .items_center()
        .child(card_title(p, "Repositories"))
        .child(small_button(&icons::PLUS, 15.0, p));
    let mut body = card(p).child(head);
    if repos.is_empty() {
        body = body.child(label("Add GitHub repositories every thread can read.", sans(13.0, 19.5, 400.0), p.ink3.c()));
    } else {
        body = body.child(col().w_full().children(repos.iter().map(|repo| {
            row()
                .key(repo.slug.clone())
                .w_full()
                .min_h(30.0)
                .gap(8.0)
                .items_center()
                .child(label(&repo.slug, mono(12.5, 17.0, 400.0), p.ink.c()).grow(1.0).shrink().truncate())
                .child(label(&repo.default_branch, sans(12.0, 18.0, 400.0), p.ink3.c()))
                .child(el().size(28.0, 28.0))
        })));
    }
    body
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
        .border_dash(3.0, 3.0);
    let zone = if pins.is_empty() {
        zone.min_h(72.0).center().child(label("Drag a file here to pin it", sans(13.0, 19.5, 400.0), p.ink3.c()))
    } else {
        zone.children(pins.iter().map(|file| {
            row()
                .key(file.path.clone())
                .h(28.0)
                .gap(8.0)
                .items_center()
                .child(icon(&icons::PIN, 13.0, p.ink2.c()))
                .child(label(&file.path, sans(13.0, 19.5, 400.0), p.ink.c()).grow(1.0).shrink().truncate())
                .child(el().size(28.0, 28.0))
        }))
    };
    col().w_full().gap(8.0).child(label("Pinned", sans(12.5, 18.75, 500.0), p.ink3.c())).child(zone)
}

fn all_files(s: &State, p: &Palette, files: &[ProjectFile]) -> El {
    let small = sans(12.0, 18.0, 400.0);
    let head = row()
        .w_full()
        .h(28.0)
        .gap(2.0)
        .items_center()
        .child(label("All files", sans(14.0, 21.0, 500.0), p.ink.c()).grow(1.0))
        .child(small_button(&icons::PEN, 15.0, p))
        .child(small_button(&icons::PLUS, 16.0, p));
    let columns = row()
        .w_full()
        .py(6.0)
        .justify_between()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(label("Name", small, p.ink3.c()))
        .child(label("Edited ↓", small, p.ink3.c()));
    let entries = entries_in(files, "");
    let list: El = if s.data.storage.is_none() {
        label("Loading files", sans(13.0, 19.5, 400.0), p.ink3.c())
    } else if entries.is_empty() {
        label(
            "No files yet. Drop files here, or press + to upload. Every thread can read them.",
            sans(13.0, 19.5, 400.0),
            p.ink3.c(),
        )
        .wrap()
    } else {
        col().w_full().children(entries.iter().map(|entry| file_row(p, entry, s.now)))
    };
    // `.ctx-files` reaches 8px past the column on each side and keeps a fixed height
    // (it is the drop target for uploads), so the storage meter sits below the fold.
    col()
        .w(824.0 - 64.0 + 16.0)
        .mx(-8.0)
        .min_h(395.0)
        .py(4.0)
        .px(8.0)
        .border(1.0, rune::Color::TRANSPARENT)
        .border_layout()
        .gap(8.0)
        .child(head)
        .child(columns)
        .child(list)
}

fn file_row(p: &Palette, entry: &Entry<'_>, now: f64) -> El {
    let small = sans(12.0, 18.0, 400.0);
    let (glyph, name, meta, key) = match entry {
        Entry::Folder { name, count, .. } => (
            &icons::FOLDER,
            name.as_str(),
            format!("Folder · {}", if *count == 1 { "1 file".to_owned() } else { format!("{count} files") }),
            format!("d:{name}"),
        ),
        Entry::File { name, file } => {
            let pinned = if file.pinned { " · Pinned" } else { "" };
            (
                &icons::FILE,
                *name,
                format!("{} · {}{pinned}", kind_of(file), format_bytes(file.size.0)),
                format!("f:{}", file.path),
            )
        }
    };
    row()
        .key(key)
        .w_full()
        .py(10.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(el().size(32.0, 32.0).center().radius(tokens::RADIUS_BUTTON).fill(p.sunken.c()).child(icon(
            glyph,
            18.0,
            p.ink2.c(),
        )))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(1.0)
                .child(label(name, sans(13.5, 20.25, 500.0), p.ink.c()).truncate())
                .child(label(meta, small, p.ink3.c())),
        )
        .child(label(ago(entry.updated_at(), now), small, p.ink3.c()))
}

/// `.ctx-storage`: what is left of the project's quota, and a 96px meter.
fn storage_meter(p: &Palette, used: f64, quota: f64) -> El {
    let share = if quota == 0.0 { 0.0 } else { (used / quota).min(1.0) };
    let fill = (share * 100.0).max(if used > 0.0 { 2.0 } else { 0.0 }) as f32 / 100.0 * 96.0;
    row()
        .w_full()
        .mt(8.0)
        .py(14.0)
        .gap(8.0)
        .items_center()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .child(label("Project storage", sans(13.0, 19.5, 500.0), p.ink.c()))
        .child(
            label(format!("{} left", format_bytes((quota - used).max(0.0))), sans(13.0, 19.5, 400.0), p.ink3.c())
                .grow(1.0),
        )
        .child(
            el().w(96.0).h(4.0).radius(999.0).fill(p.line.c()).child(el().w(fill).h(4.0).radius(999.0).fill(p.ink.c())),
        )
}
