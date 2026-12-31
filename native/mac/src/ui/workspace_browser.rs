//! The browser of a thread's workspace beside its chat (`BrowserPanel` in `Browser.ts`).

use super::parts::Words as _;
use rune::{Cursor, El, Key, ScrollSpec, SurfaceFit, TextEdit, Tx, col, el, row, text_input};

use super::parts::{TEXT_BOX, button, comment_card, icon, icon_button, label, quiet_button, spinner};
use super::prose::written_words;
use crate::app::State;
use crate::beside::on_side;
use crate::generated::contract::{BrowserComment, BrowserController, BrowserElement};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;
use crate::workspace_browser::{self as browser, MAX_TEXT, Pane, Shot};

const META: rune::tok::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);

fn hint(text: &str, p: &Palette) -> El {
    label(text, META, p.ink3.c())
}

fn head(s: &State, p: &Palette, pane: &Pane) -> El {
    let running = pane.state.as_ref().filter(|state| state.running);
    let title = pane.shot.as_ref().map(|shot| shot.title.as_str()).filter(|title| !title.is_empty());
    let says = match (&pane.state, running) {
        (None, _) => "Connecting",
        (_, None) => "Not running",
        (_, Some(state)) if state.controller == BrowserController::Human => "A person controls the browser",
        _ => "The agent controls the browser",
    };
    let names = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(title.unwrap_or("Browser"), sans(14.0, 20.0, 500.0), p.ink.c()).truncate())
        .child(hint(says, p).truncate());
    let comment = running.map(|_| {
        button(p, if pane.commenting { "Stop commenting" } else { "Comment" }, false, 36.0)
            .key(s.at("browser-comments"))
            .help("Click a part of the page to tell the agent what to change")
            .on_press(browser::toggle_comments)
    });
    row()
        .w_full()
        .py(10.0)
        .pl(16.0)
        .pr(10.0)
        .gap(8.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(icon(&icons::GLOBE, 16.0, p.ink2.c()))
        .child(names)
        .children(comment)
        .child(icon_button(p, &icons::CLOSE).help("Close").key(s.at("browser-close")).on_press(browser::close))
}

/// `.browser-outline`: over the picture, around an element.
fn outline(p: &Palette, element: &BrowserElement, picked: bool, (width, height): (f32, f32)) -> El {
    let across = width / element.page_width.0.max(1.0) as f32;
    let down = height / element.page_height.0.max(1.0) as f32;
    let signal = p.signal.c();
    el().size(element.width.0 as f32 * across, element.height.0 as f32 * down)
        .radius(2.0)
        .border(2.0, signal)
        .fill(signal.alpha(if picked { 0.0 } else { 0.14 }))
        .absolute(element.x.0 as f32 * across, element.y.0 as f32 * down)
}

/// The picture of the page, as wide as the pane.
fn page(s: &State, p: &Palette, pane: &Pane, shot: &Shot, width: f32) -> El {
    let right = s.right;
    let size = (width, (width * shot.size.1 / shot.size.0).round());
    let picture = el().size(size.0, size.1).pixels_fit(shot.image.pixels(), SurfaceFit::Fill);
    let picture = el().size(size.0, size.1).clip_rounded(0.0).child(picture);
    let outlined = pane.outlined().map(|element| outline(p, element, pane.open.is_some(), size));
    let picture = picture.children(outlined).key(s.at("browser-page"));
    if !pane.commenting {
        return picture.label("Browser screen");
    }
    picture
        .label("Browser screen: click a part of it to comment")
        .cursor(Cursor::Crosshair)
        .on_pointer_move_local(move |s: &mut State, at, _: &mut Tx| {
            browser::point(s.side(right), (at.x / at.w.max(1.0), at.y / at.h.max(1.0)));
        })
        .on_hover_change(move |s: &mut State, inside, _| {
            if !inside {
                browser::point_away(s.side(right));
            }
        })
        .on_press(browser::pick)
}

fn card(p: &Palette, element: &BrowserElement) -> El {
    comment_card(p).gap(8.0).child(label(&element.label, META, p.comment_ink.c()).truncate())
}

fn comment_box(s: &State, p: &Palette, element: &BrowserElement, text: &TextEdit) -> El {
    let right = s.right;
    let input = text_input(text, crate::theme::UI)
        .key(s.at("browser-comment"))
        .label("Comment")
        .w_full()
        .min_h(42.0)
        .max_len(MAX_TEXT)
        .placeholder("Tell the agent what to change here", p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| {
            let s = s.side(right);
            let open = s.browser.as_mut().and_then(|pane| pane.open.as_mut());
            open.map_or(&mut s.unused_edit, |(_, text)| text)
        })
        .on_key_preview(move |s: &mut State, ev, tx: &mut Tx| {
            let adds = ev.key == Key::Enter && ev.mods.cmd;
            if adds {
                on_side(s, right, browser::add_comment);
                tx.blur();
            }
            adds
        });
    let cancel = button(p, "Cancel", false, 32.0).key(s.at("browser-cancel")).on_press(|s: &mut State| {
        if let Some(pane) = &mut s.browser {
            pane.open = None;
        }
    });
    let add = button(p, "Add comment", false, 32.0).key(s.at("browser-add"));
    let add = if text.text.trim().is_empty() { add.opacity(0.45) } else { add.on_press(browser::add_comment) };
    let foot = row().w_full().gap(8.0).items_center().child(label("⌘ Enter to add", META, p.comment_ink.c()));
    card(p, element).role(TEXT_BOX).child(input).child(foot.child(el().grow(1.0)).child(cancel).child(add))
}

fn waiting_card(p: &Palette, comment: &BrowserComment) -> El {
    let id = comment.element.id.clone();
    let edited = comment.clone();
    let edit = quiet_button(p, "Edit")
        .hover_fill(p.comment_mark.c())
        .key(format!("browser-edit-{id}"))
        .on_press(move |s: &mut State, tx: &mut Tx| browser::edit(s, tx, &edited));
    let remove = quiet_button(p, "Remove")
        .hover_fill(p.comment_mark.c())
        .key(format!("browser-remove-{id}"))
        .on_press(move |s: &mut State| browser::remove_comment(s, &id));
    card(p, &comment.element)
        .child(written_words(&comment.text, p, crate::theme::UI, p.ink))
        .child(row().gap(8.0).items_center().child(edit).child(remove))
}

/// The open comment and those that wait, under the page.
fn comments(s: &State, p: &Palette, pane: &Pane) -> Option<El> {
    if !pane.commenting || (pane.open.is_none() && pane.comments.is_empty()) {
        return None;
    }
    let open = pane.open.as_ref();
    let rest = pane.comments.iter().filter(|comment| open.is_none_or(|(element, _)| element.id != comment.element.id));
    let list = col()
        .key(s.at("browser-waiting"))
        .w_full()
        .max_h(320.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout();
    let cards = col()
        .w_full()
        .py(10.0)
        .px(12.0)
        .gap(8.0)
        .children(open.map(|(element, text)| comment_box(s, p, element, text)))
        .children(rest.map(|comment| waiting_card(p, comment)));
    Some(list.child(cards))
}

fn foot(s: &State, p: &Palette, pane: &Pane) -> El {
    let says = match &pane.notice {
        Some(notice) => label(notice, META, p.danger.c()),
        None if pane.commenting => hint("Click a part of the page to comment on it.", p),
        None if pane.sent => hint("The agent has your comments.", p),
        None => hint("Watching. To take the browser over, open this thread in the web app.", p),
    };
    let count = pane.waiting().len();
    let send = (pane.commenting && (count > 0 || pane.open.is_some())).then(|| {
        let name = match count {
            _ if pane.sending => "Sending".to_owned(),
            0 | 1 => "Send comment".to_owned(),
            _ => format!("Send {count} comments"),
        };
        let send = button(p, &name, true, 32.0).key(s.at("browser-send"));
        if pane.sending || count == 0 { send.opacity(0.45) } else { send.on_press(browser::send) }
    });
    row()
        .w_full()
        .min_h(44.0)
        .py(6.0)
        .px(12.0)
        .gap(8.0)
        .items_center()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(says.wraps().grow(1.0).flex_basis(0.0).min_w(0.0))
        .children(send)
}

/// The browser does not run, and why.
fn idle(s: &State, p: &Palette, pane: &Pane) -> El {
    let body = col().w_full().grow(1.0).min_h(0.0).padding(24.0).gap(12.0).center();
    let Some(state) = &pane.state else {
        return body.child(spinner(14.0, p, p.ink3.c()));
    };
    let open = button(p, if pane.starting { "Opening" } else { "Open the browser" }, false, 36.0);
    let open = open.key(s.at("browser-start")).on_press(browser::start);
    body.child(label(&state.reason, crate::theme::UI, p.ink3.c()).wraps())
        .child(if pane.starting { open.opacity(0.45) } else { open })
        .children(pane.notice.as_ref().map(|notice| label(notice, META, p.danger.c()).wraps()))
}

pub fn view(s: &State, p: &Palette, pane: &Pane, width: f32) -> El {
    let whole = col()
        .key(s.at("browser"))
        .w(width)
        .h_full()
        .fill(p.sheet.c())
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(head(s, p, pane));
    if !pane.state.as_ref().is_some_and(|state| state.running) {
        return whole.child(idle(s, p, pane));
    }
    let address = pane.shot.as_ref().map(|shot| {
        row()
            .w_full()
            .py(6.0)
            .px(16.0)
            .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
            .border_layout()
            .child(label(&shot.url, META, p.ink2.c()).truncate())
    });
    let screen = col()
        .key(s.at("browser-screen"))
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .fill(p.sunken.c())
        .scroll(ScrollSpec { stick_bottom: false });
    let screen = match &pane.shot {
        Some(shot) => screen.child(page(s, p, pane, shot, width - 1.0)),
        None => screen.child(row().w_full().padding(24.0).center().child(spinner(14.0, p, p.ink3.c()))),
    };
    whole.children(address).child(screen).children(comments(s, p, pane)).child(foot(s, p, pane))
}
