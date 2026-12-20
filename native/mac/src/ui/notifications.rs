//! The project's inbox (`Notifications.ts`): threads that wait on the owner or are
//! ready for review, and credentials about to expire.

use rune::{El, col, el, row};

use super::parts::{button, elevate, icon, label, link, list_box, segmented};
use crate::app::{Filter, Route, State, ago, provider_name};
use crate::generated::color::{Rgba, Shadow};
use crate::generated::contract::{
    Credential, CredentialStatus, Notification, NotificationKind, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mix, sans};

const DAY: f64 = 86_400_000.0;

/// `.switch-knob`'s `0 1px 2px rgb(0 0 0 / 0.2)`.
const KNOB: &[Shadow] =
    &[Shadow { x: 0.0, y: 1.0, blur: 2.0, spread: 0.0, color: Rgba::hex(0x000000, 0.2), inset: false }];

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Waiting,
    Ready,
    Expiring,
}

#[derive(Clone, Copy)]
enum Glyph {
    Dot,
    Ready,
    Failed,
    Clock,
}

/// One inbox row: a notification or a credential about to expire.
struct Item {
    id: String,
    kind: Kind,
    glyph: Glyph,
    title: String,
    body: String,
    at: f64,
    /// "2m", or empty when the time says nothing useful.
    when: String,
    action: &'static str,
    /// Where the action goes. Sign-in links open the thread, where the sign-in sheet lives.
    route: Route,
}

fn from_notification(n: &Notification, threads: &[ThreadSummary], now: f64) -> Item {
    let route = Route::Thread(n.project_id.clone(), n.thread_id.clone());
    let base = |kind, glyph, action| Item {
        id: n.id.clone(),
        kind,
        glyph,
        title: n.title.clone(),
        body: n.body.clone(),
        at: n.at.0,
        when: ago(n.at.0, now),
        action,
        route: route.clone(),
    };
    if n.kind == NotificationKind::ReadyForReview {
        return base(Kind::Ready, Glyph::Ready, "Review");
    }
    let thread = threads.iter().find(|thread| thread.id == n.thread_id);
    let reauth = thread.is_some_and(|thread| thread.state == ThreadState::WaitingOnYou && thread.reauth_url.is_some());
    if reauth { base(Kind::Waiting, Glyph::Failed, "Sign in") } else { base(Kind::Waiting, Glyph::Dot, "Open") }
}

fn from_credential(credential: &Credential, now: f64) -> Option<Item> {
    let expires = credential.expires_at.as_ref()?.0;
    let days = ((expires - now) / DAY).round();
    if days > 30.0 && credential.status != CredentialStatus::Expiring {
        return None;
    }
    let name = if credential.label.is_empty() {
        provider_name(credential.provider).to_owned()
    } else {
        credential.label.clone()
    };
    Some(Item {
        id: format!("expiry-{}", credential.id),
        kind: Kind::Expiring,
        glyph: Glyph::Clock,
        title: if days <= 0.0 {
            format!("{name} token expired")
        } else {
            format!("{name} token expires in {days} days")
        },
        body: "Renew it to keep threads on it running.".into(),
        at: now.min(expires - 30.0 * DAY),
        when: String::new(),
        action: "Renew",
        route: Route::Settings,
    })
}

/// The newest notification per thread and kind, threads that need the owner with none
/// yet, and expiring credentials, newest first.
fn items(s: &State, project_id: &str) -> Vec<Item> {
    let mut notifications: Vec<&Notification> = s.data.notifications.iter().collect();
    notifications.sort_by(|a, b| b.at.0.total_cmp(&a.at.0));
    let mut keys: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for n in notifications {
        let key = format!("{}:{:?}", n.thread_id, n.kind);
        if n.project_id != project_id || keys.contains(&key) {
            continue;
        }
        keys.push(key);
        out.push(from_notification(n, &s.data.threads, s.now));
    }
    for thread in &s.data.threads {
        let kind = match thread.state {
            ThreadState::WaitingOnYou => NotificationKind::WaitingOnYou,
            ThreadState::ReadyForReview => NotificationKind::ReadyForReview,
            _ => continue,
        };
        if keys.contains(&format!("{}:{kind:?}", thread.id)) {
            continue;
        }
        let body = match kind {
            NotificationKind::WaitingOnYou => thread.waiting_reason.clone().unwrap_or_else(|| "Waiting on you.".into()),
            NotificationKind::ReadyForReview => thread
                .report
                .as_ref()
                .map(|report| report.summary.clone())
                .unwrap_or_else(|| "Ready for review.".into()),
        };
        let synthetic = Notification {
            id: format!("now-{}", thread.id),
            kind,
            project_id: thread.project_id.clone(),
            thread_id: thread.id.clone(),
            title: thread.title.clone(),
            body,
            at: thread.updated_at,
        };
        out.push(from_notification(&synthetic, &s.data.threads, s.now));
    }
    out.extend(s.data.credentials.iter().filter_map(|credential| from_credential(credential, s.now)));
    out.sort_by(|a, b| b.at.total_cmp(&a.at));
    out
}

pub fn view(s: &State, p: &Palette, project_id: &str) -> El {
    let all = items(s, project_id);
    let any_unread = all.iter().any(|item| item.at > s.notifications_seen);
    let shown: Vec<&Item> = all
        .iter()
        .filter(|item| match s.inbox_filter {
            Filter::All => true,
            Filter::Waiting => item.kind != Kind::Ready,
            Filter::Ready => item.kind == Kind::Ready,
        })
        .collect();

    let mark = button(p, "Mark all read", false, 36.0);
    let mark = if any_unread {
        mark.on_press(|s: &mut State| s.notifications_seen = s.now)
    } else {
        // `.button:disabled` is 45% opacity: blend the label and fill by hand.
        row().h(36.0).px(14.0).center().radius(tokens::RADIUS_BUTTON).fill(mix(p.raised, p.sheet, 0.45)).child(label(
            "Mark all read",
            sans(13.0, 16.0, 500.0),
            mix(p.ink, p.sheet, 0.45),
        ))
    };
    let head = row()
        .w_full()
        .items_end()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label("Notifications", sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c()))
                .child(
                    label(
                        "You hear about threads that wait on you or are ready for review.",
                        sans(13.5, 20.25, 400.0),
                        p.ink3.c(),
                    )
                    .mt(6.0),
                ),
        )
        .child(mark);

    let bar = row().w_full().justify_between().items_center().child(segmented_filter(s, p)).child(push_toggle(p));

    let body = if shown.is_empty() {
        col()
            .w_full()
            .py(48.0)
            .gap(6.0)
            .items_center()
            .child(label("Nothing new", sans(15.0, 22.5, 600.0), p.ink.c()))
            .child(label(
                "When a thread waits on you or opens a pull request, it shows up here.",
                sans(13.5, 20.25, 400.0),
                p.ink3.c(),
            ))
    } else {
        let rows = shown
            .iter()
            .enumerate()
            .map(|(index, item)| inbox_row(p, item, index == 0, item.at > s.notifications_seen));
        list_box(p, rows)
    };

    let page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(28.0).child(head).child(bar).child(body);
    col().w_full().h_full().items_center().child(page)
}

/// `.segmented`: All, Waiting, Ready.
fn segmented_filter(s: &State, p: &Palette) -> El {
    let choices = [(Filter::All, "All"), (Filter::Waiting, "Waiting"), (Filter::Ready, "Ready")];
    segmented(p, &choices, s.inbox_filter, |s, filter| s.inbox_filter = filter)
}

/// `.push-toggle`: off, since the Mac app does not send pushes yet.
fn push_toggle(p: &Palette) -> El {
    let knob = elevate(el().size(16.0, 16.0).radius(999.0).fill(p.sheet.c()), KNOB).absolute(3.0, 3.0);
    row()
        .gap(10.0)
        .items_center()
        .child(label("Push to this device", sans(13.0, 19.5, 400.0), p.ink2.c()))
        .child(el().size(36.0, 22.0).radius(999.0).fill(p.track.c()).child(knob))
}

fn inbox_row(p: &Palette, item: &Item, first: bool, unread: bool) -> El {
    let tint = if item.kind == Kind::Waiting { p.signal.c() } else { p.ink2.c() };
    let glyph = match item.glyph {
        Glyph::Dot => el().size(7.0, 7.0).radius(999.0).fill(p.signal.c()),
        Glyph::Ready => icon(&icons::READY, 17.0, tint),
        Glyph::Failed => icon(&icons::FAILED, 17.0, tint),
        Glyph::Clock => icon(&icons::CLOCK, 17.0, tint),
    };
    let mut line =
        row().key(item.id.clone()).w_full().min_h(66.0).pt(12.0).pr(14.0).pb(12.0).pl(18.0).gap(14.0).items_center();
    if !first {
        line = line.border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout();
    }
    if unread {
        line = line.fill(p.sunken.c());
    }
    let route = item.route.clone();
    line.child(el().w(20.0).center().child(glyph))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label(&item.title, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                .child(label(&item.body, sans(13.0, 19.5, 400.0), p.ink3.c()).truncate()),
        )
        .child(label(&item.when, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .child(link(button(p, item.action, false, 32.0), route))
}
