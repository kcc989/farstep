//! The menu of the person who uses the app, over their name at the foot of the sidebar
//! (`userMenu` in `Sidebar.ts`). With several deployments it starts with those: a press changes
//! to one, and each has its own way to sign out.

use super::parts::Words as _;
use rune::{Align, El, Icon, Side, Tx, col, el, row};

use super::flat::danger;
use super::parts::{elevate, icon, label, quiet_button};
use super::sidebar::{renewals, waiting_count};
use crate::app::{Route, State};
use crate::beside::go;
use crate::config::{self, Deployment};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{Layer, add_deployment, leave_deployment};
use crate::theme::sans;

const WIDTH: f32 = 300.0;

/// The column of the icons, as wide as the tile of a deployment.
const MARK_W: f32 = 28.0;

/// The arrow keys (`keys.rs`) and Tab stop at the element, and Return presses it.
fn stop(p: &Palette, element: El) -> El {
    element.focusable(true).press_on_return().focus_ring(1.5, -1.5, p.ink3.c())
}

fn separator(p: &Palette) -> El {
    el().w_full().px(8.0).py(6.0).child(el().grow(1.0).h(1.0).fill(p.line.c()))
}

fn item(p: &Palette, key: &str, glyph: &'static Icon, text: &str, meta: Option<String>) -> El {
    stop(p, row())
        .key(key.to_owned())
        .role("menuitem")
        .w_full()
        .h(34.0)
        .px(8.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(el().w(MARK_W).center().child(icon(glyph, 16.0, p.ink2.c())))
        .child(label(text, sans(tokens::TYPE_UI, 20.741, 400.0), p.ink.c()).grow(1.0))
        .children(meta.map(|meta| label(meta, sans(tokens::TYPE_META, 18.0, 400.0), p.ink3.c())))
}

/// Closes the menu and opens a page.
fn page(element: El, route: Route) -> El {
    element.on_press(move |s: &mut State| {
        s.layer = None;
        go(s, route.clone());
    })
}

/// The question in the place of a deployment's row, before this Mac signs out of it.
fn question(p: &Palette, one: &Deployment) -> El {
    let id = one.id.clone();
    let title = format!("Sign out of {}?", one.label());
    let text = "Drafts you did not send there are deleted.";
    col()
        .w_full()
        .padding(10.0)
        .gap(10.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .child(
            col()
                .w_full()
                .gap(2.0)
                .child(label(title, sans(tokens::TYPE_CONTROL, 19.0, 500.0), p.ink.c()).wraps())
                .child(label(text, sans(tokens::TYPE_META, 18.0, 400.0), p.ink2.c()).wraps()),
        )
        .child(
            row()
                .w_full()
                .gap(6.0)
                .justify_end()
                .child(
                    stop(p, quiet_button(p, "Cancel"))
                        .key("leave-cancel")
                        .on_press(|s: &mut State| s.layer = Some(Layer::User { leaving: None })),
                )
                .child(
                    stop(p, danger(p, "Sign out"))
                        .key("leave-yes")
                        .on_press(move |s: &mut State| leave_deployment(s, id.clone())),
                ),
        )
}

/// One deployment: its first letter, its name over its address, a check on the one in use, and
/// the way out of it.
fn deployment(p: &Palette, one: &Deployment, here: bool) -> El {
    let (name, address) = (one.label(), one.address());
    let key = one.id.as_deref().unwrap_or("first");
    let sub = match (one.token.is_some() || here, address == name) {
        (false, _) => Some("Signed out"),
        (true, false) => Some(address),
        (true, true) => None,
    };
    let first: String = name.chars().take(1).flat_map(char::to_uppercase).collect();
    let tile = el().size(MARK_W, MARK_W).radius(tokens::RADIUS_CONTROL).fill(p.avatar.c()).center().child(label(
        first,
        sans(tokens::TYPE_META, 18.0, 600.0),
        p.ink.c(),
    ));
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(name, sans(tokens::TYPE_CONTROL, 19.0, 500.0), p.ink.c()).truncate())
        .children(sub.map(|sub| label(sub, sans(tokens::TYPE_META, 16.0, 400.0), p.ink3.c()).truncate()));
    let to = one.id.clone();
    let open = stop(p, row())
        .key(format!("to-{key}"))
        .role("menuitem")
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(44.0)
        .px(8.0)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(tile)
        .child(words)
        // The Dock icon counts these too, and the sidebar has the number of the one in use.
        .children(if here { None } else { waiting_count(p, crate::dock::count_of(&one.id)) })
        .children(here.then(|| icon(&icons::CHECK, 16.0, p.ink.c())))
        .on_press(move |s: &mut State| {
            s.layer = None;
            crate::deployments::switch(s, to.clone());
        });
    let leaving = one.id.clone();
    let out = stop(p, el())
        .key(format!("menu-leave-{key}"))
        .size(32.0, 32.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::LOG_OUT, 16.0, p.ink3.c()))
        .help(format!("Sign out of {name}"))
        .on_press(move |s: &mut State| s.layer = Some(Layer::User { leaving: Some(leaving.clone()) }));
    row().w_full().gap(2.0).items_center().child(open).child(out)
}

pub fn view(s: &State, p: &Palette, leaving: Option<&Option<String>>) -> El {
    let here = config::here().id;
    let many = s.deployments.len() > 1;
    let add = item(p, "add-deployment", &icons::PLUS, "Add a deployment", None)
        .on_press(|s: &mut State, tx: &mut Tx| add_deployment(s, tx));
    let renew = Some(renewals(s)).filter(|&count| count > 0);
    let settings = item(
        p,
        "menu-settings",
        &icons::GEAR,
        "Settings",
        Some(renew.map_or("⌘,".into(), |count| format!("{count} to renew"))),
    )
    .on_press(|s: &mut State| {
        s.layer = None;
        crate::window::open_settings(s);
    });
    let pages = [
        settings,
        page(item(p, "menu-usage", &icons::CHART, "Usage", None), Route::Usage),
        page(item(p, "menu-keys", &icons::KEYBOARD, "Keyboard shortcuts", Some("⌘/".into())), Route::Shortcuts),
    ];
    let rows: Vec<El> = if many {
        let title =
            el().px(8.0).pt(6.0).pb(4.0).child(label("Deployments", sans(tokens::TYPE_META, 16.0, 500.0), p.ink3.c()));
        let known = s
            .deployments
            .iter()
            .map(|one| if leaving == Some(&one.id) { question(p, one) } else { deployment(p, one, one.id == here) });
        std::iter::once(title).chain(known).chain([add, separator(p)]).chain(pages).collect()
    } else {
        // Signed out already: the page shows how to sign in.
        let out = config::token().is_some().then(|| {
            item(p, "menu-sign-out", &icons::LOG_OUT, "Sign out", None)
                .on_press(|s: &mut State| leave_deployment(s, config::here().id))
        });
        pages.into_iter().chain([separator(p), add]).chain(out).collect()
    };
    elevate(col().w(WIDTH).padding(6.0).gap(1.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .role("menu")
        .children(rows)
        .anchored_fit("user-menu", Side::Top, Align::Start, 6.0)
}
