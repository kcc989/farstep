//! Settings > General (`General.ts`): updates, and how Farstep looks and works on this Mac.

use super::parts::Words as _;
use rune::{Color, El, col, el, row};

use super::controls::switch;
use super::flat::{SUB, line, page, primary, rows, section, segments, soft_button};
use super::parts::{elevate, label};
use crate::app::{Appearance, State, flip_detail, flip_suggests};
use crate::generated::contract::NotificationKind;
use crate::generated::tokens::{self, Palette};
use crate::notices;
use crate::theme::sans;

/// Sidebar, sheet, line and text of the drawings. They show what each theme looks like, so they
/// are the same in both.
const LIGHT: [u32; 4] = [0xf3f5f3, 0xffffff, 0xcfd3d0, 0xa7aba8];
const DARK: [u32; 4] = [0x232524, 0x181918, 0x444644, 0x6e716f];

fn bar(width: f32, height: f32, color: u32) -> El {
    el().size(width, height).radius(4.0).fill(Color::srgb(color))
}

/// `.theme-half`: a small drawing of the app, `width` wide.
fn drawing([side, sheet, line, text]: [u32; 4], width: f32) -> El {
    let rail = width * 0.3;
    let chat = width - rail;
    let inside = chat - 18.0;
    let marks = [rail - 18.0, rail - 18.0, (rail - 18.0) * 0.6].map(|wide| bar(wide.max(4.0), 4.0, line));
    row()
        .size(width, 96.0)
        .child(col().w(rail).h_full().py(12.0).px(9.0).gap(6.0).fill(Color::srgb(side)).children(marks))
        .child(
            col()
                .w(chat)
                .h_full()
                .py(12.0)
                .px(9.0)
                .gap(6.0)
                .fill(Color::srgb(sheet))
                .child(row().w_full().justify_end().child(bar(inside * 0.45, 10.0, line)))
                .child(bar(inside, 4.0, text))
                .child(bar(inside * 0.65, 4.0, text))
                .child(el().grow(1.0))
                .child(el().size(inside, 14.0).radius(4.0).border(1.0, Color::srgb(line))),
        )
}

fn theme(s: &State, p: &Palette, choice: Appearance, name: &str) -> El {
    let on = s.appearance == choice;
    let halves = match choice {
        Appearance::System => vec![drawing(LIGHT, 84.0), drawing(DARK, 84.0)],
        Appearance::Light => vec![drawing(LIGHT, 168.0)],
        Appearance::Dark => vec![drawing(DARK, 168.0)],
    };
    let preview = row().size(168.0, 96.0).radius(tokens::RADIUS_CARD).clip_rounded(12.0).children(halves);
    let ring = if on { (2.0, p.ink.c()) } else { (1.0, p.line.c()) };
    // The ring stands off the picture, so the picture keeps its place when it is picked.
    let framed = el().padding(4.0).radius(tokens::RADIUS_COMPOSER).border(ring.0, ring.1).child(preview);
    let style = sans(13.0, 19.5, if on { 500.0 } else { 400.0 });
    col()
        .key(format!("theme-{name}"))
        .gap(6.0)
        .child(framed)
        .child(label(name, style, if on { p.ink.c() } else { p.ink3.c() }).ml(4.0))
        .on_press(move |s: &mut State| s.appearance = choice)
}

/// A link asked the app to sign in to a server: it waits here for a yes.
fn connect_card(s: &State, p: &Palette) -> Option<El> {
    let link = s.connect_link.as_ref()?;
    let host = link.api.split("://").nth(1).unwrap_or(&link.api);
    let what = if link.token.is_some() { "a token" } else { "no token" };
    let web = link.web.as_ref().map(|web| format!(", the server of {web},")).unwrap_or_default();
    let ask = line(
        p,
        None,
        &format!("Connect to {host}?"),
        &format!(
            "A link asks this app to sign in to {}{web} with {what}. Your other deployments stay. Connect only if you opened it.",
            link.api
        ),
        [
            soft_button(p, "Cancel").key("connect-cancel").on_press(|s: &mut State| s.connect_link = None),
            primary(p, "Connect").key("connect-accept").on_press(crate::deployments::accept),
        ],
    );
    let card = el().w_full().py(4.0).px(16.0).radius(tokens::RADIUS_CARD).fill(p.raised.c());
    Some(elevate(card, p.group).key("connect-card").child(ask))
}

/// What the Mac tells the person about while they are elsewhere.
fn notifications(p: &Palette) -> El {
    if notices::blocked() {
        let settings = soft_button(p, "Open System Settings").key("notices-settings").on_press(|_: &mut State| {
            let _shown = rune_notify::open_settings();
        });
        let how = "Allow notifications for Farstep in System Settings, then come back.";
        return section(p, "Notifications", None, [line(p, None, "macOS blocks them", how, [settings])]);
    }
    let kinds = [
        (NotificationKind::WaitingOnYou, "A thread waits on you", "notice-waiting"),
        (NotificationKind::ReadyForReview, "Work is ready for review", "notice-review"),
    ];
    let lines = kinds.map(|(kind, name, key)| {
        let on =
            switch(p, notices::wants(kind)).key(key).label(name).on_press(move |_: &mut State| notices::flip(kind));
        line(p, None, name, "", [on])
    });
    let about = label("They also come while the window is closed, until you quit Farstep.", SUB, p.ink3.c()).wraps();
    section(p, "Notifications", None, [about, rows(p, lines)])
}

pub fn view(s: &State, p: &Palette) -> El {
    let themes = [(Appearance::System, "System"), (Appearance::Light, "Light"), (Appearance::Dark, "Dark")];
    let appearance = section(
        p,
        "Appearance",
        None,
        [row().w_full().pt(4.0).gap(12.0).flex_wrap().children(themes.map(|(choice, name)| theme(s, p, choice, name)))],
    );
    let detail = if s.all_steps { "Every step the agent takes." } else { "The answer, with the steps folded away." };
    let shows = segments(p, &[(false, "Normal"), (true, "Everything")], Some(s.all_steps), |s, all| {
        if s.all_steps != all {
            flip_detail(s);
        }
    });
    let chats = section(
        p,
        "Chats",
        None,
        [rows(
            p,
            [
                line(p, None, "How much of the work shows", detail, [shows]),
                line(
                    p,
                    None,
                    "Suggest the next message",
                    "",
                    [switch(p, s.suggests).key("suggests").on_press(flip_suggests)],
                ),
            ],
        )],
    );
    let updates = super::version::view(s, p);
    let first = std::iter::once(updates).chain(super::backups::view(p));
    let all = first.chain([appearance, chats, notifications(p)]);
    page("general-page", connect_card(s, p).into_iter().chain(all).chain(super::folders::section(p)))
}
