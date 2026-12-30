//! The card of a message's file over the app (`preview` in `Attachments.ts`).

use super::parts::Words as _;
use rune::{El, ImageMenu, ScrollSpec, SurfaceFit, Tx, col, el, row};

use super::context::format_bytes;
use super::failed;
use super::parts::{button, elevate, icon_button, label};
use crate::app::State;
use crate::context::Kind;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::preview::{Preview, look};
use crate::theme::sans;

const HEAD: f32 = 56.0;
const PAD: f32 = 12.0;

fn note(p: &Palette, text: &str) -> El {
    label(text, sans(14.0, 21.0, 400.0), p.ink3.c()).wraps()
}

/// The name, the size, Download and Close.
fn head(p: &Palette, preview: &Preview) -> El {
    let file = &preview.file;
    let path = file.path.clone();
    let save = preview.local.is_none().then(|| {
        icon_button(p, &icons::DOWNLOAD)
            .help("Download")
            .key("preview-save")
            .on_press(move |s: &mut State, tx: &mut Tx| crate::context::save_copy(s, tx, path.clone()))
    });
    row()
        .w_full()
        .h(HEAD)
        .pl(20.0)
        .pr(PAD)
        .gap(4.0)
        .items_center()
        .child(label(&file.name, sans(14.0, 21.0, 600.0), p.ink.c()).shrink().min_w(0.0).truncate())
        .child(label(format_bytes(file.size.0), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).ml(6.0).grow(1.0))
        .children(save)
        .child(icon_button(p, &icons::CLOSE).help("Close").key("preview-close").on_press(super::layer::close))
}

/// A picture at its own size, or as large as the window has room for.
fn picture_size((across, down): (f32, f32), room: (f32, f32)) -> (f32, f32) {
    let scale = (room.0 / across).min(room.1 / down).min(1.0);
    (across * scale, down * scale)
}

/// `width` and `height` are the window's.
pub fn view(s: &State, p: &Palette, preview: &Preview, width: f32, height: f32) -> El {
    let (most, tall) = (width - 32.0, height - 48.0);
    let card = |wide: f32| {
        elevate(col().w(wide).max_h(tall).radius(tokens::RADIUS_WINDOW).fill(p.sheet.c()), p.e2).child(head(p, preview))
    };
    let pad = |body: El| col().w_full().px(20.0).pb(20.0).gap(14.0).items_start().child(body);

    if preview.kind() == Kind::Image {
        // The small picture of the chat holds the place until the full one is here.
        let full = preview.picture.as_ref().map(|full| &full.0);
        let picture = full.or_else(|| s.pictures.get(&preview.file.path));
        let size = picture.and_then(|image| image.intrinsic_size());
        return match (picture, size) {
            (Some(image), Some([across, down])) => {
                let room = (most - 2.0 * PAD, tall - HEAD - PAD);
                let (across, down) = picture_size((across, down), room);
                let view = el()
                    .size(across, down)
                    .radius(tokens::RADIUS_CONTROL)
                    .clip_rounded(tokens::RADIUS_CONTROL)
                    .pixels_fit(image.pixels(), SurfaceFit::Fit);
                let view = if full.is_some() { view.image_menu(ImageMenu::new(image)) } else { view };
                card((across + 2.0 * PAD).max(360.0_f32.min(most)))
                    .child(row().w_full().justify_center().pb(PAD).child(view))
            }
            _ if preview.failed => {
                card(420.0).child(pad(failed::part(p, "The file did not load", crate::preview::try_again)))
            }
            _ => card(420.0).child(pad(note(p, "Loading the file"))),
        };
    }
    let wide = most.min(860.0);
    if let Some(screen) = crate::screen::of_preview(s, preview) {
        return card(wide).h(tall.min(HEAD + 620.0)).child(super::screen::view(p, screen, s.viewer.as_deref()));
    }
    let body = match (preview.kind(), &preview.text) {
        (Kind::Other, _) => {
            let look = button(p, if preview.busy { "Opening" } else { "Quick Look" }, true, 36.0).key("preview-look");
            let failed = preview.failed.then(|| note(p, "Quick Look could not open the file."));
            let body = pad(note(p, "This type of file has no preview in Farstep. Quick Look on your Mac can show it."));
            return card(420.0).child(body.children(failed).child(look.on_press(look_now)));
        }
        (_, None) if preview.failed => failed::part(p, "The file did not load", crate::preview::try_again),
        (_, None) => note(p, "Loading the file"),
        (_, Some(text)) if text.trim().is_empty() => note(p, "This file is empty."),
        (Kind::Markdown, Some(text)) => super::prose::prose_sized(text, p, 14.0),
        (_, Some(text)) => super::prose::code(text, &preview.file.name, p),
    };
    card(wide).child(
        col()
            .key("preview-scroll")
            .w_full()
            .shrink()
            .min_h(0.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(pad(body.w_full())),
    )
}

fn look_now(s: &mut State, tx: &mut Tx) {
    look(s, tx);
}

#[cfg(test)]
mod tests {
    use super::picture_size;

    #[test]
    fn a_picture_fits_the_window_and_never_grows() {
        assert_eq!(picture_size((200.0, 100.0), (1000.0, 700.0)), (200.0, 100.0));
        assert_eq!(picture_size((4000.0, 1000.0), (1000.0, 700.0)), (1000.0, 250.0));
        assert_eq!(picture_size((1000.0, 4000.0), (1000.0, 800.0)), (200.0, 800.0));
    }
}
