//! The thread's Share or export sheet (`shareSheet` in `ThreadPage.ts`): make, copy, move or
//! turn off the read-only link, or save the thread as Markdown or JSON.

use super::parts::Words as _;
use rune::{El, FileDialogOptions, Tx, col, el, row, text_input};

use super::general::field_box;
use super::parts::{button, elevate, icon, label, quiet_button};
use crate::app::{ShareSheet, State, ago, make_share_link, save_web_url, share_url, unshare};
use crate::export::{self, Detail};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

const ABOUT: &str = "Anyone with the link can read the messages up to now, and the names of the tools used. Tool output, thinking and files stay private.";

#[derive(Clone, Copy)]
pub enum Format {
    Markdown(Detail),
    Json,
}

/// Asks where to save the export, then writes it there.
pub fn save_export(s: &mut State, tx: &mut Tx, format: Format) {
    if s.data.part.older {
        if let Some(sheet) = s.share.as_mut() {
            sheet.notice = Some("Loading older messages".into());
        }
        s.place.export = Some(format);
        crate::place::load_all(s);
        return;
    }
    if let Some(sheet) = s.share.as_mut() {
        sheet.notice = None;
    }
    let title = s.data.thread.as_ref().map(|thread| thread.title.clone()).unwrap_or_default();
    let now = s.now;
    let (name, text) = match format {
        Format::Markdown(detail) => {
            (export::file_name(&title, "md"), export::markdown(&title, now, &s.data.entries, detail))
        }
        Format::Json => (export::file_name(&title, "json"), export::json(&title, now, &s.data.entries)),
    };
    let options = FileDialogOptions { title: "Export".into(), file_name: Some(name), ..FileDialogOptions::default() };
    tx.save_file(options, move |s: &mut State, picked, _| {
        let Ok(Some(path)) = picked else { return };
        let notice = match std::fs::write(&path, text) {
            Ok(()) => {
                format!("Saved {}.", path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
            }
            Err(_) => "Could not save the file.".into(),
        };
        if let Some(sheet) = s.share.as_mut() {
            sheet.notice = Some(notice);
        }
    });
}

fn export_button(p: &Palette, text: &str, key: &str, format: Format) -> El {
    row()
        .h(32.0)
        .px(12.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::DOWNLOAD, 14.0, p.ink2.c()))
        .child(label(text, sans(13.0, 16.0, 500.0), p.ink2.c()))
        .key(key)
        .on_press(move |s: &mut State, tx: &mut Tx| save_export(s, tx, format))
}

/// The link row: the address and Copy link, or a field for the web app's address.
fn link_row(p: &Palette, sheet: &ShareSheet) -> Option<El> {
    let link = sheet.link.as_ref()?;
    Some(match share_url(link) {
        Some(url) => {
            let copy_url = url.clone();
            row()
                .w_full()
                .gap(8.0)
                .child(
                    field_box(p, 38.0)
                        .grow(1.0)
                        .flex_basis(0.0)
                        .min_w(0.0)
                        .items_center()
                        .child(label(url, sans(14.0, 21.0, 400.0), p.ink.c()).truncate()),
                )
                .child(
                    button(p, if sheet.copied { "Copied" } else { "Copy link" }, true, 38.0)
                        .key("share-copy")
                        .on_press(move |s: &mut State, tx: &mut Tx| {
                            tx.copy(copy_url.clone());
                            if let Some(sheet) = s.share.as_mut() {
                                sheet.copied = true;
                            }
                        }),
                )
        }
        None => row()
            .w_full()
            .gap(8.0)
            .child(
                text_input(&sheet.web_url, sans(14.0, 21.0, 400.0))
                    .key("share-web-url")
                    .label("Web app address")
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0)
                    .h(38.0)
                    .px(12.0)
                    .radius(tokens::RADIUS_BUTTON)
                    .fill(p.sunken.c())
                    .border(1.0, p.line.c())
                    .placeholder("Web app address, https://…", p.ink3.c())
                    .color(p.ink.c())
                    .on_edit(|s: &mut State| &mut s.share.get_or_insert_with(ShareSheet::default).web_url)
                    .on_submit(|s: &mut State, _| save_web_url(s)),
            )
            .child(button(p, "Save", true, 38.0).key("share-save-web").on_press(save_web_url)),
    })
}

pub fn sheet(s: &State, p: &Palette) -> Option<El> {
    let sheet = s.share.as_ref()?;
    let title = if sheet.of.is_some() { "Public link" } else { "Share or export" };
    let mut body = col()
        .w(460.0)
        .padding(24.0)
        .gap(12.0)
        .radius(tokens::RADIUS_WINDOW)
        .fill(p.sheet.c())
        .child(label(title, sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0).tracking(-0.42), p.ink.c()).mt(4.0))
        .child(label(ABOUT, sans(14.0, 21.0, 400.0), p.ink2.c()).wraps());
    if sheet.loading {
        body = body.child(label("Loading", sans(14.0, 21.0, 400.0), p.ink3.c()));
    } else if sheet.link.is_none() {
        body = body.child(button(p, "Create link", true, 36.0).w_full().key("share-create").on_press(make_share_link));
    }
    body = body.children(link_row(p, sheet));
    if let (Some(link), false) = (&sheet.link, sheet.loading) {
        let since = ago(link.shared_at.0, s.now);
        let meta = if since == "now" {
            "Shows every message so far.".to_owned()
        } else {
            format!("Shows messages up to {since} ago.")
        };
        body = body.child(
            row()
                .w_full()
                .gap(4.0)
                .items_center()
                .child(label(meta, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).shrink())
                .child(el().grow(1.0))
                .child(quiet_button(p, "Update to now").key("share-update").on_press(make_share_link))
                .child(
                    row()
                        .h(32.0)
                        .px(12.0)
                        .center()
                        .radius(tokens::RADIUS_CONTROL)
                        .hover_fill(p.sunken.c())
                        .child(label("Turn off link", sans(13.0, 16.0, 500.0), p.danger.c()))
                        .key("share-off")
                        .on_press(unshare),
                ),
        );
    }
    let export = sheet.of.is_none().then(|| {
        row()
            .w_full()
            .pt(12.0)
            .gap(4.0)
            .items_center()
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .border_layout()
            .child(label("Export", sans(tokens::TYPE_META, 18.75, 600.0), p.ink2.c()).grow(1.0))
            .child(export_button(p, "Markdown", "export-md", Format::Markdown(Detail::Messages)))
            .child(export_button(p, "Markdown with tools", "export-full", Format::Markdown(Detail::Full)))
            .child(export_button(p, "JSON", "export-json", Format::Json))
    });
    body = body.children(export);
    if let Some(notice) = &sheet.notice {
        body = body.child(label(notice, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps());
    }
    let panel = elevate(body, p.e2).key("share-sheet").modal(true, |s: &mut State| s.share = None);
    Some(col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).center().fill(p.scrim.c()).child(panel))
}
