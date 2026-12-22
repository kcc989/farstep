//! The Issues tab of the project chat (`Issues.ts`), beside the chat in place of the threads:
//! the changes that wait for the owner, then the project's issues.

use rune::{El, ScrollSpec, TextEdit, Tx, col, el, row, text_input};

use super::parts::{button, icon, label, quiet_button, state_glyph};
use crate::app::{State, ago};
use crate::beside::open_thread;
use crate::generated::contract::{Issue, IssueState, ThreadState, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::issues::{self, Form, Status};
use crate::theme::sans;

const PAD: f32 = 20.0;
/// A row reaches this far past the text on each side (`.issues-list`).
const INSET: f32 = 10.0;

pub fn panel(s: &State, p: &Palette, width: f32, room: bool) -> El {
    let now = &s.issues;
    let by_id = |id: &str| s.data.threads.iter().find(|thread| thread.id == id);
    let changes = issues::open_changes(&s.data.threads);
    let all: &[Issue] = now.issues.as_deref().unwrap_or(&[]);
    let rows = |state: IssueState| {
        let mut list: Vec<&Issue> = all.iter().filter(|issue| issue.state == state).collect();
        // The server sorts them; a list read before a change keeps that order.
        if state == IssueState::Open {
            list.sort_by(|a, b| b.number.0.total_cmp(&a.number.0));
        }
        col().w_full().children(list.into_iter().map(|issue| {
            let thread = issue.thread_id.as_deref().and_then(by_id);
            issue_row(s, p, issue, thread, now.expanded.as_deref() == Some(issue.id.as_str()), room)
        }))
    };
    let closed = all.iter().filter(|issue| issue.state == IssueState::Closed).count();
    let any_open = all.iter().any(|issue| issue.state == IssueState::Open);

    let changes_part =
        col().w_full().gap(6.0).child(section_label(p, "Changes to review")).child(if changes.is_empty() {
            none(p, "No open changes.")
        } else {
            col().w_full().children(changes.into_iter().map(|thread| change_row(s, p, thread, room)))
        });

    let new = row()
        .h(32.0)
        .px(14.0)
        .gap(6.0)
        .center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.raised.c())
        .child(icon(&icons::PLUS, 14.0, p.ink.c()))
        .child(label("New issue", sans(13.0, 16.0, 500.0), p.ink.c()));
    let new = super::parts::elevate(new, p.control).key("issue-new").on_press(issues::new_issue);
    let head = row()
        .w_full()
        .min_h(32.0)
        .pr(INSET)
        .items_center()
        .child(section_label(p, "Issues"))
        .child(el().grow(1.0))
        .children(now.form.is_none().then_some(new));
    let empty = if all.is_empty() {
        "No issues yet. Write down a bug or an idea, then start a thread on it when you are ready."
    } else {
        "No open issues."
    };
    let mut issues_part = col().w_full().gap(6.0).child(head.key("issues-head"));
    if let Some(open) = &now.form {
        issues_part = issues_part.child(form(p, open, now.notice.as_deref(), now.busy).key("issue-form"));
    } else if let Some(text) = &now.notice {
        issues_part =
            issues_part.child(label(text, sans(13.0, 19.5, 400.0), p.danger.c()).wrap().px(INSET).key("issues-notice"));
    }
    issues_part = issues_part.child(if !any_open && now.form.is_none() {
        none(p, empty).key("issues-none")
    } else {
        rows(IssueState::Open).key("issues-open")
    });
    if closed > 0 {
        let glyph = if now.show_closed { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
        issues_part = issues_part.child(
            row()
                .h(32.0)
                .px(INSET)
                .gap(6.0)
                .items_center()
                .child(icon(glyph, 14.0, p.ink3.c()))
                .child(label(format!("{closed} closed"), sans(13.0, 16.0, 500.0), p.ink3.c()))
                .key("issues-closed")
                .on_press(|s: &mut State| s.issues.show_closed = !s.issues.show_closed),
        );
        if now.show_closed {
            issues_part = issues_part.child(rows(IssueState::Closed).key("issues-shut"));
        }
    }

    col().w(width).h_full().border_sides([0.0, 0.0, 0.0, 1.0], p.line.c()).border_layout().child(
        col()
            .key("issues-scroll")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .py(PAD)
            .px(PAD - INSET)
            .gap(22.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(changes_part)
            .child(issues_part),
    )
}

/// `.rail-label`.
fn section_label(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_META, tokens::TYPE_META * 1.5, 500.0), p.ink3.c()).px(INSET)
}

/// `.issues-none`.
fn none(p: &Palette, text: &str) -> El {
    label(text, sans(13.5, 20.25, 400.0), p.ink3.c()).wrap().py(6.0).px(INSET)
}

/// `.issue-row`: the row of a change or an issue. It reaches 10px past the text on each side.
fn line() -> El {
    row().w_full().min_h(36.0).py(6.0).px(10.0).gap(9.0).items_center().radius(tokens::RADIUS_CONTROL)
}

fn meta(p: &Palette, text: impl Into<String>, signal: bool) -> El {
    label(text, sans(12.0, 18.0, 400.0), if signal { p.signal.c() } else { p.ink3.c() })
}

fn change_word(state: ThreadState) -> &'static str {
    match state {
        ThreadState::WaitingOnYou => "Needs you",
        ThreadState::ReadyForReview => "Ready to merge",
        ThreadState::Working => "Working",
        ThreadState::Landing => "Merging",
        ThreadState::Idle => "Open",
        ThreadState::Resolved => "Merged",
    }
}

/// One open change: the thread's title, where it goes and its size.
fn change_row(s: &State, p: &Palette, thread: &ThreadSummary, room: bool) -> El {
    let small = sans(12.0, 18.0, 400.0);
    let sub = match &thread.change {
        None => row().child(label("Pull request on GitHub", small, p.ink3.c())),
        Some(change) => row()
            .child(label(format!("{} · ", change.repository), small, p.ink3.c()))
            .child(label(format!("+{}", change.insertions.0), small, p.signal.c()))
            .child(label(format!(" −{}", change.deletions.0), small, p.danger.c())),
    };
    let glyph = if thread.change.is_some() { &icons::MERGE } else { &icons::PULL_REQUEST };
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(1.0)
        .child(label(&thread.title, sans(13.5, 20.25, 400.0), p.ink.c()).truncate())
        .child(sub);
    let (project_id, thread_id) = (thread.project_id.clone(), thread.id.clone());
    line()
        .key(format!("change-{}", thread.id))
        .hover_fill(p.sunken.c())
        .child(el().w(15.0).center().child(icon(glyph, 15.0, p.ink2.c())))
        .child(text)
        .child(meta(p, change_word(thread.state), thread.state == ThreadState::ReadyForReview))
        .child(meta(p, ago(thread.updated_at.0, s.now), false))
        .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
}

fn status_glyph(p: &Palette, status: Status, thread: Option<&ThreadSummary>) -> El {
    match (status, thread) {
        (Status::Closed, _) => icon(&icons::CHECK_W2, 15.0, p.ink2.c()),
        (Status::Open, _) | (_, None) => el().size(9.0, 9.0).radius(999.0).border(1.5, p.ink3.c()),
        (_, Some(thread)) => state_glyph(thread.state, false, p, p.ink2.c()),
    }
}

fn issue_row(s: &State, p: &Palette, issue: &Issue, thread: Option<&ThreadSummary>, open: bool, room: bool) -> El {
    let status = issues::status(issue, thread);
    let closed = issue.state == IssueState::Closed;
    let title = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(7.0)
        .child(label(format!("#{}", issue.number.0), sans(13.5, 20.25, 400.0), p.ink3.c()))
        .child(
            label(&issue.title, sans(13.5, 20.25, 400.0), if closed { p.ink3.c() } else { p.ink.c() })
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .truncate(),
        );
    let word = match status {
        Status::InProgress => Some(meta(p, "In progress", false)),
        Status::Ready => Some(meta(p, "Ready for review", true)),
        Status::Open | Status::Closed => None,
    };
    let id = issue.id.clone();
    let mut head = line()
        .key(format!("issue-{}", issue.id))
        .child(el().w(15.0).center().child(status_glyph(p, status, thread)))
        .child(title)
        .children(word)
        .child(meta(p, ago(issue.updated_at.0, s.now), false))
        .on_press(move |s: &mut State| issues::toggle(s, &id));
    if !open {
        head = head.hover_fill(p.sunken.c());
    }
    let mut out = col().w_full().radius(tokens::RADIUS_CONTROL).child(head);
    if open {
        out = out.fill(p.sunken.c()).child(detail(s, p, issue, thread, room));
    }
    out
}

/// `.issue-detail`: the description of an open row and what the owner can do with the issue.
fn detail(s: &State, p: &Palette, issue: &Issue, thread: Option<&ThreadSummary>, room: bool) -> El {
    let busy = s.issues.busy;
    let active = thread.is_some_and(|thread| thread.state != ThreadState::Resolved);
    let body = if issue.body.is_empty() {
        label("No description.", sans(13.5, 20.25, 400.0), p.ink3.c())
    } else {
        label(&issue.body, sans(13.5, 20.25, 400.0), p.ink.c()).wrap()
    };
    let link = thread.map(|thread| {
        let (project_id, thread_id) = (thread.project_id.clone(), thread.id.clone());
        row()
            .gap(7.0)
            .items_center()
            .child(icon(&icons::THREAD, 14.0, p.ink2.c()))
            .child(label(&thread.title, sans(13.0, 19.5, 400.0), p.ink2.c()).shrink().min_w(0.0).truncate())
            .key(format!("issue-thread-{}", issue.id))
            .on_press(move |s: &mut State| open_thread(s, room, project_id.clone(), thread_id.clone()))
    });
    let waits = |element: El| if busy { element.opacity(0.45) } else { element };
    let start = (issue.state == IssueState::Open && !active).then(|| {
        let id = issue.id.clone();
        let text = if thread.is_none() { "Start work" } else { "Start again" };
        let start = button(p, text, true, 32.0)
            .key(format!("issue-start-{}", issue.id))
            .help("Start a thread that works on this issue");
        if busy { start.opacity(0.45) } else { start.on_press(move |s: &mut State| issues::start(s, id.clone(), room)) }
    });
    let (id, next) =
        (issue.id.clone(), if issue.state == IssueState::Open { IssueState::Closed } else { IssueState::Open });
    let state = waits(button(p, if next == IssueState::Closed { "Close" } else { "Reopen" }, false, 32.0))
        .key(format!("issue-state-{}", issue.id))
        .on_press(move |s: &mut State| issues::set_state(s, id.clone(), next));
    let id = issue.id.clone();
    let edit = quiet_button(p, "Edit")
        .key(format!("issue-edit-{}", issue.id))
        .on_press(move |s: &mut State, tx: &mut Tx| issues::edit(s, tx, &id));
    let id = issue.id.clone();
    let delete = waits(quiet_button(p, "Delete"))
        .key(format!("issue-delete-{}", issue.id))
        .on_press(move |s: &mut State| issues::delete(s, id.clone()));
    col()
        .w_full()
        .pt(2.0)
        .pr(10.0)
        .pb(12.0)
        .pl(34.0)
        .gap(10.0)
        .child(body)
        .children(link)
        .child(row().pt(4.0).gap(8.0).flex_wrap().children(start).child(state).child(edit).child(delete))
}

/// A field of the form, under its name (`field`).
fn field(p: &Palette, text: &TextEdit, key: &'static str, name: &str, hint: &str, height: f32) -> El {
    let input = text_input(text, sans(13.5, 20.25, 400.0))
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
        .color(p.ink.c());
    let input = if key == "issue-title" {
        input.on_edit(|s: &mut State| s.issues.form.as_mut().map_or(&mut s.unused_edit, |form| &mut form.title))
    } else {
        input.on_edit(|s: &mut State| s.issues.form.as_mut().map_or(&mut s.unused_edit, |form| &mut form.body))
    };
    col().w_full().gap(6.0).child(label(name, sans(14.0, 21.0, 600.0), p.ink.c())).child(input)
}

/// `.issue-form`: title, description, Cancel and Create.
fn form(p: &Palette, open: &Form, notice: Option<&str>, busy: bool) -> El {
    let save = button(p, if open.id.is_none() { "Create issue" } else { "Save issue" }, true, 36.0).key("issue-save");
    col()
        .w_full()
        .pt(4.0)
        .pb(10.0)
        .px(INSET)
        .gap(12.0)
        .child(field(p, &open.title, "issue-title", "Title", "What is wrong, or what do you want?", 36.0))
        .child(field(
            p,
            &open.body,
            "issue-body",
            "Description",
            "Steps, links, what done looks like. The agent reads this.",
            116.0,
        ))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .justify_end()
                .items_center()
                .children(notice.map(|text| {
                    label(text, sans(13.0, 19.5, 400.0), p.danger.c()).grow(1.0).flex_basis(0.0).min_w(0.0).wrap()
                }))
                .child(quiet_button(p, "Cancel").key("issue-cancel").on_press(issues::close_form))
                .child(if busy { save.opacity(0.45) } else { save.on_press(issues::save) }),
        )
}
