//! The tab with the pull requests of a thread (`pullsPage` in `ThreadPage.ts`), as a Git host shows
//! one: its name, a card with where it stands and the merge, then what it is (`ChangeDetails.ts`).
//! Below them are the changes that newer work replaced.

use super::parts::Words as _;
use rune::{El, ScrollSpec, Span, Tx, col, el, rich, row};

use super::controls::switch;
use super::merging::{allowed, card_merge};
use super::parts::{elevate, icon, label, list_box, spinner, step_link};
use super::prose::message_prose;
use super::{explain, review, reviews};
use crate::app::{State, ago, thread_on_show};
use crate::changes::{self, Aside, Standing};
use crate::generated::contract::{
    ChangeCommit, ChangeRequestBaseState, ChangeRequestState, CheckState, DiffFile, DiffFileStatus, MergeRecordAfter,
    Preview, PreviewState, ThreadChange, ThreadState, ThreadSummary,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::review::Place;
use crate::reviews::CHECKS;
use crate::theme::{mono, sans};
use crate::thread_menu::{auto_fixes, set_auto_fix};
use crate::web::duration;

/// A longer list shows only this many rows until a person opens it.
const ROWS: usize = 8;

/// What these changes are called: only a Git host has pull requests (`pullsName`).
pub fn name<'a>(all: impl Iterator<Item = &'a ThreadChange>) -> String {
    let urls: Vec<bool> = all.map(|change| change.url.is_some()).collect();
    let word = if urls.contains(&true) { "Pull request" } else { "Change request" };
    format!("{word}{}", if urls.len() == 1 { "" } else { "s" })
}

/// `.thread-pulls`.
pub fn view(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let changes = changes::of(thread);
    let parts = match &*changes {
        [] => Vec::new(),
        [only] => {
            let card = surface(p).child(standing(s, p, thread, &changes)).children(rows(s, p, thread, only, true));
            vec![head(s, p, thread, only, true), elevate(card, p.e1), details(s, p, thread, only, true)]
        }
        // With several, the merge is of all of them, and each has its own part.
        several => {
            let auto = changes::has_open(thread).then(|| auto_fix_row(s, p, thread));
            let card = surface(p).child(standing(s, p, thread, &changes)).children(auto);
            let title = thread_title(s, p, thread, None);
            let parts = several.iter().map(|change| part_of_several(s, p, thread, change));
            [title, elevate(card, p.e1)].into_iter().chain(parts).collect()
        }
    };
    let earlier = changes::earlier_of(thread);
    let heading = (!earlier.is_empty()).then(|| {
        let text = format!("Earlier {}", name(earlier.iter()).to_lowercase());
        el().pt(12.0).child(label(text, sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c()))
    });
    let column = col()
        .w_full()
        .max_w(824.0)
        .pt(28.0)
        .px(24.0)
        .pb(48.0)
        .gap(20.0)
        .children(parts)
        .children(heading)
        .children(earlier.iter().rev().map(|change| earlier_card(s, p, thread, change, changes.len() < 2)));
    col()
        .key(s.at("thread-pulls"))
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().items_center().child(column))
}

fn surface(p: &Palette) -> El {
    col().w_full().px(18.0).py(16.0).gap(10.0).radius(tokens::RADIUS_CARD).fill(p.raised.c())
}

/// `.pull-title`: a name, and the number of a change in gray after it.
fn title(p: &Palette, name: &str, number: Option<String>, size: f32) -> El {
    let number = number.map(|number| format!(" #{number}")).unwrap_or_default();
    let gray = Span::new(name.len(), name.len() + number.len()).weight(400.0).color(p.ink3.c());
    rich(format!("{name}{number}"), vec![gray]).font(sans(size, size * 1.3, 600.0)).color(p.ink.c()).wraps()
}

/// The title of the thread. Beside a reviewer's chat it goes to the thread that made the change.
fn thread_title(s: &State, p: &Palette, thread: &ThreadSummary, number: Option<String>) -> El {
    let title = title(p, &thread.title, number, tokens::TYPE_CARD_TITLE);
    if thread_on_show(s).as_ref() == Some(&thread.id) {
        return title;
    }
    step_link(title.key(s.at("card-original")), s, &thread.project_id, &thread.id)
}

/// `.pull-head`: the name of a change with its number, its state, its branches and its size.
fn head(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let counted = change.number.map(|number| number.0.to_string());
    let number = change.url.as_ref().map(|url| changes::number(url).to_string()).or(counted);
    let name = if alone {
        thread_title(s, p, thread, number)
    } else {
        title(p, &change.repository, number, tokens::TYPE_HEADING)
    };
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let glyph = if change.state == ChangeRequestState::Merged { &icons::MERGE_W2 } else { &icons::PULL_REQUEST_W2 };
    let ink = if changes::is_open(change) { p.primary } else { p.ink2 };
    let state = row()
        .h(24.0)
        .px(9.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(icon(glyph, 13.0, ink.c()))
        .child(label(changes::word(thread, change), sans(tokens::TYPE_META, 18.75, 500.0), p.ink2.c()));
    let from = match change.base.as_str() {
        "" => change.branch.clone(),
        base => format!("{} → {base}", change.branch),
    };
    let facts = row()
        .w_full()
        .flex_wrap()
        .items_center()
        .gap(12.0)
        .child(state)
        .child(label(from, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()).min_w(0.0).max_w_full().wraps())
        .children(alone.then(|| label(&change.repository, small, p.ink3.c())))
        .children(reviews::stats(p, change));
    let top = row()
        .w_full()
        .gap(16.0)
        .items_start()
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(name.max_w_full()))
        .children(change.url.as_ref().map(|url| host_button(s, p, url)));
    col().w_full().gap(10.0).child(top).child(facts)
}

/// How the change stands against newer work on its base (`baseNote`). `press`: `merging::press_name`.
fn base_note(change: &ThreadChange, press: Option<&Option<String>>) -> Option<String> {
    let base = &change.base;
    match change.base_state.filter(|_| changes::is_open(change))? {
        ChangeRequestBaseState::Conflict => {
            let what = format!("Conflicts with newer work on {base}.");
            Some(match press {
                None => what,
                Some(None) => format!("{what} Your agent fixes them before the merge."),
                Some(Some(name)) => format!("{what} Your agent fixes them when you press “{name}”."),
            })
        }
        ChangeRequestBaseState::Behind => Some(format!("{base} has newer work. The merge puts the two together.")),
        ChangeRequestBaseState::Current => None,
    }
}

/// `.pull-standing`: where the changes stand, and the merge.
fn standing(s: &State, p: &Palette, thread: &ThreadSummary, all: &[ThreadChange]) -> El {
    let open = changes::has_open(thread);
    let merged = all.iter().any(|change| change.state == ChangeRequestState::Merged);
    let queue = s.data.merges.as_ref().map(|merges| merges.queue.as_slice()).unwrap_or_default();
    let (glyph, ink, text) = if open && super::thread::own_status(s, thread).is_none() {
        // Without its checks, reviews and merges a change looks ready when it is not.
        (&icons::CLOCK_W2, p.ink2, "Loading".to_owned())
    } else if open {
        let (text, stands) = changes::standing(thread, &s.data.change_checks, &s.data.reviews, queue, s.now);
        match stands {
            Standing::Danger => (&icons::FAILED_W2, p.danger, text),
            Standing::Ready => (&icons::CHECK_W2, p.ink2, text),
            Standing::Calm => (&icons::CLOCK_W2, p.ink2, text),
        }
    } else if merged {
        (&icons::MERGE_W2, p.ink2, "Merged".to_owned())
    } else {
        (&icons::CLOSE_W2, p.ink2, "Closed without a merge".to_owned())
    };
    let past = match all {
        [only] if !open => merged_line(s, p, thread, only),
        _ => None,
    };
    let press = super::merging::press_name(s, thread);
    let notes = all.iter().filter_map(|change| {
        let note = base_note(change, press.as_ref())?;
        let ink = if change.base_state == Some(ChangeRequestBaseState::Conflict) { p.ink } else { p.ink2 };
        let note = if all.len() == 1 { note } else { format!("{}: {note}", change.repository) };
        Some(label(note, sans(tokens::TYPE_META, 18.75, 400.0), ink.c()).wraps())
    });
    let words = col()
        .grow(1.0)
        .flex_basis(200.0)
        .min_w(0.0)
        .pt(6.0)
        .gap(2.0)
        .child(label(text, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()).wraps())
        .children(past)
        .children(notes);
    row()
        .w_full()
        .flex_wrap()
        .items_start()
        .gap(10.0)
        .child(el().pt(9.0).child(icon(glyph, 17.0, ink.c())))
        .child(words)
        .children(open.then(|| card_merge(s, p, thread)).flatten())
}

/// The rows of a card that say what holds or helps the merge of one change (`mergeRows`).
fn rows(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> Vec<El> {
    let auto = (alone && changes::has_open(thread)).then(|| auto_fix_row(s, p, thread));
    let open = changes::is_open(change) && thread.state != ThreadState::Resolved;
    let preview = open.then(|| s.change_page.preview(thread, &change.repository)).flatten();
    check_list(s, p, change, alone)
        .into_iter()
        .chain(reviews::findings(s, p, thread, change))
        .chain(preview.and_then(|preview| preview_row(s, p, preview)))
        .chain(auto)
        .collect()
}

/// `.pull-part`: one of several changes of a thread.
fn part_of_several(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange) -> El {
    let rows = merged_line(s, p, thread, change).into_iter().chain(rows(s, p, thread, change, false));
    // The first row has no headline above it, so it has no line either.
    let rows: Vec<El> = rows
        .enumerate()
        .map(|(index, line)| if index == 0 { line.pt(0.0).border_sides([0.0; 4], p.line.c()) } else { line })
        .collect();
    let card = (!rows.is_empty()).then(|| elevate(surface(p).children(rows), p.e1));
    col()
        .w_full()
        .pt(20.0)
        .gap(16.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(head(s, p, thread, change, false))
        .children(card)
        .child(details(s, p, thread, change, false))
}

/// `.pull-heading`: the name of a section, and how many rows it has.
fn section_name(p: &Palette, name: &str, count: usize) -> El {
    row()
        .gap(8.0)
        .items_baseline()
        .child(label(name, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()))
        .children((count > 0).then(|| label(count.to_string(), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())))
}

/// `.pull-none`.
fn quiet(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wraps()
}

/// `.pull-more`: the rest of a long list.
fn more(s: &State, p: &Palette, text: String, list: String) -> El {
    row()
        .w_full()
        .h(38.0)
        .px(14.0)
        .items_center()
        .hover_fill(p.sunken.c())
        .child(label(text, sans(tokens::TYPE_CONTROL, 19.5, 500.0), p.ink2.c()))
        .key(s.at(&format!("whole-{list}")))
        .on_press(move |s: &mut State| {
            s.change_page.whole.insert(list.clone());
        })
}

fn commit_row(s: &State, p: &Palette, commit: &ChangeCommit) -> El {
    let short: String = commit.sha.chars().take(7).collect();
    let age = if commit.at.0 == 0.0 { String::new() } else { ago(commit.at.0, s.now) };
    row()
        .w_full()
        .h(38.0)
        .px(14.0)
        .gap(12.0)
        .items_center()
        .child(label(&commit.title, sans(13.0, 19.5, 400.0), p.ink.c()).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(short, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink3.c()))
        .child(row().min_w(28.0).justify_end().child(label(age, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())))
}

fn file_row(s: &State, p: &Palette, thread: &ThreadSummary, file: &DiffFile, repository: Option<&str>) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let status = match file.status {
        DiffFileStatus::Added => Some("New"),
        DiffFileStatus::Modified => None,
        DiffFileStatus::Removed => Some("Deleted"),
        DiffFileStatus::Renamed => Some("Renamed"),
    };
    let counts = row().gap(8.0).child(label(format!("+{}", file.additions.0), small, p.diff_add_ink.c())).child(label(
        format!("−{}", file.deletions.0),
        small,
        p.danger.c(),
    ));
    let path = label(&file.path, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink.c());
    let line = row()
        .w_full()
        .h(38.0)
        .px(14.0)
        .gap(12.0)
        .items_center()
        .hover_fill(p.sunken.c())
        // The end of a long path says more.
        .child(path.shrink().min_w(0.0).truncate_head())
        .children(status.map(|status| label(status, small, p.ink3.c())))
        .child(el().grow(1.0))
        .child(counts)
        .child(icon(&icons::CHEVRON_RIGHT_W2, 12.0, p.ink3.c()))
        .key(s.at(&format!("file-{}-{}", repository.unwrap_or_default(), file.path)));
    review::opens(line, s, thread, Place::of(repository.map(str::to_owned)))
}

/// What a change is (`ChangeDetails.ts`): its text, its commits and its files.
fn details(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let own = &change.repository;
    let read = s.change_page.about(thread, own);
    let known = read.and_then(|read| read.as_ref().ok());
    // A deployment from before this page gives only the files.
    let about = known.and_then(|known| known.about.as_ref());
    let words = match (read, about) {
        (None, _) => Some(quiet(p, "Loading")),
        (_, Some(about)) if about.description.trim().is_empty() => Some(quiet(p, "No description")),
        (_, Some(about)) => Some(message_prose(s, &about.description, p)),
        _ => None,
    };
    let explained = explain::lines(s, p, thread, Some(own), &s.at("card"));
    let section = || col().w_full().gap(10.0);
    let description = (words.is_some() || explained.is_some()).then(|| {
        let name = words.is_some().then(|| section_name(p, "Description", 0));
        section().children(name).children(words).children(explained)
    });

    // One row over the limit shows whole: the row to open it would take the same room.
    let cut = |list: &str, count: usize| {
        if count > ROWS + 1 && !s.change_page.whole.contains(list) { count - ROWS } else { 0 }
    };
    let commits = about.map(|about| about.commits.as_slice()).unwrap_or_default();
    let commits = (!commits.is_empty()).then(|| {
        let list = format!("commits-{own}");
        let hidden = cut(&list, commits.len());
        let rest = (hidden > 0).then(|| more(s, p, format!("Show {hidden} earlier commits"), list));
        let rows = rest.into_iter().chain(commits[hidden..].iter().map(|commit| commit_row(s, p, commit)));
        section().child(section_name(p, "Commits", commits.len())).child(list_box(p, rows))
    });

    let repository = (!alone).then_some(own.as_str());
    let diff = known.and_then(|known| known.diff.as_ref());
    let count = diff.map_or(change.files.0 as usize, |diff| diff.files.len());
    let list = match (read, diff) {
        (None, _) => quiet(p, "Loading"),
        (_, Some(diff)) if !diff.files.is_empty() => {
            let list = format!("files-{own}");
            let hidden = cut(&list, diff.files.len());
            let shown = diff.files.iter().take(diff.files.len() - hidden);
            let rest = (hidden > 0).then(|| more(s, p, format!("Show {hidden} more files"), list));
            list_box(p, shown.map(|file| file_row(s, p, thread, file, repository)).chain(rest))
        }
        (Some(Err(())), _) => super::failed::part(p, "This change did not load", crate::pulls::try_again),
        _ => quiet(p, known.and_then(|known| known.problem.as_deref()).unwrap_or("No files changed")),
    };
    let cut_off = diff.is_some_and(|diff| diff.truncated).then(|| quiet(p, "Only a part of the files is here."));
    let files = section()
        .child(
            row()
                .w_full()
                .items_center()
                .child(section_name(p, "Files changed", count))
                .child(el().grow(1.0))
                .child(review::opener_of(s, p, thread, repository)),
        )
        .child(list)
        .children(cut_off);
    col().w_full().gap(24.0).children(description).children(commits).child(files)
}

/// `.pr-card-head`: which change it is, and where it is. `alone`: the thread changed one repository.
fn card_head(p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let small = sans(13.0, 19.5, 400.0);
    let name = match (&change.url, change.number) {
        (Some(url), _) if alone => format!("Pull request #{}", changes::number(url)),
        (Some(url), _) => format!("{} #{}", change.repository, changes::number(url)),
        (None, Some(number)) => format!("Change #{} to {}", number.0, change.repository),
        (None, None) => format!("Change to {}", change.repository),
    };
    let from = match change.base.as_str() {
        "" => change.branch.clone(),
        base => format!("{} → {base}", change.branch),
    };
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(icon(&icons::PULL_REQUEST_W2, 14.0, p.ink3.c()))
        .child(label(name, small, p.ink3.c()).help(from).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
        .child(label(changes::word(thread, change), small, p.ink3.c()))
}

/// What the address of a change calls its Git host.
fn host_name(url: &str) -> &str {
    match url.split("://").nth(1).and_then(|rest| rest.split('/').next()) {
        Some("github.com") => "GitHub",
        name => name.unwrap_or("the Git host"),
    }
}

/// The change on its Git host, beside its name.
fn host_button(s: &State, p: &Palette, url: &str) -> El {
    let host = url.to_owned();
    let body = row().h(32.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c());
    elevate(body, p.control)
        .child(label(format!("View on {}", host_name(url)), sans(13.0, 16.0, 500.0), p.ink.c()))
        .child(icon(&icons::EXTERNAL_W2, 12.0, p.ink.c()))
        .key(s.at(&format!("pr-link-{url}")))
        .on_press(move |_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted(&host);
        })
}

/// `.pr-card-link`: the change on its Git host.
fn host_link(s: &State, p: &Palette, url: &str) -> El {
    let host = url.to_owned();
    let name = host_name(url);
    let line = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(label(format!("View on {name}"), sans(13.0, 19.5, 500.0), p.ink.c()).truncate())
        .child(el().grow(1.0))
        .child(icon(&icons::EXTERNAL_W2, 13.0, p.ink3.c()));
    // The whole row is the link, with the space above its words.
    reviews::part(p).child(line).key(s.at(&format!("pr-link-{url}"))).on_press(move |_: &mut State, tx: &mut Tx| {
        let _ = tx.open_url_redacted(&host);
    })
}

/// Who or what allowed the merge of a change, and how the default branch is after it (`mergedLine`).
fn merged_line(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange) -> Option<El> {
    let line = |text: String| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wraps();
    // An older merge, or one on the Git host, has no record in the project.
    let Some(record) = changes::record_of(s.data.merges.as_ref(), thread, change) else {
        return change.merged_by.clone().map(line);
    };
    let after = match record.after {
        MergeRecordAfter::Pending if record.waits == Some(true) => ", waits for approval",
        MergeRecordAfter::Pending => ", checks run",
        MergeRecordAfter::Passed => ", checks passed",
        MergeRecordAfter::Failed => ", checks failed",
        MergeRecordAfter::Unknown => "",
    };
    let when = ago(record.at.0, s.now);
    let past = if when == "now" { "" } else { " ago" };
    Some(line(format!("{}{after} · {when}{past}", allowed(&record.allowed))))
}

/// The checks of one change of a thread. `alone`: the thread changed one repository.
fn checks_of<'a>(s: &'a State, change: &ThreadChange, alone: bool) -> Vec<CheckLine<'a>> {
    let own = |repository: &Option<Option<String>>| {
        alone || repository.as_ref().and_then(Option::as_ref) == Some(&change.repository)
    };
    match change.url {
        Some(_) => {
            let found = s.data.checks.iter().filter(|check| own(&check.repository));
            found
                .map(|check| CheckLine {
                    name: &check.name,
                    state: check.state,
                    seconds: check.seconds.map(|n| n.0),
                    started_at: check.started_at.map(|n| n.0),
                    aside: (check.waits == Some(true)).then_some(Aside::Approval),
                })
                .collect()
        }
        None => {
            let found = changes::checks_of(&s.data.change_checks, change);
            let found = found.into_iter().flat_map(|found| &found.checks);
            found
                .map(|check| CheckLine {
                    name: &check.name,
                    state: check.state,
                    seconds: check.seconds.map(|n| n.0),
                    started_at: check.started_at.map(|n| n.0),
                    aside: (check.preview == Some(true)).then_some(Aside::Preview),
                })
                .collect()
        }
    }
}

/// A change that newer work of the thread replaced: how it ended, and the runs that checked it.
fn earlier_card(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let card = surface(p)
        .child(card_head(p, thread, change, alone))
        .children(reviews::stats(p, change))
        .children(merged_line(s, p, thread, change))
        .children(super::review::opener_of_earlier(s, p, thread, change))
        .children(reviews::checked_by(s, p, thread, change))
        .children(change.url.as_ref().map(|url| host_link(s, p, url)));
    elevate(card, p.e1)
}

/// One check of a change.
struct CheckLine<'a> {
    name: &'a str,
    state: CheckState,
    /// How long it ran, when it ended.
    seconds: Option<f64>,
    /// When it began, while it runs.
    started_at: Option<f64>,
    /// What it is beside a test.
    aside: Option<Aside>,
}

impl CheckLine<'_> {
    /// It does something now: one that waits for a person does not.
    fn runs(&self) -> bool {
        self.state == CheckState::Pending && self.aside != Some(Aside::Approval)
    }

    /// How it goes in words, then how long it ran, or has run until now.
    fn note(&self, now: f64) -> String {
        let word = match (self.state, self.aside) {
            (CheckState::Pending, Some(Aside::Preview)) => "Deploying preview",
            (CheckState::Pending, Some(Aside::Approval)) => changes::WAITS_FOR_APPROVAL,
            (CheckState::Pending, None) => "Running",
            (CheckState::Failure, _) => "Failed",
            (CheckState::Neutral, _) => "Skipped",
            _ => "",
        };
        let time = match self.state {
            CheckState::Pending => self.started_at.filter(|_| self.runs()).map(|at| now - at),
            CheckState::Neutral => None,
            _ => self.seconds.map(|seconds| seconds * 1000.0),
        };
        let time = time.map(duration).unwrap_or_default();
        [word, &time].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("  ")
    }
}

/// `.pr-checks`: the checks by name, and how each one stands.
fn check_rows<'a>(s: &State, p: &Palette, checks: impl Iterator<Item = &'a CheckLine<'a>>) -> El {
    col().w_full().mt(2.0).gap(6.0).children(checks.map(|check| {
        let glyph =
            if check.runs() { spinner(13.0, p, p.ink2.c()) } else { check_glyph(p, check.state, &icons::CLOSE_W2) };
        row()
            .gap(8.0)
            .items_center()
            .child(glyph)
            .child(label(check.name, sans(13.0, 19.5, 400.0), p.ink.c()).grow(1.0).truncate())
            .child(label(check.note(s.now), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
    }))
}

fn check_glyph(p: &Palette, state: CheckState, failed: &'static rune::Icon) -> El {
    let (glyph, color) = match state {
        CheckState::Success => (&icons::CHECK_W2, p.ink2.c()),
        CheckState::Failure => (failed, p.danger.c()),
        CheckState::Pending => (&icons::CLOCK_W2, p.ink2.c()),
        _ => (&icons::ARROW_RIGHT_W2, p.ink2.c()),
    };
    icon(glyph, 13.0, color)
}

/// The checks of a change in one line that opens. The list is open while one runs or after one
/// failed. Those that failed are always on show.
fn check_list(s: &State, p: &Palette, change: &ThreadChange, alone: bool) -> Option<El> {
    let checks = checks_of(s, change, alone);
    if checks.is_empty() {
        let glyph = icon(&icons::CLOCK_W2, 13.0, p.ink2.c());
        let loading = || reviews::fold_line(p, glyph, "Checks", None, "Loading", None, false, None);
        return (!s.data.loaded).then(|| reviews::part(p).child(loading()));
    }
    let states: Vec<_> = checks.iter().map(|check| (check.state, check.aside)).collect();
    let (state, says) = changes::checks_result(&states);
    let failed = |check: &&CheckLine| check.state == CheckState::Failure;
    let others = checks.iter().any(|check| !failed(&check));
    let (bad, runs) = (state == CheckState::Failure, checks.iter().any(CheckLine::runs));
    // A press on an open list is kept under another name, so it does not open the list that ended.
    let by_itself = bad || runs;
    let id = format!("{CHECKS}-{}{}", change.repository, if by_itself { "-shut" } else { "" });
    let unfolded = s.reviews.is_unfolded(&id) != by_itself;
    let shown = checks.iter().filter(failed).chain(checks.iter().filter(|check| unfolded && !failed(check)));
    let glyph = if runs && !bad { spinner(13.0, p, p.ink2.c()) } else { check_glyph(p, state, &icons::FAILED_W2) };
    let head =
        reviews::fold_line(p, glyph, "Checks", None, &says, None, bad, others.then_some((id.as_str(), unfolded)));
    Some(reviews::part(p).child(head).children((bad || unfolded).then(|| check_rows(s, p, shown))))
}

/// The commit that a preview runs, and if it is the newest (`hintOf`).
fn preview_hint(preview: &Preview) -> String {
    let short = |sha: &str| sha.chars().take(7).collect::<String>();
    let runs = short(&preview.sha);
    let newest = preview.head.as_deref().map_or("the newest commit".to_owned(), short);
    let deploy = match preview.state {
        PreviewState::Building => format!("Deploying {newest}"),
        PreviewState::Failed => format!("The deploy of {newest} failed"),
        PreviewState::Ready | PreviewState::None => String::new(),
    };
    if preview.addresses.is_empty() {
        return deploy;
    }
    // A server from before `head` says only by the state that an older commit runs.
    let current = preview.head.as_ref().map_or(preview.state == PreviewState::Ready, |head| *head == preview.sha);
    let first = match (current, &preview.head) {
        (true, Some(_)) => format!("Runs {runs}, the newest commit"),
        (true, None) => format!("Runs {runs}"),
        (false, _) => format!("Out of date: runs {runs}"),
    };
    let second = if current || !deploy.is_empty() || preview.head.is_none() {
        deploy
    } else {
        format!("The newest commit is {newest}")
    };
    let left = if preview.left.is_empty() { String::new() } else { format!("Without {}", preview.left.join(", ")) };
    [first, second, left].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(". ")
}

/// Where the change runs before its merge (`ChangePreview`). `None`: nothing of it deploys.
fn preview_row(s: &State, p: &Palette, preview: &Preview) -> Option<El> {
    let line = row()
        .pt(10.0)
        .gap(12.0)
        .items_center()
        .justify_between()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout();
    let hint = |text: String, color| label(text, sans(tokens::TYPE_META, 18.75, 400.0), color).wraps();
    if preview.state == PreviewState::None && preview.addresses.is_empty() {
        return preview.note.clone().map(|note| line.child(hint(note, p.ink2.c())));
    }
    let failed = preview.state == PreviewState::Failed;
    let several = preview.addresses.len() > 1;
    let open = preview.addresses.iter().enumerate().map(|(index, address)| {
        let url = address.clone();
        let name = if several { format!("Open {}", index + 1) } else { "Open".to_owned() };
        let body = row().h(32.0).px(14.0).gap(6.0).center().radius(tokens::RADIUS_BUTTON).fill(p.raised.c());
        elevate(body, p.control)
            .child(label(name, sans(13.0, 16.0, 500.0), p.ink.c()))
            .child(icon(&icons::EXTERNAL_W2, 12.0, p.ink.c()))
            .key(s.at(&format!("preview-{address}")))
            .on_press(move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&url);
            })
    });
    let text = row()
        .grow(1.0)
        .min_w(0.0)
        .gap(8.0)
        .child(label("Preview", sans(13.0, 19.5, 500.0), p.ink.c()))
        .child(hint(preview_hint(preview), if failed { p.danger.c() } else { p.ink3.c() }));
    Some(line.child(text).child(row().gap(6.0).children(open)))
}

/// `.pr-autofix`: whether the thread fixes failing CI and review comments by itself.
fn auto_fix_row(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let on = auto_fixes(thread);
    let id = thread.id.clone();
    let right = s.right;
    let stored = changes::of(thread).iter().all(|change| change.url.is_none());
    let flip = switch(p, on).key(s.at("auto-fix")).label("Auto-fix").on_press(move |s: &mut State| {
        crate::beside::on_side(s, right, |s| set_auto_fix(s, id.clone(), !on));
    });
    row()
        .pt(10.0)
        .gap(12.0)
        .items_center()
        .justify_between()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .child(row().gap(8.0).items_center().child(label("Auto-fix", sans(13.0, 19.5, 500.0), p.ink.c())).child(label(
            if stored { "Failing checks" } else { "CI and comments" },
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        )))
        .child(flip)
}
