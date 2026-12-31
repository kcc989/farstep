//! What agents changed in how agents work (`AgentEdits.ts`): the card in a chat, and the list on
//! Plugins. Each one shows why, the changed lines, and the way back.

use super::parts::Words as _;
use rune::{El, ScrollSpec, col, row};

use super::parts::{button, elevate, label, quiet_button};
use super::prose::written_words;
use crate::app::{GENERAL_SCOPE, State, ago};
use crate::edits;
use crate::generated::contract::{AgentEdit, AgentEditAction, AgentEditRef, AgentEditState};
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// `.agent-edit-lines`: the hunks of a diff, one line each. The fonts have no "⋯" of the web app.
fn lines(p: &Palette, id: &str, patch: &str) -> El {
    let rows = patch.lines().map(|line| {
        let (sign, text) = line.split_at_checked(1).unwrap_or(("", line));
        let hunk = sign == "@";
        let line = row()
            .w_full()
            .min_h(21.0)
            .child(
                label(if hunk { "" } else { sign }, mono(tokens::TYPE_CODE, 21.0, 400.0), p.ink3.c()).w(22.0).pl(8.0),
            )
            .child(
                label(if hunk { "…" } else { text }, mono(tokens::TYPE_CODE, 21.0, 400.0), p.ink.c())
                    .wraps()
                    .grow(1.0)
                    .min_w(0.0),
            );
        match sign {
            "+" => line.fill(p.diff_add.c()),
            "-" => line.fill(p.diff_del.c()),
            _ => line,
        }
    });
    col()
        .key(format!("edit-lines-{id}"))
        .w_full()
        .max_h(360.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().py(4.0).children(rows))
}

fn actions(p: &Palette, edit: &AgentEdit, at: &AgentEditRef) -> Vec<El> {
    let press = |element: El, name: &str, action: AgentEditAction| {
        let at = at.clone();
        element
            .key(format!("edit-{name}-{}", at.edit_id))
            .on_press(move |s: &mut State| edits::decide(s, at.clone(), action))
    };
    match edit.state {
        AgentEditState::Proposed => vec![
            press(quiet_button(p, "Dismiss"), "dismiss", AgentEditAction::Dismiss),
            press(button(p, "Apply", true, 32.0), "apply", AgentEditAction::Apply),
        ],
        AgentEditState::Applied => vec![press(quiet_button(p, "Undo"), "undo", AgentEditAction::Undo)],
        AgentEditState::Dismissed | AgentEditState::Undone => Vec::new(),
    }
}

/// One change. `text` stands in until it is read, and when it is no longer kept.
pub fn card(s: &State, p: &Palette, at: &AgentEditRef, text: &str) -> El {
    let meta = sans(tokens::TYPE_META, 18.75, 400.0);
    let Some(edit) = edits::find(s, at) else { return label(text, meta, p.ink3.c()).wraps() };
    let waits = edit.state == AgentEditState::Proposed;
    // The title says it for one that took effect.
    let state = match edit.state {
        AgentEditState::Proposed => Some("Waits for you"),
        AgentEditState::Applied => None,
        AgentEditState::Dismissed => Some("Dismissed"),
        AgentEditState::Undone => Some("Undone"),
    };
    let when = match ago(edit.at.0, s.now) {
        now if now == "now" => now,
        time => format!("{time} ago"),
    };
    let everywhere = if at.project_id == GENERAL_SCOPE { "All projects · " } else { "" };
    let dot = if state.is_some() { " · " } else { "" };
    let from = format!("{dot}{everywhere}{}, {when}", edit.thread_title);
    let sub = row()
        .w_full()
        .children(state.map(|state| label(state, meta, if waits { p.signal.c() } else { p.ink3.c() })))
        .child(label(from, meta, p.ink3.c()).truncate().min_w(0.0));
    let head = row()
        .w_full()
        .gap(12.0)
        .flex_wrap()
        .items_center()
        .child(
            // In a narrow chat the buttons go under the words.
            col()
                .grow(1.0)
                .flex_basis(180.0)
                .shrink()
                .child(label(&edit.title, sans(14.0, 21.0, 500.0), p.ink.c()).wraps())
                .child(sub),
        )
        .children(actions(p, edit, at));
    let open = s.edits.open.contains(&edit.id);
    let id = edit.id.clone();
    let more = label(if open { "Hide changes" } else { "Show changes" }, meta, p.ink2.c())
        .key(format!("edit-more-{id}"))
        .on_press(move |s: &mut State| edits::toggle_lines(s, &id));
    let failed = s.edits.failed.as_ref().filter(|(id, _)| *id == edit.id);
    let card = col()
        .key(format!("edit-{}", edit.id))
        .w_full()
        .py(12.0)
        .px(14.0)
        .gap(8.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .child(head)
        .child(written_words(&edit.reason, p, sans(14.0, 21.0, 400.0), p.ink2))
        .children(edit.asks.as_ref().filter(|_| waits).map(|asks| label(asks, meta, p.ink3.c()).wraps()))
        .children(failed.map(|(_, reason)| label(reason, meta, p.danger.c()).wraps()))
        .child(row().w_full().child(more))
        .children(open.then(|| lines(p, &edit.id, &edit.patch)));
    elevate(card, p.group)
}

/// All of them for one project, or for the person's general folder.
pub fn view(s: &State, p: &Palette, project_id: Option<&str>) -> Vec<El> {
    let scope = project_id.unwrap_or(GENERAL_SCOPE);
    let muted = |text: &str| label(text, sans(14.0, 21.0, 400.0), p.ink3.c());
    let about = "Agents propose better skills, commands, instructions and buttons as they learn how you work, and hosts that their work needs. Each one waits for you. Controls, keys, people and spending limits are only yours to change.";
    let mut parts = vec![label(about, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps()];
    match s.edits.scopes.get(scope) {
        None => parts.push(muted("Loading")),
        Some(Err(())) => {
            parts.push(super::failed::part(p, "The changes did not load", crate::edits::try_again));
        }
        Some(Ok(edits)) if edits.is_empty() => parts.push(muted("No changes by agents yet.")),
        Some(Ok(edits)) => parts.extend(edits.iter().map(|edit| {
            let at = AgentEditRef { project_id: scope.to_owned(), edit_id: edit.id.clone() };
            card(s, p, &at, &edit.title)
        })),
    }
    parts
}
