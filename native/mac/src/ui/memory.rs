//! Settings, Account, Memory (`Memory.ts`): worker changes to general memory that wait
//! for the owner, and the general memory files.

use rune::{El, col, row};

use super::parts::{button, icon, label, list_box, quiet_button, setting_head};
use crate::app::{State, ago, resolve_pending};
use crate::generated::contract::{MemoryFile, PendingMemory};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// What a memory file is about: its front matter description, else its first line of text.
pub fn summary_of(content: &str) -> String {
    if let Some(description) = content.lines().find_map(|line| line.strip_prefix("description:")) {
        return description.trim().to_owned();
    }
    let line =
        content.lines().map(str::trim).find(|text| !text.is_empty() && *text != "---" && !text.starts_with("name:"));
    line.unwrap_or("").trim_start_matches('#').trim_start().to_owned()
}

/// Lines removed, then lines added, between two versions of a file (`changedLines`).
fn changed_lines(previous: Option<&str>, next: Option<&str>) -> Vec<String> {
    let before: Vec<&str> = previous.unwrap_or("").lines().filter(|line| !line.is_empty()).collect();
    let after: Vec<&str> = next.unwrap_or("").lines().filter(|line| !line.is_empty()).collect();
    let removed = before.iter().filter(|line| !after.contains(line)).map(|line| format!("- {line}"));
    let added = after.iter().filter(|line| !before.contains(line)).map(|line| format!("+ {line}"));
    removed.chain(added).collect()
}

pub fn view(s: &State, p: &Palette) -> El {
    let head =
        col().w_full().child(label("Memory", sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c())).child(
            label(
                "What agents remember about you across every project and chat. Each project also has its own memory, \
             under its settings. Every change is kept in history.",
                sans(13.5, 20.25, 400.0),
                p.ink3.c(),
            )
            .wrap()
            .mt(6.0),
        );
    let mut page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(28.0).child(head);
    if !s.data.pending.is_empty() {
        page = page.child(pending(s, p));
    }
    page = page.child(files(p, &s.data.general_memory));
    col().w_full().h_full().items_center().child(page)
}

fn pending(s: &State, p: &Palette) -> El {
    let cards = s.data.pending.iter().map(|change| pending_card(p, change, s.now));
    col()
        .w_full()
        .gap(12.0)
        .child(setting_head(
            p,
            "Waiting for your approval",
            "Worker threads read code and web pages you did not write, so their changes to general memory wait for you.",
        ))
        .child(col().w_full().gap(10.0).children(cards))
}

fn pending_card(p: &Palette, change: &PendingMemory, now: f64) -> El {
    let diff = match &change.content {
        None => format!("Deletes {}.", change.path),
        Some(content) => {
            let lines = changed_lines(change.previous.as_deref(), Some(content));
            if lines.is_empty() { "No visible change.".into() } else { lines.join("\n") }
        }
    };
    let (reject_id, approve_id) = (change.id.clone(), change.id.clone());
    let reject = quiet_button(p, "Reject").on_press(move |s: &mut State| resolve_pending(s, reject_id.clone(), false));
    let approve =
        button(p, "Approve", true, 36.0).on_press(move |s: &mut State| resolve_pending(s, approve_id.clone(), true));
    col()
        .key(change.id.clone())
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .border(1.0, p.line.c())
        .child(
            row()
                .w_full()
                .gap(12.0)
                .items_center()
                .child(
                    label(format!("{}: {}", change.thread_title, change.message), sans(14.0, 21.0, 400.0), p.ink.c())
                        .grow(1.0)
                        .shrink()
                        .truncate(),
                )
                .child(label(ago(change.at.0, now), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())),
        )
        .child(
            col()
                .w_full()
                .padding(12.0)
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.raised.c())
                .child(label(diff, mono(13.0, 19.5, 400.0), p.ink.c()).wrap()),
        )
        .child(row().w_full().pt(4.0).gap(8.0).justify_end().items_center().child(reject).child(approve))
}

fn files(p: &Palette, files: &[MemoryFile]) -> El {
    let head = row()
        .w_full()
        .items_end()
        .justify_between()
        .gap(16.0)
        .child(setting_head(
            p,
            "General memory",
            "Agents look these up when a task needs them and save what they learn. MEMORY.md is the index.",
        ))
        .child(button(p, "New file", false, 36.0));
    let body = if files.is_empty() {
        label("No memory files yet.", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
    } else {
        list_box(
            p,
            files.iter().map(|file| {
                row()
                    .key(file.path.clone())
                    .w_full()
                    .min_h(52.0)
                    .pt(8.0)
                    .pr(12.0)
                    .pb(8.0)
                    .pl(16.0)
                    .gap(12.0)
                    .items_center()
                    .hover_fill(p.sunken.c())
                    .child(icon(&icons::FILE, 16.0, p.ink3.c()))
                    .child(label(&file.path, mono(13.0, 19.5, 400.0), p.ink.c()).grow(1.0).shrink().truncate())
                    .child(
                        label(summary_of(&file.content), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())
                            .max_w(380.0)
                            .truncate(),
                    )
            }),
        )
    };
    col().w_full().gap(12.0).child(head).child(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summaries_and_diffs() {
        assert_eq!(summary_of("---\nname: x\ndescription: When to read it\n---\n"), "When to read it");
        assert_eq!(summary_of("# Index\n- a"), "Index");
        assert_eq!(changed_lines(Some("a\nb"), Some("a\nc")), ["- b", "+ c"]);
    }
}
