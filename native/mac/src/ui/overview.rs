//! The overview (`Overview.ts`): every worker thread of a project, grouped by state,
//! with the threads that wait on the owner first, as cards.

use rune::{El, col, el, row};

use super::parts::{button, elevate, label, link, progress, spinner, state_glyph};
use crate::app::{Route, State, ago, model_label};
use crate::generated::contract::{Credential, ThreadKind, ThreadState, ThreadSummary};
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

const GROUPS: [(ThreadState, &str); 4] = [
    (ThreadState::ReadyForReview, "Ready for review"),
    (ThreadState::Working, "Working"),
    (ThreadState::Landing, "Landing"),
    (ThreadState::Idle, "Idle"),
];

pub fn view(s: &State, p: &Palette) -> El {
    let workers: Vec<&ThreadSummary> =
        s.data.threads.iter().filter(|thread| thread.kind == ThreadKind::Worker).collect();
    let waiting: Vec<&ThreadSummary> =
        workers.iter().copied().filter(|thread| thread.state == ThreadState::WaitingOnYou).collect();
    let open = workers.iter().filter(|thread| thread.state != ThreadState::Resolved).count();
    let resolved = workers.len() - open;
    let mut summary = vec![format!("{open} open {}", if open == 1 { "thread" } else { "threads" })];
    if resolved > 0 {
        summary.push(format!("{resolved} resolved"));
    }
    if let Some(model) = s.data.project.as_ref().and_then(|project| project.model.as_ref()) {
        summary.push(format!("Default model {}", model_label(model, &s.data.credentials)));
    }

    let chat = Route::Project(s.route.project_id().unwrap_or_default().to_owned());
    let head = row()
        .items_end()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label("Overview", sans(tokens::TYPE_TITLE_OVERVIEW, 30.8, 600.0).tracking(-0.56), p.ink.c()))
                .child(label(summary.join(" · "), sans(13.5, 20.25, 400.0), p.ink3.c()).mt(6.0)),
        )
        .child(
            row()
                .gap(8.0)
                .items_center()
                .child(link(button(p, "Message project", false, 36.0), chat.clone()))
                .child(link(button(p, "New thread", true, 36.0), chat)),
        );

    let mut page = col().w_full().max_w(992.0).pt(32.0).px(56.0).pb(72.0).gap(24.0).child(head);
    if !waiting.is_empty() {
        let dot = el().size(7.0, 7.0).radius(999.0).fill(p.signal.c());
        page = page.child(section(
            p,
            Some(dot),
            "Waiting on you",
            waiting.len(),
            // `.wait-grid`: two columns.
            col().w_full().gap(16.0).children(waiting.chunks(2).map(|pair| {
                let cards = pair.iter().map(|thread| waiting_card(p, thread, s.now));
                let spacer = (pair.len() == 1).then(|| el().grow(1.0).flex_basis(0.0));
                row().w_full().gap(16.0).children(cards).children(spacer)
            })),
        ));
    }
    for (state, title) in GROUPS {
        let mut members: Vec<&ThreadSummary> = workers.iter().copied().filter(|thread| thread.state == state).collect();
        if members.is_empty() {
            continue;
        }
        members.sort_by(|a, b| b.updated_at.0.total_cmp(&a.updated_at.0));
        let rows = members
            .iter()
            .enumerate()
            .map(|(index, thread)| group_row(p, thread, &s.data.credentials, s.now, index == 0));
        let group = elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
            .clip_rounded(tokens::RADIUS_CARD);
        page = page.child(section(p, None, title, members.len(), group.children(rows)));
    }
    col().w_full().h_full().items_center().child(page)
}

/// `.ov-section`: a label with a count, then its content.
fn section(p: &Palette, dot: Option<El>, title: &str, count: usize, content: El) -> El {
    let mut heading = row().gap(8.0).items_center();
    if let Some(dot) = dot {
        heading = heading.child(dot);
    }
    heading = heading.child(label(title, sans(13.0, 19.5, 600.0), p.ink.c())).child(label(
        count.to_string(),
        sans(13.0, 19.5, 400.0),
        p.ink3.c(),
    ));
    col().w_full().gap(10.0).child(heading).child(content)
}

/// `.wait-card`: why the thread waits, and the action that unblocks it.
fn waiting_card(p: &Palette, thread: &ThreadSummary, now: f64) -> El {
    let sign_in = thread.reauth_url.is_some();
    let meta = sans(12.0, 18.0, 400.0);
    let mut actions = row().pt(4.0).gap(8.0);
    if sign_in {
        actions = actions.child(button(p, "Sign in again", true, 36.0));
    }
    let open = Route::Thread(thread.project_id.clone(), thread.id.clone());
    let text = if sign_in { "Open thread" } else { "Reply in thread" };
    actions = actions.child(link(button(p, text, !sign_in, 36.0), open.clone()));
    elevate(
        col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .py(16.0)
            .px(18.0)
            .gap(8.0)
            .radius(tokens::RADIUS_CARD)
            .fill(p.raised.c()),
        p.card,
    )
    .child(
        row()
            .gap(8.0)
            .child(label(
                if sign_in { "Sign-in needed" } else { "Waiting on you" },
                meta,
                if sign_in { p.signal.c() } else { p.ink3.c() },
            ))
            .child(label("·", meta, p.ink3.c()))
            .child(label(format!("{} ago", ago(thread.updated_at.0, now)), meta, p.ink3.c())),
    )
    .child(link(label(&thread.title, sans(15.0, 22.5, 600.0), p.ink.c()), open))
    .child(
        label(
            thread.waiting_reason.as_deref().unwrap_or("The worker asked a question. Reply in the thread."),
            sans(14.5, 22.475, 400.0),
            p.prose.c(),
        )
        .wrap(),
    )
    .child(actions)
}

/// The quiet line under a row's title: what the worker reported, or where it is.
fn row_line(thread: &ThreadSummary) -> String {
    if let Some(report) = &thread.report {
        return report.summary.clone();
    }
    if thread.state == ThreadState::Landing {
        return "Merging when GitHub allows".into();
    }
    thread.branch.as_ref().map(|branch| format!("On {branch}")).unwrap_or_else(|| "Starting".into())
}

fn row_meta(thread: &ThreadSummary, credentials: &[Credential], now: f64) -> String {
    let pr = match (&thread.pr_url, &thread.branch) {
        (Some(url), _) => format!("PR #{}", url.rsplit('/').next().unwrap_or("")),
        (None, Some(_)) => "Branch pushed".into(),
        (None, None) => "No PR yet".into(),
    };
    let mut parts = vec![pr];
    if let Some(model) = &thread.model {
        parts.push(model_label(model, credentials));
    }
    parts.push(ago(thread.updated_at.0, now));
    parts.join(" · ")
}

/// `.ov-row`: glyph, title with meta, the quiet line, and Review for a ready pull request.
fn group_row(p: &Palette, thread: &ThreadSummary, credentials: &[Credential], now: f64, first: bool) -> El {
    let glyph = if thread.state == ThreadState::Working {
        spinner(18.0, p, p.ink.c())
    } else {
        state_glyph(thread.state, thread.reauth_url.is_some(), p, p.ink2.c())
    };
    let mut main = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(
            row()
                .gap(10.0)
                .child(label(&thread.title, sans(15.0, 22.5, 500.0), p.ink.c()))
                .child(label(row_meta(thread, credentials, now), sans(12.5, 18.75, 400.0), p.ink3.c()).mt(3.0)),
        )
        .child(label(row_line(thread), sans(14.5, 21.75, 400.0), p.prose.c().alpha(0.86)).truncate());
    if thread.state == ThreadState::Working {
        main = main.child(el().mt(8.0).child(progress(p, 280.0)));
    }
    let mut r = row()
        .w_full()
        .py(12.0)
        .px(14.0)
        .gap(14.0)
        .items_center()
        .child(el().size(20.0, 22.0).center().child(glyph))
        .child(link(main, Route::Thread(thread.project_id.clone(), thread.id.clone())));
    if thread.state == ThreadState::ReadyForReview && thread.pr_url.is_some() {
        r = r.child(button(p, "Review", false, 32.0));
    }
    if !first {
        r = r.border_sides([1.0, 0.0, 0.0, 0.0], p.line_soft.c());
    }
    r
}
