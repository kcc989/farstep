//! Memory (`Memory.ts`): the browser of one scope's topics (list, reader, editor, history,
//! activity), the review of worker changes, and the Memory page of Settings.

use super::parts::Words as _;
use rune::{El, col, el, row, text_input};

use super::controls::switch;
use super::flat::line;
use super::parts::{
    TEXT_BOX, button, elevate, icon, label, quiet_button, segmented, setting_head, window_head, window_page,
};
use super::prose::prose_sized;
use crate::app::{State, ago, resolve_pending};
use crate::generated::contract::{MemoryFile, PendingMemory};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::memory::{
    self, Change, INDEX, Mode, Tab, Topic, change_of, changed_lines, humanize, latest, matches, path_for, plain_line,
    topic_of,
};
use crate::theme::{mix, mono, sans};

const META: f32 = tokens::TYPE_META;

fn small(p: &Palette, text: &str, primary: bool) -> El {
    button(p, text, primary, 32.0)
}

fn add_button(p: &Palette) -> El {
    elevate(row().h(32.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c()), p.control)
        .key("mem-add")
        .child(icon(&icons::PLUS, 14.0, p.ink.c()))
        .child(label("Add memory", sans(13.0, 16.0, 500.0), p.ink.c()))
        .on_press(memory::new_topic)
}

/// `.mem-toolbar`: search, Topics or Activity, Add memory.
fn toolbar(s: &State, p: &Palette) -> El {
    let search = elevate(
        row().grow(1.0).flex_basis(0.0).min_w(0.0).h(36.0).px(12.0).gap(8.0).items_center().fill(p.raised.c()),
        p.control,
    )
    .role(TEXT_BOX)
    .radius(tokens::RADIUS_CONTROL)
    .child(icon(&icons::SEARCH, 15.0, p.ink3.c()))
    .child(
        text_input(&s.memory.query, sans(tokens::TYPE_UI, 21.0, 400.0))
            .key("mem-search")
            .label("Search memory")
            .placeholder("Search memory", p.ink3.c())
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.memory.query)
            .grow(1.0),
    );
    let tabs = segmented(p, &[(Tab::Topics, "Topics"), (Tab::Activity, "Activity")], s.memory.tab, memory::pick_tab);
    row().w_full().gap(10.0).items_center().child(search).child(tabs).child(add_button(p))
}

/// `.mem-row`: a topic in the list.
fn topic_row(p: &Palette, path: &str, topic: &Topic, change: Option<&Change>, selected: bool, now: f64) -> El {
    let picked = path.to_owned();
    let mut title = row().w_full().min_w(0.0).gap(6.0).items_center();
    if topic.is_index {
        title = title.child(icon(&icons::BOOK, 14.0, p.ink3.c()));
    }
    title = title.child(
        label(
            &topic.title,
            sans(tokens::TYPE_CONTROL, 19.5, 500.0),
            if topic.is_index { p.ink3.c() } else { p.ink.c() },
        )
        .grow(1.0)
        .flex_basis(0.0)
        .shrink()
        .truncate(),
    );
    if let Some(change) = change {
        title = title.child(label(ago(change.at, now), sans(META, 18.0, 400.0), p.ink3.c()));
    }
    let body = col()
        .key(format!("mem-row-{path}"))
        .w_full()
        .pt(if topic.is_index { 8.0 } else { 10.0 })
        .pb(10.0)
        .px(12.0)
        .gap(2.0)
        .radius(tokens::RADIUS_BUTTON)
        .child(title)
        .child(label(&topic.description, sans(tokens::TYPE_META, 18.125, 400.0), p.ink3.c()).wraps().max_lines(2))
        .on_press(move |s: &mut State| memory::pick_topic(s, picked.clone()));
    let body = if selected { body.fill(p.bubble.c()) } else { body.hover_fill(p.sunken.c()) };
    if topic.is_index {
        // `.mem-row-index`: a hairline 10px under the last topic, then the row 8px under it.
        col().w_full().pt(10.0).child(el().w_full().h(1.0).fill(p.line.c())).child(body)
    } else {
        body
    }
}

fn dot(p: &Palette, deleted: bool) -> El {
    let base = el().size(7.0, 7.0).mt(6.0).radius(tokens::RADIUS_PILL);
    if deleted { base.border(1.5, p.ink3.c()) } else { base.fill(p.ink3.c()) }
}

/// `.mem-change`: one commit in Activity.
fn change_row(p: &Palette, change: &Change, title: &str, selected: bool, exists: bool, now: f64) -> El {
    let (path, commit) = (change.path.clone(), change.commit.clone());
    let mut line = row()
        .w_full()
        .min_w(0.0)
        .child(label(format!("{} ", change.verb), sans(tokens::TYPE_UI, 21.0, 400.0), p.ink2.c()))
        .child(label(title, sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink.c()).shrink().truncate());
    if !exists {
        line = line.child(label(" (deleted)", sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()));
    }
    let text = col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(1.0).child(line).child(
        row().w_full().child(label(&change.who, sans(META, 18.0, 400.0), p.ink3.c()).truncate()).child(label(
            format!(" · {}", ago(change.at, now)),
            sans(META, 18.0, 400.0),
            p.ink3.c(),
        )),
    );
    let body = row()
        .key(format!("mem-change-{}", change.commit))
        .w_full()
        .py(10.0)
        .px(12.0)
        .gap(10.0)
        .radius(tokens::RADIUS_BUTTON)
        .child(dot(p, change.verb == "Deleted"))
        .child(text)
        .on_press(move |s: &mut State| memory::pick_change(s, path.clone(), commit.clone()));
    if selected { body.fill(p.bubble.c()) } else { body.hover_fill(p.sunken.c()) }
}

fn list_note(p: &Palette, text: impl Into<String>) -> El {
    el().py(16.0).px(12.0).child(label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps())
}

fn hint(p: &Palette, text: impl Into<String>, bad: bool) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), if bad { p.danger.c() } else { p.ink3.c() })
        .grow(1.0)
        .flex_basis(0.0)
        .wraps()
}

fn note(p: &Palette, text: &str) -> El {
    label(text, sans(13.0, 19.5, 400.0), p.ink3.c()).wraps()
}

/// `.mem-action`: a 32px icon button in the reader's head.
fn action(p: &Palette, key: &'static str, glyph: &'static rune::Icon, selected: bool) -> El {
    let base = row().key(key).size(32.0, 32.0).center().radius(tokens::RADIUS_CONTROL);
    if selected {
        base.fill(p.sunken.c()).child(icon(glyph, 15.0, p.ink.c()))
    } else {
        base.hover_fill(p.sunken.c()).child(icon(glyph, 15.0, p.ink3.c()))
    }
}

fn pane_head(p: &Palette, title: &str, actions: Vec<El>) -> El {
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(
            label(title, sans(tokens::TYPE_HEADING, 24.3, 600.0), p.ink.c())
                .grow(1.0)
                .flex_basis(0.0)
                .shrink()
                .truncate(),
        )
        .child(row().gap(2.0).children(actions))
}

/// `.mem-pane-meta`: the path, then who changed the topic last.
fn pane_meta(p: &Palette, path: &str, rest: String) -> El {
    row()
        .w_full()
        .mt(-6.0)
        .mb(4.0)
        .items_center()
        .child(label(path, mono(tokens::TYPE_CODE, 19.531, 400.0), p.ink3.c()).truncate())
        .child(label(rest, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).shrink().truncate())
}

/// `.mem-body-input`: the text of a topic, in a field. It takes no words while a save runs: they would
/// go away with the editor.
fn body_input(s: &State, p: &Palette, monospace: bool, placeholder: &str) -> El {
    let style = if monospace { mono(13.0, 20.8, 400.0) } else { sans(tokens::TYPE_PROSE, 24.8, 400.0) };
    text_input(&s.memory.draft, style)
        .key("mem-body")
        .label("What to remember")
        .w_full()
        .min_h(300.0)
        .grow(1.0)
        .py(12.0)
        .px(14.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| if s.memory.busy { &mut s.unused_edit } else { &mut s.memory.draft })
}

fn foot(p: &Palette, hint_text: El, busy: bool) -> El {
    let save = small(p, "Save", true).key("mem-save");
    let save = if busy { save.opacity(0.45) } else { save.on_press(memory::submit) };
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(hint_text)
        .child(quiet_button(p, "Cancel").key("mem-cancel").on_press(memory::discard))
        .child(save)
}

fn pane_box() -> El {
    col().grow(1.0).flex_basis(0.0).min_w(0.0).pt(20.0).px(28.0).pb(28.0).gap(12.0)
}

/// The form of a new topic: a title, the text, and where it is saved.
fn compose(s: &State, p: &Palette, scoped: bool, taken: &[String]) -> El {
    let title = text_input(&s.memory.title, sans(tokens::TYPE_HEADING, 27.0, 600.0))
        .key("mem-title")
        .label("Title")
        .w_full()
        .placeholder("Title, such as Writing style", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| if s.memory.busy { &mut s.unused_edit } else { &mut s.memory.title });
    let placeholder = if scoped {
        "What should threads in this project remember? Markdown works."
    } else {
        "What should agents remember about you? Markdown works."
    };
    let typed = s.memory.title.text.trim();
    let text = match &s.memory.notice {
        Some(notice) => notice.clone(),
        None if typed.is_empty() => "Agents find it by its title and words.".into(),
        None => format!("Saved as {} and added to the index.", path_for(typed, taken)),
    };
    pane_box().pt(24.0).child(title).child(body_input(s, p, false, placeholder)).child(foot(
        p,
        hint(p, text, false),
        s.memory.busy,
    ))
}

/// `FileHistory`: a file's commits, newest first; pick one to read it and restore it.
fn history(s: &State, p: &Palette, path: &str) -> El {
    let versions: Vec<Change> = s.memory.versions.iter().map(change_of).collect();
    let newest = versions.first().map(|version| version.commit.as_str());
    let showing = s.memory.picked.as_deref();
    let picked = showing.or(newest);
    let mut out = col().w_full().gap(14.0);
    if let Some(notice) = s.memory.history_notice {
        out = out.child(hint(p, notice, false));
    }
    if versions.is_empty() {
        return out.child(note(p, "No history yet."));
    }
    let rows = versions.iter().enumerate().map(|(index, version)| {
        let (file, commit) = (path.to_owned(), version.commit.clone());
        let mut line = row().items_center().child(label(version.verb, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink2.c()));
        if Some(version.commit.as_str()) == newest {
            line = line.child(
                row()
                    .ml(8.0)
                    .py(1.0)
                    .px(7.0)
                    .radius(tokens::RADIUS_PILL)
                    .fill(p.sunken.c())
                    .border(1.0, p.line.c())
                    .child(label("Current", sans(tokens::TYPE_MICRO, 16.5, 400.0), p.ink3.c())),
            );
        }
        let text = col().grow(1.0).min_w(0.0).gap(1.0).child(line).child(label(
            format!("{} · {} ago", version.who, ago(version.at, s.now)),
            sans(META, 18.0, 400.0),
            p.ink3.c(),
        ));
        let body = row()
            .key(format!("mem-version-{}", version.commit))
            .w_full()
            .py(10.0)
            .px(12.0)
            .gap(10.0)
            .radius(tokens::RADIUS_BUTTON)
            .child(dot(p, version.verb == "Deleted"))
            .child(text)
            .on_press(move |s: &mut State| memory::pick_version(s, file.clone(), commit.clone()));
        let body = if Some(version.commit.as_str()) == picked {
            body.fill(p.bubble.c())
        } else {
            body.hover_fill(p.sunken.c())
        };
        // The timeline's line joins each dot to the one above it.
        if index == 0 { body } else { body.child(el().w(1.0).h(18.0).fill(p.line.c()).absolute(15.0, -8.0)) }
    });
    out = out.child(col().w_full().gap(1.0).children(rows));
    let Some(showing) = showing else { return out };
    let Some((_, content)) = s.memory.version.as_ref().filter(|(commit, _)| commit == showing) else { return out };
    let mut view = col()
        .w_full()
        .py(16.0)
        .px(18.0)
        .gap(12.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c());
    match content {
        None => view = view.child(note(p, "The topic was deleted in this version.")),
        Some(content) => {
            view = view.child(prose_sized(&topic_of(path, content).body, p, tokens::TYPE_PROSE));
            if Some(showing) != newest {
                let (file, text) = (path.to_owned(), content.clone());
                let restore = small(p, "Restore this version", true).key("mem-restore");
                let restore = if s.memory.busy {
                    restore.opacity(0.45)
                } else {
                    restore.on_press(move |s: &mut State| memory::restore(s, file.clone(), text.clone()))
                };
                view = view.child(row().w_full().justify_end().child(restore));
            }
        }
    }
    out.child(view)
}

/// The reader (or editor, or history) of the open topic.
fn reader(s: &State, p: &Palette, file: &MemoryFile, change: Option<&Change>) -> El {
    let topic = topic_of(&file.path, &file.content);
    if s.memory.mode == Mode::Edit {
        let text = s.memory.notice.clone().unwrap_or_else(|| "Save keeps the old version in History.".into());
        return pane_box().child(pane_head(p, &topic.title, Vec::new())).child(body_input(s, p, true, "")).child(foot(
            p,
            hint(p, text, s.memory.notice.is_some()),
            s.memory.busy,
        ));
    }
    let in_history = s.memory.mode == Mode::History;
    let content = file.content.clone();
    let (edit_path, history_path) = (file.path.clone(), file.path.clone());
    let mut actions = vec![
        action(p, "mem-edit", &icons::PEN, false)
            .on_press(move |s: &mut State| memory::edit(s, edit_path.clone(), content.clone())),
        action(p, "mem-history", &icons::CLOCK, in_history)
            .on_press(move |s: &mut State| memory::toggle_history(s, history_path.clone())),
    ];
    if !topic.is_index {
        let (path, title, content) = (file.path.clone(), topic.title.clone(), file.content.clone());
        actions.push(action(p, "mem-delete", &icons::TRASH, false).on_press(move |s: &mut State| {
            memory::delete(s, path.clone(), title.clone(), content.clone());
        }));
    }
    let rest =
        change.map(|change| format!(" · updated {} ago by {}", ago(change.at, s.now), change.who)).unwrap_or_default();
    let body = if in_history {
        history(s, p, &file.path)
    } else if topic.body.is_empty() {
        note(p, "This topic is empty.")
    } else {
        prose_sized(&topic.body, p, tokens::TYPE_PROSE)
    };
    pane_box().child(pane_head(p, &topic.title, actions)).child(pane_meta(p, &file.path, rest)).child(body)
}

/// `.mem-empty`: no topic yet.
fn empty_state(p: &Palette, scoped: bool) -> El {
    let sub = if scoped {
        "Threads in this project save facts here as they learn them. You can add one yourself."
    } else {
        "Agents save what they learn about you and how you like work done. You can add something yourself."
    };
    col()
        .max_w(360.0)
        .padding(32.0)
        .gap(6.0)
        .items_center()
        .child(
            row()
                .size(40.0, 40.0)
                .mb(6.0)
                .center()
                .radius(tokens::RADIUS_CARD)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(icon(&icons::BOOK, 20.0, p.ink2.c())),
        )
        .child(label("Nothing remembered yet", sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(label(sub, sans(13.0, 19.5, 400.0), p.ink3.c()).wraps().align(rune::Align::Center).mb(10.0))
        .child(add_button(p))
}

/// `MemoryBrowser`: the memory of the scope on show.
fn browser(s: &State, p: &Palette) -> El {
    let files = memory::files(s);
    let scoped = memory::scope(s).is_some();
    let activity: Vec<Change> = s.data.memory_activity.iter().map(change_of).collect();
    let newest = latest(&activity);
    let query = s.memory.query.text.trim();
    let topics: Vec<(&MemoryFile, Topic)> =
        files.iter().map(|file| (file, topic_of(&file.path, &file.content))).collect();
    let title_of = |path: &str| topics.iter().find(|(file, _)| file.path == path).map(|(_, topic)| topic.title.clone());

    let mut shown: Vec<&(&MemoryFile, Topic)> = topics
        .iter()
        .filter(|(file, topic)| {
            !(file.path == INDEX && query.is_empty()) && (query.is_empty() || matches(file, topic, query))
        })
        .collect();
    shown.sort_by(|a, b| {
        let at = |path: &str| newest.get(path).map_or(0.0, |change| change.at);
        at(&b.0.path).total_cmp(&at(&a.0.path))
    });
    let index = topics.iter().find(|(file, _)| file.path == INDEX);
    let fallback = shown.first().map(|(file, _)| file.path.as_str()).or(index.map(|(file, _)| file.path.as_str()));
    let selected =
        s.memory.selected.as_deref().filter(|path| topics.iter().any(|(file, _)| file.path == *path)).or(fallback);
    let open = selected.and_then(|path| files.iter().find(|file| file.path == path));
    let empty = !files.iter().any(|file| file.path != INDEX);
    let composing = s.memory.mode == Mode::New;

    let learning = s.data.memory_learning.unwrap_or(true);
    let learn = line(
        p,
        None,
        "Learn from threads",
        if scoped {
            "Off. When it is on, a small model saves decisions and facts here from threads that went quiet."
        } else {
            "When a chat goes quiet, a small model saves what you said about how you like work done."
        },
        [switch(p, learning).key("mem-learning").on_press(memory::flip_learning)],
    );
    // For a project the chat turns it off, so only the way back is here.
    let learn = (!scoped || !learning).then_some(learn);
    let mut out = col().w_full().gap(14.0).children(learn).child(toolbar(s, p));

    if let Some(deleted) = &s.memory.deleted {
        out = out.child(
            row()
                .w_full()
                .py(9.0)
                .px(14.0)
                .gap(12.0)
                .items_center()
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(label(format!("Deleted “{}”.", deleted.title), sans(13.0, 19.5, 400.0), p.ink2.c()).truncate())
                .child(
                    super::parts::underlined("Undo", sans(13.0, 19.5, 500.0), p.ink.c())
                        .key("mem-undo")
                        .on_press(memory::undo),
                ),
        );
    } else if let Some(notice) = s.memory.notice.as_ref().filter(|_| !matches!(s.memory.mode, Mode::New | Mode::Edit)) {
        out = out.child(
            row()
                .w_full()
                .py(9.0)
                .px(14.0)
                .radius(tokens::RADIUS_CONTROL)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(label(notice, sans(13.0, 19.5, 400.0), p.danger.c())),
        );
    }

    let split = elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group);
    if empty && !composing && s.memory.tab == Tab::Topics {
        return out.child(split.min_h(320.0).center().child(empty_state(p, scoped)));
    }

    let mut list = col().w(300.0).padding(6.0).gap(1.0).border_sides([0.0, 1.0, 0.0, 0.0], p.line.c()).border_layout();
    if s.memory.tab == Tab::Topics {
        if shown.is_empty() {
            let text =
                if query.is_empty() { "No topics yet.".to_owned() } else { format!("Nothing matches “{query}”.") };
            list = list.child(list_note(p, text));
        }
        for (file, topic) in &shown {
            let on = Some(file.path.as_str()) == selected && !composing;
            list = list.child(topic_row(p, &file.path, topic, newest.get(file.path.as_str()).copied(), on, s.now));
        }
        if let Some((file, topic)) = index.filter(|_| query.is_empty()) {
            let on = Some(file.path.as_str()) == selected && !composing;
            list = list.child(topic_row(p, &file.path, topic, newest.get(file.path.as_str()).copied(), on, s.now));
        }
    } else if activity.is_empty() {
        list = list.child(list_note(p, "No changes yet."));
    } else {
        let wanted = query.to_lowercase();
        for change in &activity {
            let title = title_of(&change.path);
            let text = format!("{} {} {}", change.path, change.who, title.as_deref().unwrap_or("")).to_lowercase();
            if !wanted.is_empty() && !text.contains(&wanted) {
                continue;
            }
            let on = s.memory.mode == Mode::History && s.memory.picked.as_deref() == Some(change.commit.as_str());
            let exists = title.is_some();
            let title = title.unwrap_or_else(|| humanize(&change.path));
            list = list.child(change_row(p, change, &title, on, exists, s.now));
        }
    }

    // A change opened from Activity whose file is gone: its history alone.
    let gone = s
        .memory
        .selected
        .as_deref()
        .filter(|path| s.memory.mode == Mode::History && !topics.iter().any(|(file, _)| file.path == *path));
    let taken = memory::taken(s);
    let pane = if let Some(path) = gone {
        pane_box()
            .child(pane_head(p, &humanize(path), Vec::new()))
            .child(pane_meta(p, path, " · deleted".into()))
            .child(history(s, p, path))
    } else if composing {
        compose(s, p, scoped, &taken)
    } else if let Some(file) = open {
        reader(s, p, file, newest.get(file.path.as_str()).copied())
    } else {
        pane_box().center().child(note(p, "Pick a topic to read it."))
    };
    let inner = row()
        .w_full()
        .min_h(520.0)
        .radius(tokens::RADIUS_CARD)
        .clip_rounded(tokens::RADIUS_CARD)
        .child(list)
        .child(pane);
    out.child(split.child(inner))
}

/// `PendingChanges`: worker threads' changes to general memory, which wait for the owner.
pub fn review(s: &State, p: &Palette) -> El {
    let count = s.data.pending.len();
    let title = if count == 1 { "1 change to review".to_owned() } else { format!("{count} changes to review") };
    let head = row()
        .w_full()
        .gap(8.0)
        .child(el().h(21.0).items_center().child(el().size(8.0, 8.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())))
        .child(setting_head(
            p,
            &title,
            "Worker threads read code and pages you did not write, so what they save here waits for you.",
        ));
    let cards = s.data.pending.iter().map(|change| review_card(s, p, change));
    col().w_full().gap(10.0).child(head).children(cards)
}

fn review_card(s: &State, p: &Palette, change: &PendingMemory) -> El {
    let verb = match (&change.content, &change.previous) {
        (None, _) => "delete",
        (_, None) => "add",
        _ => "change",
    };
    let title = s
        .data
        .general_memory
        .iter()
        .find(|file| file.path == change.path)
        .map(|file| topic_of(&file.path, &file.content).title)
        .unwrap_or_else(|| humanize(&change.path));
    let body = sans(14.0, 21.0, 400.0);
    let strong = sans(14.0, 21.0, 500.0);
    let line = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(&change.thread_title, strong, p.ink.c()).shrink().truncate())
        .child(label(format!(" wants to {verb} "), body, p.ink2.c()))
        // The name of the thread, which can be long, gives way first.
        .child(label(title, strong, p.ink.c()).truncate().max_w_frac(0.5).shrink_by(0.0));
    let head = row().w_full().gap(12.0).items_center().child(line).child(label(
        format!("{} ago", ago(change.at.0, s.now)),
        sans(META, 18.0, 400.0),
        p.ink3.c(),
    ));

    let diff_line = |added: Option<bool>, text: String, first: bool| {
        let style = sans(tokens::TYPE_UI, 21.0, 400.0);
        let mut line = row().w_full().py(7.0).px(12.0).gap(10.0);
        if !first {
            line = line.border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout();
        }
        match added {
            Some(true) => line
                .fill(mix(p.ink, p.raised, 0.04))
                .child(label("+", mono(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).w(10.0))
                .child(label(text, style, p.ink.c()).grow(1.0).flex_basis(0.0).wraps()),
            Some(false) => {
                let end = text.len();
                line.child(label("−", mono(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).w(10.0)).child(
                    label(text, style, p.ink3.c()).grow(1.0).flex_basis(0.0).wraps().strike(
                        0,
                        end,
                        Some(mix(p.ink3, p.raised, 0.6)),
                    ),
                )
            }
            None => line.child(label(text, style, p.ink2.c())),
        }
    };
    let lines: Vec<El> = match &change.content {
        None => {
            let text = format!("The whole topic ({})", change.path);
            let end = text.len();
            vec![row().w_full().py(7.0).px(12.0).child(
                label(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).strike(
                    0,
                    end,
                    Some(mix(p.ink3, p.raised, 0.6)),
                ),
            )]
        }
        Some(content) => {
            let changed = changed_lines(change.previous.as_deref(), Some(content));
            if changed.is_empty() {
                vec![diff_line(None, "No visible change.".into(), true)]
            } else {
                changed
                    .iter()
                    .enumerate()
                    .map(|(index, (added, text))| {
                        let plain = plain_line(text);
                        let shown = if plain.is_empty() { (*text).to_owned() } else { plain };
                        diff_line(Some(*added), shown, index == 0)
                    })
                    .collect()
            }
        }
    };
    let diff = col()
        .w_full()
        .radius(tokens::RADIUS_CONTROL)
        .clip_rounded(tokens::RADIUS_CONTROL)
        .border(1.0, p.line.c())
        .children(lines);

    let (discard_id, approve_id) = (change.id.clone(), change.id.clone());
    let discard = quiet_button(p, "Discard")
        .key(format!("mem-discard-{}", change.id))
        .on_press(move |s: &mut State| resolve_pending(s, discard_id.clone(), false));
    let approve = small(p, "Approve", true)
        .key(format!("mem-approve-{}", change.id))
        .on_press(move |s: &mut State| resolve_pending(s, approve_id.clone(), true));
    elevate(col().w_full().py(14.0).px(16.0).gap(12.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .key(change.id.clone())
        .child(head)
        .child(diff)
        .child(row().w_full().pt(4.0).gap(8.0).justify_end().items_center().child(discard).child(approve))
}

/// Project settings, Memory: what the project's threads know.
pub fn project_view(s: &State, p: &Palette) -> El {
    let sub = "What threads of this project know. They start with the notes that fit their work, look up more \
               when they need it, and save what they learn. The project chat saves your decisions here. Facts about you go in your own memory, in Settings.";
    window_page(window_head(p, "Memory", sub, None), [browser(s, p)])
}

/// Settings, Preferences, Memory: the owner's general memory.
pub fn view(s: &State, p: &Palette) -> El {
    let sub = "What agents know about you, in every project and chat. They start with the notes that fit their \
               work, look up more when they need it, and save what they learn. Every change is kept, so you can undo any of it. Each project also has its own memory \
               in its settings.";
    let review = (!s.data.pending.is_empty()).then(|| review(s, p));
    window_page(window_head(p, "Memory", sub, None), review.into_iter().chain([browser(s, p)]))
}
