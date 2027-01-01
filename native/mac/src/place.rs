//! Where a chat opens, and which part of it is here. It opens at the first message that the person
//! did not read, with a few that they know above it. Older ones come in pages when they scroll up. The
//! server keeps how far they read, for their other devices too (`Place.ts` and `Feeds.ts` in the web app).

use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rune::{El, IntersectionEntry, IntersectionSpec, ScrollPos, ScrollSource, Tx, el};

use crate::app::{DRAFT_ID, Data, State, Update, apply, entry_id, now_ms, run_jobs, thread_on_show};
use crate::generated::contract::{
    Entry, EntryMessageDirection, ThreadEvent, ThreadEventBeatPart, ThreadEventBeatReplay, WarmThread,
    WarmThreadPayload, WatchThread, WatchThreadPayload, WatchThreadPayloadPart,
};
use crate::generated::num::Num;
use crate::reveal::steady_id;

/// How many messages a chat has above the place where the person stopped, when it opens.
const MESSAGES_ABOVE: usize = 20;
/// With more messages of one turn than this many times that, a part starts within the turn.
const LONG_TURN: usize = 3;
/// Where the first new message stands when a chat opens, in points from the top.
const FROM_TOP: f32 = 160.0;
/// How far above the visible part older messages are asked for, so that a reader does not wait.
const AHEAD: f32 = 1600.0;
/// How often the server hears how far the person read.
const TELL_EVERY: Duration = Duration::from_secs(2);
/// How long after a failure older messages are asked for again.
const AGAIN_MS: f64 = 2000.0;
/// The id of the oldest entry that a thread can have.
const OLDEST: &str = "1";

/// Which part of a transcript is here.
#[derive(Debug, Default, Clone)]
pub struct Part {
    /// Its oldest entry; `None`: the server did not say, so all that it has is here.
    pub from: Option<String>,
    /// There are older entries on the server.
    pub older: bool,
    /// Older entries that the page needs, such as a question that waits.
    pub above: Vec<Entry>,
    /// How many of them stand at the start of `Data::entries`. They get no row of their own.
    pub skip: usize,
    /// The newest entry that the person read before.
    pub read_to: Option<String>,
}

/// A page of older messages.
pub struct Older {
    /// The `from` of the part that they belong above.
    before: String,
    from: String,
    older: bool,
    entries: Vec<Entry>,
}

/// Where the reader is in the chat on show.
#[derive(Default)]
pub struct Place {
    /// It stands where it opens, with all that the server sent.
    opened: bool,
    /// It stands at its place among the messages that this Mac kept. Before that nothing counts as seen.
    placed: bool,
    /// They scrolled, so it does not go to its place any more.
    moved: Rc<Cell<bool>>,
    /// It opened above messages that are new.
    fresh: bool,
    /// The newest entry whose end was on show, and the newest that they had in front of them.
    shown: u64,
    read: u64,
    told: u64,
    told_at: Option<Instant>,
    /// How far below the oldest message that is here they are. `None`: the messages changed, and
    /// the next frame says it.
    down: Rc<Cell<Option<f32>>>,
    loading: bool,
    failed_at: Option<f64>,
    /// They sent a message: they want to see it, and the answer.
    pub to_foot: bool,
    /// The message to go to when it is here.
    show: Option<String>,
    /// What to save to a file when all messages are here.
    pub export: Option<crate::ui::ExportFormat>,
    /// The oldest entry that is here. A connection that is made again asks for all from it on.
    pub from: Arc<Mutex<Option<String>>>,
}

fn seq(id: &str) -> Option<u64> {
    id.parse().ok()
}

/// The number of an entry. A message that the server does not have yet has none.
pub fn seq_of(entry: &Entry) -> Option<u64> {
    seq(steady_id(entry))
}

fn is_stored(entry: &Entry) -> bool {
    !entry_id(entry).starts_with(DRAFT_ID) && seq_of(entry).is_some()
}

/// The newest entry, also one that is still written.
pub fn newest(entries: &[Entry]) -> u64 {
    entries.iter().rev().find_map(seq_of).unwrap_or_default()
}

fn newest_stored(entries: &[Entry]) -> u64 {
    entries.iter().rev().find(|entry| is_stored(entry)).and_then(seq_of).unwrap_or_default()
}

/// Where a part starts that has `MESSAGES_ABOVE` messages: at the start of a turn, so that no step is
/// without the call that it belongs to (`partStart`).
fn part_start(entries: &[Entry]) -> usize {
    let mut said = 0;
    for (index, entry) in entries.iter().enumerate().skip(1).rev() {
        let starts = matches!(
            entry,
            Entry::User { .. } | Entry::Report { .. } | Entry::Message { direction: EntryMessageDirection::In, .. }
        );
        if starts || matches!(entry, Entry::Assistant { .. } | Entry::Message { .. }) {
            said += 1;
        }
        if said >= MESSAGES_ABOVE && (starts || said >= MESSAGES_ABOVE * LONG_TURN) {
            return index;
        }
    }
    0
}

impl Data {
    /// The entries of the part that is here, with no older ones that the page only needs.
    pub fn part_entries(&self) -> &[Entry] {
        &self.entries[self.part.skip.min(self.entries.len())..]
    }

    /// Puts `part` in, with the entries from its start on.
    pub fn set_part(&mut self, mut part: Part, entries: Vec<Entry>) {
        let from = part.from.as_deref().and_then(seq);
        let mut all: Vec<Entry> =
            part.above.iter().filter(|entry| from.is_some_and(|from| seq_of(entry) < Some(from))).cloned().collect();
        part.skip = all.len();
        all.extend(entries);
        self.entries = all.into();
        self.part = part;
    }

    /// Only what the chat opens with: a few messages above the place that the person read to, and the
    /// rest (`opening` in `Transcripts.ts`).
    pub fn opening(&self, read: u64) -> (Part, Vec<Entry>) {
        let entries: Vec<Entry> = self.part_entries().iter().filter(|entry| is_stored(entry)).cloned().collect();
        let read_to = self.part.read_to.as_deref().and_then(seq).unwrap_or_default().max(read);
        let known = entries.iter().take_while(|entry| read_to == 0 || seq_of(entry) <= Some(read_to)).count();
        let start = part_start(&entries[..known]);
        let mut part = Part { read_to: (read_to > 0).then(|| read_to.to_string()), skip: 0, ..self.part.clone() };
        if start > 0 {
            // The server sends the others.
            part.above =
                self.entries.iter().find(|entry| matches!(entry, Entry::User { .. })).cloned().into_iter().collect();
            part.from = Some(entry_id(&entries[start]).to_owned());
            part.older = true;
        }
        (part, entries[start..].to_vec())
    }
}

/// Puts in all that a connection sends at its start, as one step: the chat does not run past while it
/// loads. `again`: the reader is in this chat already, and must not be moved.
pub fn apply_replay(data: &mut Data, part: Option<ThreadEventBeatPart>, events: Vec<ThreadEvent>, again: bool) {
    let rest: Vec<Entry> = data.part_entries().iter().filter(|entry| !is_stored(entry)).cloned().collect();
    let read_to = data.part.read_to.take();
    let told = part.as_ref().and_then(|part| part.read_to.clone());
    let read_to =
        if again || seq(told.as_deref().unwrap_or("0")) <= read_to.as_deref().and_then(seq) { read_to } else { told };
    let (from, older) = match &part {
        Some(part) => (Some(part.from.clone()), part.older),
        None => (None, false),
    };
    let above = part.map(|part| part.above).unwrap_or_default();
    // What is not in it can be gone: a person took back a message while the connection was cut.
    data.set_part(Part { from, older, above, skip: 0, read_to }, Vec::new());

    let (mut came, mut texts) = (Vec::new(), Vec::new());
    for event in events {
        match event {
            ThreadEvent::Appended { entry } => came.push(entry),
            ThreadEvent::Delta { .. } => texts.push(event),
            // It names the lowest entry that was ever taken back. All that the server sent still stands.
            ThreadEvent::Rewound { .. } => {}
            _ => apply(data, event),
        }
    }
    data.making = None;
    let last = came.last().and_then(seq_of);
    let mut at: HashMap<String, usize> = HashMap::new();
    let entries: &mut Vec<Entry> = &mut data.entries;
    for entry in came {
        match at.get(entry_id(&entry)) {
            Some(index) => entries[*index] = entry,
            None => {
                at.insert(entry_id(&entry).to_owned(), entries.len());
                entries.push(entry);
            }
        }
    }
    // The answer in progress, until its complete text is here, and what is not sent yet.
    entries.extend(rest.into_iter().filter(|entry| seq_of(entry).is_none() || seq_of(entry) > last));
    for event in texts {
        apply(data, event);
    }
}

fn apply_older(data: &mut Data, page: Older) -> bool {
    if data.part.from.as_deref() != Some(page.before.as_str()) {
        return false;
    }
    let entries = page.entries.into_iter().chain(data.part_entries().iter().cloned()).collect();
    let part = Part { from: Some(page.from), older: page.older, ..std::mem::take(&mut data.part) };
    data.set_part(part, entries);
    true
}

/// Whether news of an entry is about one that is not here: a reaction to an old message.
pub fn is_older(data: &Data, entry: &Entry) -> bool {
    data.part.older && seq_of(entry).zip(data.part.from.as_deref().and_then(seq)).is_some_and(|(id, from)| id < from)
}

/// The entry of each row. An answered question stands lower than its id says.
fn starts<'a>(ids: impl Iterator<Item = &'a str>) -> Vec<u64> {
    ids.scan(0, |most, id| {
        *most = seq(id).unwrap_or_default().max(*most);
        Some(*most)
    })
    .collect()
}

/// Up to which entry a person has read who sees the end of each row.
pub fn ends<'a>(data: &Data, ids: impl Iterator<Item = &'a str>) -> Vec<u64> {
    let mut end = newest_stored(&data.entries);
    let starts = starts(ids);
    let mut ends = vec![0; starts.len()];
    for (index, start) in starts.iter().enumerate().rev() {
        ends[index] = end;
        if index == 0 || starts[index - 1] < *start {
            end = start.saturating_sub(1);
        }
    }
    ends
}

// Leave the last line clear of the 24px fade above the message box.
const CLEARANCE: f32 = 32.0;

/// A line at the end of a row that says when the person sees it. It has another key when more
/// came to its row, so that it says so again.
pub fn end_mark(s: &State, upto: u64) -> El {
    let right = s.right;
    let mut spec = IntersectionSpec::default();
    spec.root = Some(s.at("thread-scroll"));
    spec.root_margin = [0.0, 0.0, -CLEARANCE, 0.0];
    let key = if s.place.placed { format!("end-{upto}") } else { format!("early-end-{upto}") };
    el().key(key).w_full().h(0.0).on_intersection(spec, move |s: &mut State, seen: IntersectionEntry, tx: &mut Tx| {
        tx.live_only();
        let place = &mut s.side(right).place;
        if seen.is_intersecting && place.placed {
            place.shown = place.shown.max(upto);
            tx.wake_after(Duration::ZERO);
        }
    })
}

/// What the scroll box of a chat tells: that the reader moves it, and that they come near its top.
pub fn watched(s: &State, scroll: El) -> El {
    let (moved, down) = (s.place.moved.clone(), s.place.down.clone());
    scroll
        .pb(CLEARANCE)
        .on_scroll_offset(move |at: ScrollPos| {
            down.set(Some(at.offset[1]));
            if matches!(at.source, ScrollSource::Direct | ScrollSource::Momentum) {
                moved.set(true);
            }
        })
        // `track` looks at `down` after this.
        .on_near_top(AHEAD, |_: &mut State, _| {})
}

/// The part on show has another start now.
pub fn starts_at(s: &mut State) {
    *s.place.from.lock().unwrap_or_else(|broken| broken.into_inner()) = s.data.part.from.clone();
}

/// Another chat opens.
pub fn reset(s: &mut State) {
    s.place = Place::default();
}

/// The reader went up from the newest message, or came back. Which entries are not new to them.
pub fn left_foot(s: &State) -> u64 {
    if s.place.fresh && !s.place.moved.get() { 0 } else { newest(&s.data.entries) }
}

/// The newest entry that the person has read here.
pub fn read(s: &State) -> u64 {
    if s.behind { s.place.read } else { s.place.read.max(s.place.shown) }
}

fn is_followed(s: &State) -> bool {
    thread_on_show(s).is_some() && !crate::reviews::read_only(s)
}

/// Tells the server how far the person has read.
fn tell(s: &mut State) {
    let Some(thread_id) = thread_on_show(s).filter(|_| is_followed(s) && s.live.waker().is_some()) else { return };
    let before = s.data.part.read_to.as_deref().and_then(seq).unwrap_or_default();
    if s.place.read <= s.place.told.max(before) {
        return;
    }
    s.place.told = s.place.read;
    s.place.told_at = Some(Instant::now());
    let read_to = Some(s.place.read.to_string());
    crate::config::spawn(move || {
        // One that fails is made good by the next: the place only goes on.
        // With `read`, no server starts the workspace for this.
        let _ = client().call::<WarmThread>(&WarmThreadPayload { thread_id, read: Some(Num(0.0)), read_to });
    });
}

fn client() -> crate::rpc::Client {
    crate::app::client()
}

/// The person leaves the chat: the server hears the rest.
pub fn leave(s: &mut State) {
    if s.place.opened {
        s.place.read = read(s);
        tell(s);
    }
}

/// Opens the chat at its place: before the first message that is new, or at its end.
fn open(s: &mut State, tx: &mut Tx) {
    let read_to = s.data.part.read_to.as_deref().and_then(seq).filter(|_| is_followed(s));
    let first = read_to.and_then(|read_to| {
        let ids = crate::ui::row_ids(s);
        let at = starts(ids.iter().map(String::as_str)).iter().position(|start| *start > read_to)?;
        ids.into_iter().nth(at)
    });
    s.place.fresh = first.is_some();
    match first {
        // It stops at the end when little is new.
        Some(id) => tx.scroll_key_to(s.at(&format!("row-{id}")), FROM_TOP),
        None => tx.scroll_to_bottom_instant(s.at("thread-scroll")),
    }
}

/// Goes to a message of the chat on show. One that is not here loads first, with all down from it.
pub fn show(s: &mut State, tx: &mut Tx, id: &str) {
    if s.data.part.older && seq(id) < s.data.part.from.as_deref().and_then(seq) {
        s.place.show = Some(id.to_owned());
        load(s, Some(id.to_owned()));
    } else {
        tx.scroll_center_in(s.at("thread-scroll"), format!("msg-{id}"));
    }
}

impl Place {
    /// Set it when something else than the reader moves the chat: then it does not go to its place.
    pub fn holds(&self) -> Rc<Cell<bool>> {
        self.moved.clone()
    }
}

/// Loads all older messages.
pub fn load_all(s: &mut State) {
    load(s, Some(OLDEST.into()));
}

/// Loads a page of older messages, or all down from the entry `to`.
fn load(s: &mut State, to: Option<String>) {
    let (Some(thread_id), Some(before)) = (thread_on_show(s), s.data.part.from.clone()) else { return };
    if s.place.loading || !s.data.part.older {
        return;
    }
    s.place.loading = true;
    s.place.failed_at = None;
    run_jobs(s, move |client, send| {
        let part = WatchThreadPayloadPart { from: to, before: Some(before.clone()) };
        let payload = WatchThreadPayload { thread_id, beats: Some(true), part: Some(part) };
        let (mut came, mut entries, mut complete) = (None, Vec::new(), false);
        let _ended = client.stream::<WatchThread>(&payload, |event| match event {
            ThreadEvent::Beat { replay: Some(ThreadEventBeatReplay::Ended), .. } => {
                complete = true;
                false
            }
            ThreadEvent::Beat { part, .. } => {
                came = came.take().or(part);
                true
            }
            ThreadEvent::Appended { entry } => {
                entries.push(entry);
                true
            }
            _ => true,
        });
        let page = came.filter(|_| complete).map(|part| Older { before, from: part.from, older: part.older, entries });
        send(Update::Older(page));
    });
}

/// A long answer can fill a part without a user message or report. Hold a real row, not
/// an entry that might be inside a group. The first row can join a group or gain a gap.
fn hold_row(s: &State) -> Option<String> {
    let rows = crate::ui::row_ids(s);
    let mut keyed = rows.iter().filter(|id| !id.is_empty());
    let first = keyed.next();
    keyed.next().or(first).map(|id| s.at(&format!("row-{id}")))
}

/// A page came, or not (`None`).
pub fn take(s: &mut State, tx: &mut Tx, page: Option<Older>) {
    s.place.loading = false;
    let Some(page) = page else {
        s.place.failed_at = Some(now_ms());
        return;
    };
    let row = hold_row(s);
    if apply_older(&mut s.data, page) {
        // Rows that come in above must not grow in: that moves the text.
        s.opening = crate::reveal::Opening::default();
        s.place.down.set(None);
        starts_at(s);
        tx.wake_after(Duration::ZERO);
        if let Some(row) = row {
            tx.keep_on_screen(row);
        }
    }
}

/// After the updates of a frame: opens the chat, and gets what the reader wants next.
pub fn track(s: &mut State, tx: &mut Tx, changed: bool) {
    if thread_on_show(s).is_none() {
        return;
    }
    if std::mem::take(&mut s.place.to_foot) {
        s.place.moved.set(true);
        tx.scroll_to_bottom_instant(s.at("thread-scroll"));
    }
    if !s.place.opened && !s.data.entries.is_empty() && (changed || s.settled || !s.place.placed) {
        if !s.place.moved.get() {
            open(s, tx);
        }
        s.place.opened = s.settled;
        s.place.placed = true;
        s.place.down.set(None);
        tx.wake_after(Duration::ZERO);
    }
    if !s.place.opened {
        return;
    }
    if !s.place.loading {
        let from = s.data.part.from.as_deref().and_then(seq);
        let here = !s.data.part.older || s.place.show.as_deref().and_then(seq) >= from;
        if here && let Some(id) = s.place.show.take() {
            tx.scroll_center_in_instant(s.at("thread-scroll"), format!("msg-{id}"));
        }
        if !s.data.part.older
            && let Some(format) = s.place.export.take()
        {
            crate::ui::save_export(s, tx, format);
        }
    }
    let waits = s.place.failed_at.map_or(0.0, |at| at + AGAIN_MS - now_ms());
    let near = s.place.down.get().is_some_and(|down| down < AHEAD);
    // Find looks in all messages.
    let all = s.place.export.is_some() || crate::find::searching(s);
    let wanted = near || s.place.show.is_some() || all;
    if wanted && s.data.part.older && !s.place.loading {
        if waits > 0.0 {
            tx.wake_after(Duration::from_millis(waits as u64 + 10));
        } else {
            let to = if all { Some(OLDEST.into()) } else { s.place.show.clone() };
            load(s, to);
        }
    }
}

/// The person has read what is on show in the front window.
pub fn note(s: &mut State, tx: &mut Tx) {
    for right in [false, true] {
        if s.right != right && s.beside.is_none() {
            continue;
        }
        let behind = s.behind;
        let side = s.side(right);
        if behind || !side.place.opened || side.place.shown <= side.place.told {
            continue;
        }
        side.place.read = side.place.read.max(side.place.shown);
        match side.place.told_at.map(|at| at.elapsed()) {
            Some(since) if since < TELL_EVERY => tx.wake_after(TELL_EVERY - since),
            _ => tell(side),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Older, apply_older, apply_replay, ends};
    use crate::app::{Data, apply, entry_id};
    use crate::generated::contract::{Entry, ThreadEvent, ThreadEventBeatPart};

    fn said(id: u64) -> Entry {
        serde_json::from_value(serde_json::json!({ "_tag": "User", "id": id.to_string(), "at": 1, "text": "Hi" }))
            .unwrap()
    }

    fn events(ids: std::ops::RangeInclusive<u64>) -> Vec<ThreadEvent> {
        ids.map(|id| ThreadEvent::Appended { entry: said(id) }).collect()
    }

    fn part(from: u64, read_to: u64, above: Vec<Entry>) -> Option<ThreadEventBeatPart> {
        Some(ThreadEventBeatPart { from: from.to_string(), older: from > 1, read_to: Some(read_to.to_string()), above })
    }

    fn ids(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(entry_id).collect()
    }

    #[test]
    fn a_part_and_the_older_pages_lose_no_message() {
        let mut data = Data::default();
        apply_replay(&mut data, part(50, 60, vec![said(1), said(40)]), events(50..=70), false);
        assert_eq!((ids(&data.entries)[..3].to_vec(), data.part_entries().len()), (vec!["1", "40", "50"], 21));

        let page = |before: &str| Older {
            before: before.into(),
            from: "30".into(),
            older: true,
            entries: (30..50).map(said).collect(),
        };
        assert!(apply_older(&mut data, page("50")));
        // The same page twice, or one for another start, changes nothing.
        assert!(!apply_older(&mut data, page("50")));
        assert_eq!((ids(&data.entries)[..3].to_vec(), data.part_entries().len()), (vec!["1", "30", "31"], 41));

        // The connection is made again: the older messages and the place stay, and the new ones come.
        apply_replay(&mut data, part(30, 70, vec![said(1)]), events(30..=72), true);
        assert_eq!((data.part_entries().len(), data.part.read_to.as_deref()), (43, Some("60")));

        // A message was taken back that is above the part: all here came after it.
        let mut later = data.clone();
        apply(&mut later, ThreadEvent::Rewound { from: "20".into() });
        assert!(later.part_entries().is_empty());

        // What is kept starts a few messages above the place, and has all below it.
        let (kept, entries) = data.opening(65);
        assert_eq!((kept.from.as_deref(), kept.read_to.as_deref()), (Some("46"), Some("65")));
        assert_eq!((entries.len(), kept.older), (27, true));

        // A server that knows no parts sends all.
        apply_replay(&mut data, None, events(1..=72), true);
        assert_eq!((data.entries.len(), data.part.older), (72, false));
        assert_eq!(ends(&data, ["1", "70", "threads"].into_iter()), [69, 72, 72]);
    }

    #[test]
    fn find_holds_a_row_even_when_only_the_agent_spoke() {
        let mut s = crate::app::State::default();
        let answers = (50..=70).map(|id| {
            serde_json::from_value(serde_json::json!({
                "_tag": "Assistant", "id": id.to_string(), "at": 1, "text": "Still looking."
            }))
            .unwrap()
        });
        s.data.set_part(super::Part { from: Some("50".into()), older: true, ..Default::default() }, answers.collect());
        crate::find::open(&mut s, &mut rune::Tx::default());
        assert!(!crate::find::searching(&s));
        crate::find::show_now(&mut s, "looking");
        assert!(crate::find::searching(&s));
        let held = super::hold_row(&s).unwrap();
        let page = Older { before: "50".into(), from: "1".into(), older: false, entries: (1..50).map(said).collect() };
        assert!(apply_older(&mut s.data, page));
        assert!(crate::ui::row_ids(&s).iter().any(|id| format!("row-{id}") == held));
    }

    #[test]
    fn a_rewind_takes_out_only_what_it_took_back() {
        let rewound = |from: &str| ThreadEvent::Rewound { from: from.into() };
        let mut data = Data::default();
        apply_replay(&mut data, part(50, 60, vec![said(1), said(40)]), events(50..=55), false);

        // Rewound at 30 long ago, and at 54 while this Mac was offline.
        let replay = std::iter::once(rewound("30")).chain(events(50..=53)).chain(events(56..=57)).collect();
        apply_replay(&mut data, part(50, 60, vec![said(1), said(40)]), replay, true);
        assert_eq!(ids(&data.entries), ["1", "40", "50", "51", "52", "53", "56", "57"]);
        assert_eq!(ids(data.part_entries())[0], "50");

        // One above the part, while the chat is open: the message that comes next has a row.
        apply(&mut data, rewound("20"));
        apply(&mut data, ThreadEvent::Appended { entry: said(58) });
        assert_eq!((ids(&data.entries), ids(data.part_entries())), (vec!["1", "58"], vec!["58"]));
    }
}
