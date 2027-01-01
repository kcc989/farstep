//! Find (⌘F): marks the words that a person looks for on the side that has the keys, and goes from one
//! match to the next. A view marks its texts as it builds them, in the order in which they are read.
//! In a chat all older messages load first, because only what is here can be found.

use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::Hash;
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use rune::{El, HighlightLayoutBatch, TextEdit, TextHighlight, Tx, memo};

use crate::app::State;
use crate::generated::tokens::Palette;

/// With more messages than this, the marks wait until the person stops typing for a moment: each new
/// word builds all rows again.
const MANY: usize = 300;
const QUIET: Duration = Duration::from_millis(150);
/// What covers the ends of a chat: the bar of Find, and the message box.
const COVERED: [f32; 2] = [64.0, 190.0];

/// The open bar of one side.
pub struct Find {
    pub field: TextEdit,
    /// The words that are marked, as `fold` gives them.
    words: String,
    /// What was typed last, and when.
    typed: (String, Instant),
    /// The match that the person is at: the part of the screen, and which one in it.
    at: Option<(String, usize)>,
    /// They typed something else: go to the nearest match when the marks are there.
    seeks: bool,
    /// The message box had the keys, and gets them back.
    from_box: bool,
    /// Another number for each bar: a row that is kept from an earlier one has old marks.
    id: u64,
    found: RefCell<Found>,
}

impl Find {
    fn new(from_box: bool) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self {
            field: TextEdit::default(),
            words: String::new(),
            typed: (String::new(), Instant::now()),
            at: None,
            seeks: false,
            from_box,
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            found: RefCell::default(),
        }
    }
}

/// What the last build of the view marked.
#[derive(Default)]
struct Found {
    words: String,
    /// The parts of the screen, as they are read. Those beside the chat come after it.
    parts: Vec<String>,
    beside: Vec<String>,
    is_beside: bool,
    counts: HashMap<String, usize>,
    has_bar: bool,
}

impl Found {
    fn note(&mut self, part: &str) {
        let parts = if self.is_beside { &mut self.beside } else { &mut self.parts };
        if parts.last().is_none_or(|last| last != part) {
            parts.push(part.to_owned());
        }
    }

    fn count(&self, part: &str) -> usize {
        self.counts.get(part).copied().unwrap_or_default()
    }

    fn all(&self) -> impl Iterator<Item = (&str, usize)> {
        self.parts.iter().chain(&self.beside).map(|part| (part.as_str(), self.count(part)))
    }

    fn total(&self) -> usize {
        self.all().map(|(_, count)| count).sum()
    }

    fn index_of(&self, (part, nth): &(String, usize)) -> Option<usize> {
        let mut before = 0;
        for (own, count) in self.all() {
            if own == part {
                return (*nth < count).then_some(before + nth);
            }
            before += count;
        }
        None
    }

    fn match_at(&self, mut index: usize) -> Option<(String, usize)> {
        for (part, count) in self.all() {
            if index < count {
                return Some((part.to_owned(), index));
            }
            index -= count;
        }
        None
    }

    /// The first match in `part` or after it, else the last one before it.
    fn near(&self, part: &str) -> Option<(String, usize)> {
        let start = self.all().position(|(own, _)| own == part)?;
        let before: usize = self.all().take(start).map(|(_, count)| count).sum();
        self.match_at(before).or_else(|| self.match_at(before.checked_sub(1)?))
    }
}

/// Text with no difference between large and small letters.
fn fold(text: &str) -> String {
    text.chars().flat_map(|letter| if letter == '\n' { ' ' } else { letter }.to_lowercase()).collect()
}

/// Where `words`, which are folded, stand in `text`.
fn ranges(text: &str, words: &str) -> Vec<Range<usize>> {
    if words.is_empty() {
        return Vec::new();
    }
    if text.is_ascii() {
        return fold(text).match_indices(words).map(|(at, _)| at..at + words.len()).collect();
    }
    // A small letter can have another length than its large one.
    let (mut folded, mut from) = (String::with_capacity(text.len()), Vec::with_capacity(text.len()));
    for (at, letter) in text.char_indices() {
        folded.push_str(&fold(letter.encode_utf8(&mut [0; 4])));
        from.resize(folded.len(), at..at + letter.len_utf8());
    }
    folded.match_indices(words).map(|(at, _)| from[at].start..from[at + words.len() - 1].end).collect()
}

fn open_on(s: &State) -> Option<&Find> {
    s.find.as_ref().filter(|find| !find.words.is_empty())
}

fn key_of(s: &State, part: &str, nth: usize) -> String {
    s.at(&format!("find-{part}-{nth}"))
}

/* ---------- what a view calls ---------- */

/// Before a view is built.
pub fn begin(s: &State) {
    let Some(find) = &s.find else { return };
    let mut found = find.found.borrow_mut();
    found.words.clone_from(&find.words);
    found.parts.clear();
    found.beside.clear();
    found.has_bar = false;
}

/// The marks in the bytes `within` of a text of `part`, of which `count` stand before them.
pub fn marks_in(
    s: &State,
    p: &Palette,
    part: &str,
    count: &mut usize,
    text: &str,
    within: Range<usize>,
) -> Vec<TextHighlight> {
    let Some(find) = open_on(s) else { return Vec::new() };
    let mark = |range| {
        let here = find.at.as_ref().is_some_and(|(own, nth)| own == part && nth == count);
        let mark = if here {
            TextHighlight::new(range, p.signal.c()).color(p.sheet.c())
        } else {
            TextHighlight::new(range, p.signal.c().alpha(0.2))
        };
        // Rune paints a mark with a ring over those with none, and the box of inline code has one.
        let ring = mark.bg;
        let mark = mark.ring(ring, 0.5).radius(2.0).key(key_of(s, part, *count));
        *count += 1;
        mark
    };
    let own = ranges(&text[within.clone()], &find.words).into_iter();
    own.map(|range| range.start + within.start..range.end + within.start).map(mark).collect()
}

/// `part` of the screen has `count` matches.
pub fn note(s: &State, part: &str, count: usize) {
    if let Some(find) = open_on(s) {
        let mut found = find.found.borrow_mut();
        found.counts.insert(part.to_owned(), count);
        found.note(part);
    }
}

/// Marks all texts of a view. `part` names it: no other view of this side has that name.
pub fn mark(s: &State, p: &Palette, part: &str, view: El) -> El {
    if open_on(s).is_none() {
        return view;
    }
    let mut count = 0;
    let view = view.highlight_texts(|text| marks_in(s, p, part, &mut count, text, 0..text.len()));
    note(s, part, count);
    view
}

/// `rune::memo` for a row whose `build` marks it as the part `key`.
pub fn kept(s: &State, key: String, version: impl Hash, build: impl FnOnce() -> El) -> El {
    let Some(find) = open_on(s) else { return memo(key, version, build) };
    let here = find.at.as_ref().filter(|(part, _)| *part == key).map(|(_, nth)| *nth);
    let view = memo(key.clone(), (version, find.id, &find.words, here), build);
    // A row that was kept has the matches that it had.
    find.found.borrow_mut().note(&key);
    view
}

/// Builds what stands beside the chat. It is built first, so that the bar in the chat can count it.
pub fn beside<T>(s: &State, build: impl FnOnce() -> T) -> T {
    let turn = |on| {
        if let Some(find) = &s.find {
            find.found.borrow_mut().is_beside = on;
        }
    };
    turn(true);
    let view = build();
    turn(false);
    view
}

/// Whether the bar still needs a place in this build. The first view that asks has it.
pub fn takes_bar(s: &State) -> bool {
    s.find.as_ref().is_some_and(|find| !std::mem::replace(&mut find.found.borrow_mut().has_bar, true))
}

/// What the bar says beside the field.
pub fn status(s: &State) -> Option<String> {
    let find = open_on(s)?;
    let found = find.found.borrow();
    Some(match found.total() {
        _ if s.data.part.older => "Loading".into(),
        0 => "No results".into(),
        total => match find.at.as_ref().and_then(|at| found.index_of(at)) {
            Some(index) => format!("{} of {total}", index + 1),
            None => format!("{total} found"),
        },
    })
}

/* ---------- what the keys and the bar do ---------- */

/// Opens the bar, or takes the keys back to it with its words selected.
pub fn open(s: &mut State, tx: &mut Tx) {
    if s.beside.is_some() {
        s.side(!s.right).find = None;
    }
    let from_box = s.draft.focused;
    let find = s.find.get_or_insert_with(|| Find::new(from_box));
    let end = find.field.text.len();
    find.field.set_selection(0, end);
    tx.focus(s.at("find"), false);
}

/// An empty bar does not need the rest of the chat.
pub fn searching(s: &State) -> bool {
    s.find.as_ref().is_some_and(|find| !find.field.text.trim().is_empty())
}

/// Opens the bar with `words` in it, for a scene.
pub fn show_now(s: &mut State, words: &str) {
    s.find = Some(Find { field: TextEdit::new(words), ..Find::new(false) });
}

/// Closes the bar of either side.
pub fn close(s: &mut State, tx: &mut Tx) -> bool {
    let right = if s.find.is_some() { s.right } else { !s.right };
    let side = s.side(right);
    let Some(find) = side.find.take() else { return false };
    if find.from_box {
        tx.focus(side.at("composer"), false)
    } else {
        tx.blur()
    }
    true
}

/// The next match, or the one before, round and round. With no bar it opens one.
pub fn step(s: &mut State, tx: &mut Tx, back: bool) {
    let right = if s.find.is_none() && s.beside.as_ref().is_some_and(|other| other.find.is_some()) {
        !s.right
    } else {
        s.right
    };
    let side = s.side(right);
    let Some(find) = &mut side.find else { return open(s, tx) };
    let found = find.found.borrow();
    let total = found.total();
    if total == 0 {
        return;
    }
    let at = match find.at.as_ref().and_then(|at| found.index_of(at)) {
        Some(index) => found.match_at((index + if back { total - 1 } else { 1 }) % total),
        // It is not on show any more, such as in a row that was closed.
        None => find.at.as_ref().and_then(|(part, _)| found.near(part)).or_else(|| found.match_at(0)),
    };
    drop(found);
    find.at = at;
    find.seeks = false;
    go(side, tx);
}

/// Brings the match that the person is at into view.
fn go(s: &State, tx: &mut Tx) {
    let Some((part, nth)) = s.find.as_ref().and_then(|find| find.at.as_ref()) else { return };
    let (key, chat, moved) = (key_of(s, part, *nth), s.at("thread-scroll"), s.place.holds());
    let around = if s.route.is_window() {
        "settings-window".to_owned()
    } else {
        s.at(if crate::page::in_full(s).is_some() { "full" } else { "side" })
    };
    tx.read_highlights_after_layout(
        chat.clone(),
        [key.clone()],
        move |_: &mut State, seen: HighlightLayoutBatch, tx: &mut Tx| {
            let Some((mark, view)) = seen.highlights.first().and_then(Option::as_ref).zip(seen.viewport_rect) else {
                tx.scroll_center_unless_visible_in_instant(around, key);
                return;
            };
            if mark.top() < COVERED[0] || mark.bottom() > view[3] - COVERED[1] {
                moved.set(true);
                tx.release_stick_bottom(chat.clone());
                tx.scroll_center_in_instant(chat, key);
            }
        },
    );
}

/// Goes to the match nearest to where the person is: at the last match, else at what the chat shows.
fn seek(s: &mut State, tx: &mut Tx) {
    let right = s.right;
    let Some(find) = &mut s.find else { return };
    let found = find.found.borrow();
    if let Some(near) = find.at.as_ref().and_then(|(part, _)| found.near(part)) {
        drop(found);
        find.at = Some(near);
        return go(s, tx);
    }
    let all: Vec<(String, usize)> =
        found.all().flat_map(|(part, count)| (0..count).map(move |nth| (part.to_owned(), nth))).collect();
    drop(found);
    let id = find.id;
    let keys: Vec<String> = all.iter().map(|(part, nth)| key_of(s, part, *nth)).collect();
    tx.read_highlights_after_layout(
        s.at("thread-scroll"),
        keys,
        move |s: &mut State, seen: HighlightLayoutBatch, tx: &mut Tx| {
            let in_chat = |index: &usize| seen.highlights[*index].is_some();
            let below = |index: &usize| seen.highlights[*index].as_ref().is_some_and(|mark| mark.top() >= 0.0);
            let nearest = (0..all.len()).find(below).or_else(|| (0..all.len()).rev().find(in_chat));
            let side = s.side(right);
            if let Some(find) = side.find.as_mut().filter(|find| find.id == id) {
                find.at = all.into_iter().nth(nearest.unwrap_or_default());
                go(side, tx);
            }
        },
    );
}

/// Each frame, before the view: takes what was typed, and goes to a match once the view marked it.
pub fn track(s: &mut State, tx: &mut Tx) -> bool {
    let many = s.data.entries.len() > MANY;
    let Some(find) = &mut s.find else { return false };
    let typed = if find.field.text.trim().is_empty() { String::new() } else { fold(&find.field.text) };
    if typed != find.words {
        if typed != find.typed.0 {
            find.typed = (typed.clone(), Instant::now());
        }
        let waits = QUIET.saturating_sub(find.typed.1.elapsed());
        if many && !typed.is_empty() && !waits.is_zero() {
            tx.wake_after(waits);
            return false;
        }
        (find.words, find.seeks) = (typed, true);
        tx.wake_after(Duration::ZERO);
        return true;
    }
    let found = find.found.borrow();
    if found.words != find.words {
        tx.wake_after(Duration::ZERO);
        return false;
    }
    // With no match yet it goes on to look: older messages can still come.
    let goes = find.seeks && found.total() > 0;
    drop(found);
    if goes {
        find.seeks = false;
        seek(s, tx);
    }
    goes
}

#[cfg(test)]
mod tests {
    use super::{Found, fold, ranges};

    #[test]
    fn finds_words_in_any_case_at_their_own_bytes() {
        assert_eq!(ranges("Retry the retry", &fold("RETRY")), [0..5, 10..15]);
        // `İ` is longer as a small letter.
        let text = "İzmir – Ärger ärger";
        let found: Vec<&str> = ranges(text, &fold("ÄRGER")).into_iter().map(|range| &text[range]).collect();
        assert_eq!(found, ["Ärger", "ärger"]);
        assert_eq!(ranges("text", ""), []);
    }

    #[test]
    fn goes_on_from_the_part_that_the_person_is_at() {
        let mut found = Found::default();
        for (part, count) in [("a", 2), ("b", 0), ("c", 1), ("d", 0)] {
            found.note(part);
            found.counts.insert(part.into(), count);
        }
        assert_eq!((found.total(), found.index_of(&("c".into(), 0))), (3, Some(2)));
        assert_eq!(found.near("b"), Some(("c".into(), 0)));
        // Nothing comes after it.
        assert_eq!(found.near("d"), Some(("c".into(), 0)));
        assert_eq!(found.near("gone"), None);
    }
}
