//! A folder on this Mac that a chat works in: the question before it opens, its mark at the chat and
//! in the message box, and the list of all in Settings (`folders.rs`).

use super::parts::Words as _;
use rune::{El, Tx, el, row};

use super::flat::{line, rows, section as part, soft_button};
use super::layer::{close, sheet};
use super::parts::{button, icon, icon_button, label};
use crate::app::State;
use crate::folders::{self, Chosen};
use crate::generated::contract::ThreadSummary;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// The question: which folder, what the agent can do there, and what it cannot.
pub fn ask(s: &State, p: &Palette, chosen: &Chosen) -> El {
    let who = if s.data.project.as_ref().is_some_and(|project| !crate::layer::is_chat(project))
        && s.route != crate::app::Route::Home
    {
        "The new thread"
    } else {
        "This chat"
    };
    let style = sans(14.0, 21.0, 400.0);
    let path = row()
        .w_full()
        .px(12.0)
        .py(10.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .child(icon(&icons::FOLDER, 15.0, p.ink2.c()))
        .child(label(folders::short(&chosen.folder.path), mono(13.0, 19.5, 400.0), p.ink.c()).wraps().min_w(0.0));
    let may = format!(
        "{who} can read, change and delete everything in this folder, and run commands in it. What it reads goes to your model."
    );
    let not = "macOS keeps it out of all your other files, your other apps and the network. You can disconnect the folder at any time.";
    sheet(p, 460.0, "Let Farstep work in this folder?")
        .child(path)
        .child(label(may, style, p.ink.c()).wraps())
        .child(label(not, style, p.ink2.c()).wraps())
        .child(
            row()
                .w_full()
                .pt(4.0)
                .gap(8.0)
                .justify_end()
                .child(button(p, "Cancel", false, 36.0).key("folder-cancel").on_press(close))
                .child(button(p, "Allow", true, 36.0).key("folder-allow").on_press(folders::allow)),
        )
}

/// The folder that the next message takes along, in the message box.
pub fn chip(s: &State, p: &Palette) -> Option<El> {
    let chosen = folders::waiting(s)?;
    let remove = el()
        .size(20.0, 20.0)
        .center()
        .radius(tokens::RADIUS_PILL)
        .hover_fill(p.track.c())
        .child(icon(&icons::CLOSE_W2, 11.0, p.ink2.c()))
        .key("folder-remove")
        .label("Do not use this folder")
        .on_press(|s: &mut State| s.folder = None);
    let name =
        label(&chosen.folder.name, sans(13.0, 19.5, 400.0), p.ink.c()).shrink().min_w(0.0).max_w(300.0).truncate();
    let chip = row()
        .h(32.0)
        .pl(10.0)
        .pr(6.0)
        .gap(7.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .key("folder-chip")
        .help(folders::short(&chosen.folder.path))
        .child(icon(&icons::LAPTOP, 15.0, p.ink2.c()))
        .child(name)
        .child(remove);
    Some(row().w_full().child(chip))
}

/// The mark of a chat that works in a folder on a Mac; its menu disconnects the folder. `small`: a
/// bar with no room for the name.
pub fn badge(s: &State, p: &Palette, thread: &ThreadSummary, small: bool) -> Option<El> {
    let folder = thread.folder.as_ref()?;
    let key = s.at("thread-folder");
    let base = if small {
        icon_button(p, &icons::LAPTOP).size(30.0, 30.0)
    } else {
        row()
            .h(28.0)
            .px(8.0)
            .gap(6.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .hover_fill(p.sunken.c())
            .child(icon(&icons::LAPTOP, 15.0, p.ink2.c()))
            .child(label(&folder.name, sans(13.0, 19.5, 400.0), p.ink2.c()).max_w(160.0).truncate())
    };
    let (anchor, thread) = (key.clone(), thread.clone());
    Some(
        base.key(key)
            .label(format!("Works in {} on {}", folder.name, folder.mac))
            .help(format!("Works in {} on {}", folders::short(&folder.path), folder.mac))
            .on_press(move |_: &mut State, tx: &mut Tx| folders::menu(tx, anchor.clone(), &thread)),
    )
}

/// The folders that chats can use on this Mac. Nothing while there is none.
pub fn section(p: &Palette) -> Option<El> {
    let grants = folders::list();
    if grants.is_empty() {
        return None;
    }
    let lines = grants.into_iter().map(|grant| {
        let path = folders::short(&grant.path.to_string_lossy());
        let id = grant.id.clone();
        let end = soft_button(p, "Disconnect")
            .key(format!("folder-end-{id}"))
            .on_press(move |_: &mut State| folders::remove(id.clone()));
        line(p, None, &grant.name, &path, [end])
    });
    let about = "A chat works in each of these. macOS keeps it inside the folder.";
    let about = label(about, super::flat::SUB, p.ink3.c()).wraps();
    Some(part(p, "Folders on this Mac", None, [about, rows(p, lines)]))
}
