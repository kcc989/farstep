//! The tab with the pull requests of a thread (`pullsPage` in `ThreadPage.ts`): a card for each change
//! that it works on, with the checks, the runs of its reviewers and the merge. Below them are the
//! changes that newer work replaced.

use rune::{El, ScrollSpec, Tx, col, el, row};

use super::controls::switch;
use super::merging::{Actions, allowed, card_actions};
use super::parts::{elevate, icon, label};
use super::reviews;
use crate::app::{State, ago};
use crate::changes::{self, Aside};
use crate::generated::contract::{CheckState, MergeRecordAfter, ThreadChange, ThreadSummary};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::reviews::CHECKS;
use crate::theme::sans;
use crate::thread_menu::{auto_fixes, set_auto_fix};

/// What these changes are called: only a Git host has pull requests (`pullsName`).
pub fn name<'a>(all: impl Iterator<Item = &'a ThreadChange>) -> String {
    let urls: Vec<bool> = all.map(|change| change.url.is_some()).collect();
    let word = if urls.contains(&true) { "Pull request" } else { "Change request" };
    format!("{word}{}", if urls.len() == 1 { "" } else { "s" })
}

/// `.thread-pulls`.
pub fn view(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let changes = changes::of(thread);
    let alone = changes.len() == 1;
    let cards = changes.iter().map(|change| card(s, p, thread, change, alone));
    // With several, the merge is of all of them.
    let all = (!alone && changes::has_open(thread)).then(|| {
        let auto = auto_fix_row(s, p, thread);
        surface(p).child(auto).children(card_actions(s, p, thread, Actions::Merge))
    });
    let earlier = changes::earlier_of(thread);
    let heading = (!earlier.is_empty()).then(|| {
        let text = format!("Earlier {}", name(earlier.iter()).to_lowercase());
        el().pt(12.0).child(label(text, sans(tokens::TYPE_META, 18.75, 500.0), p.ink3.c()))
    });
    let column = col()
        .w_full()
        .max_w(760.0)
        .pt(24.0)
        .px(20.0)
        .pb(40.0)
        .gap(16.0)
        .children(cards)
        .children(all.map(|all| elevate(all, p.e1)))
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
    col().w_full().padding(16.0).gap(10.0).radius(tokens::RADIUS_CARD).fill(p.raised.c())
}

/// `.pr-card-head`: which change it is, and where it is. `alone`: the thread changed one repository.
fn head(p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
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

/// `.pr-card-link`: the change on its Git host.
fn host_link(s: &State, p: &Palette, url: &str) -> El {
    let host = url.to_owned();
    let name = match url.split("://").nth(1).and_then(|rest| rest.split('/').next()) {
        Some("github.com") => "GitHub",
        name => name.unwrap_or("the Git host"),
    };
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
    let record = changes::record_of(s.data.merges.as_ref(), thread, change)?;
    let after = match record.after {
        MergeRecordAfter::Pending if record.waits == Some(true) => ", waits for approval",
        MergeRecordAfter::Pending => ", checks run",
        MergeRecordAfter::Passed => ", checks passed",
        MergeRecordAfter::Failed => ", checks failed",
        MergeRecordAfter::Unknown => "",
    };
    let when = ago(record.at.0, s.now);
    let past = if when == "now" { "" } else { " ago" };
    let text = format!("{}{after} · {when}{past}", allowed(&record.allowed));
    Some(label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wrap())
}

/// `.pr-card`: a change that the thread works on.
fn card(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let own = |repository: &Option<Option<String>>| {
        alone || repository.as_ref().and_then(Option::as_ref) == Some(&change.repository)
    };
    let checks: Vec<CheckLine> = match change.url {
        Some(_) => {
            let found = s.data.checks.iter().filter(|check| own(&check.repository));
            found
                .map(|check| {
                    let aside = (check.waits == Some(true)).then_some(Aside::Approval);
                    (check.name.as_str(), check.state, check.seconds.map(|n| n.0), aside)
                })
                .collect()
        }
        None => {
            let found = changes::checks_of(&s.data.change_checks, change);
            let found = found.into_iter().flat_map(|found| &found.checks);
            found
                .map(|check| {
                    let aside = (check.preview == Some(true)).then_some(Aside::Preview);
                    (check.name.as_str(), check.state, check.seconds.map(|n| n.0), aside)
                })
                .collect()
        }
    };
    let actions = if alone { Actions::Both } else { Actions::Review(&change.repository) };
    let auto = alone && change.url.is_some() && changes::has_open(thread);
    let card = surface(p)
        .child(head(p, thread, change, alone))
        .children(alone.then(|| reviews::card_title(s, p, thread)))
        .children(reviews::stats(p, change))
        .children(merged_line(s, p, thread, change))
        .children(card_actions(s, p, thread, actions))
        .children(check_list(s, p, change, &checks))
        .children(reviews::findings(s, p, thread, change))
        .children(super::explain::on_card(s, p, thread, &change.repository))
        .children(auto.then(|| auto_fix_row(s, p, thread)))
        .children(change.url.as_ref().map(|url| host_link(s, p, url)));
    elevate(card, p.e1)
}

/// A change that newer work of the thread replaced: how it ended, and the runs that checked it.
fn earlier_card(s: &State, p: &Palette, thread: &ThreadSummary, change: &ThreadChange, alone: bool) -> El {
    let card = surface(p)
        .child(head(p, thread, change, alone))
        .children(reviews::stats(p, change))
        .children(merged_line(s, p, thread, change))
        .children(super::review::opener_of_earlier(s, p, thread, change))
        .children(reviews::checked_by(s, p, thread, change))
        .children(change.url.as_ref().map(|url| host_link(s, p, url)));
    elevate(card, p.e1)
}

fn check_note(state: CheckState, seconds: Option<f64>, aside: Option<Aside>) -> String {
    match state {
        CheckState::Pending => match aside {
            Some(Aside::Preview) => "Deploying preview".into(),
            Some(Aside::Approval) => changes::WAITS_FOR_APPROVAL.into(),
            None => "Running".into(),
        },
        CheckState::Failure => "Failed".into(),
        CheckState::Neutral => "Skipped".into(),
        _ => match seconds {
            None => String::new(),
            Some(seconds) if seconds < 60.0 => format!("{seconds}s"),
            Some(seconds) => format!("{}m", (seconds / 60.0).round()),
        },
    }
}

/// One check of a change: its name, how it stands, the seconds that it ran, and what it is beside a test.
type CheckLine<'a> = (&'a str, CheckState, Option<f64>, Option<Aside>);

/// `.pr-checks`: the checks by name, and how each one stands.
fn check_rows<'a>(p: &Palette, checks: impl Iterator<Item = &'a CheckLine<'a>>) -> El {
    col().w_full().mt(2.0).gap(6.0).children(checks.map(|(name, state, seconds, aside)| {
        row()
            .gap(8.0)
            .items_center()
            .child(check_glyph(p, *state, &icons::CLOSE_W2))
            .child(label(*name, sans(13.0, 19.5, 400.0), p.ink.c()).grow(1.0).truncate())
            .child(label(check_note(*state, *seconds, *aside), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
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

/// The checks of a change in one line that opens. Those that failed are always on show.
fn check_list(s: &State, p: &Palette, change: &ThreadChange, checks: &[CheckLine]) -> Option<El> {
    if checks.is_empty() {
        return None;
    }
    let states: Vec<_> = checks.iter().map(|(_, state, _, aside)| (*state, *aside)).collect();
    let (state, says) = changes::checks_result(&states);
    let failed = |check: &&CheckLine| check.1 == CheckState::Failure;
    let others = checks.iter().any(|check| !failed(&check));
    let id = format!("{CHECKS}-{}", change.repository);
    let unfolded = s.reviews.is_unfolded(&id);
    let shown = checks.iter().filter(failed).chain(checks.iter().filter(|check| unfolded && !failed(check)));
    let bad = state == CheckState::Failure;
    let glyph = check_glyph(p, state, &icons::FAILED_W2);
    let head = reviews::fold_line(s, p, glyph, "Checks", None, &says, None, bad, others.then_some(id.as_str()));
    Some(reviews::part(p).child(head).children((bad || unfolded).then(|| check_rows(p, shown))))
}

/// `.pr-autofix`: whether the thread fixes failing CI and review comments by itself.
fn auto_fix_row(s: &State, p: &Palette, thread: &ThreadSummary) -> El {
    let on = auto_fixes(thread);
    let id = thread.id.clone();
    let right = s.right;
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
            "CI and comments",
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        )))
        .child(flip)
}
