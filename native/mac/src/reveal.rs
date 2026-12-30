//! How an answer appears while the model writes it (`Reveal.ts`, `LiveText.ts` and the paced
//! view of `Feeds.ts` in the web app). Text comes in clumps; it is shown at a speed that
//! changes slowly, in whole words, and half-written Markdown shows as what it becomes.

use crate::app::{DRAFT_ID, entry_id};
use crate::generated::contract::Entry;

/// How far behind the newest text the shown text stays, in seconds, and the same once the
/// answer is complete.
const BEHIND: f64 = 0.45;
const BEHIND_ENDED: f64 = 0.14;
/// How slowly the speed follows the arrival rate, in seconds.
const SPEED_EASE: f64 = 0.3;
/// The slowest speeds, in characters a second.
const MIN_SPEED: f64 = 40.0;
const MIN_SPEED_ENDED: f64 = 400.0;
/// The longest step one frame may stand for, in seconds.
const MAX_FRAME: f64 = 1.0;
/// The longest run without a space that waits to be whole.
const LONGEST_WORD: usize = 24;
/// An answer longer than this when it is first seen was not written just now.
const JOINED_LATE: usize = 400;
/// How long the text may stop before the page says what else goes on, in seconds.
const QUIET_AFTER: f64 = 1.2;

/// The answer in progress, or the one that has just ended.
pub struct Answer {
    /// The entry's id, without the draft's prefix.
    id: String,
    /// How much of its text is out, in bytes.
    shown: f64,
    speed: f64,
    arrived: usize,
    /// The clock at the last step, and when text last arrived or came out.
    stepped: f64,
    moved: f64,
    /// The text has stopped for a while: the model does something else now.
    pub quiet: bool,
}

/// How long the entries a thread already had take to come, in seconds.
const OPENS_IN: f64 = 0.7;

/// Whether the thread on show is still filling with what it had before it was opened.
#[derive(Default)]
pub enum Opening {
    #[default]
    Waiting,
    Since(f64),
    Done,
}

impl Opening {
    pub fn is_done(&self) -> bool {
        matches!(self, Self::Done)
    }

    /// Moves on to `clock`, once `started` (the first entries came). Returns whether it is done
    /// just now, and how long to wait for that.
    pub fn track(&mut self, started: bool, clock: f64) -> (bool, Next) {
        match *self {
            Self::Waiting if started => {
                *self = Self::Since(clock);
                (false, Next::After(OPENS_IN))
            }
            Self::Since(first) if clock - first >= OPENS_IN => {
                *self = Self::Done;
                (true, Next::Nothing)
            }
            Self::Since(first) => (false, Next::After(OPENS_IN - (clock - first))),
            Self::Waiting | Self::Done => (false, Next::Nothing),
        }
    }
}

/// When `track` has to run again.
#[derive(Debug, PartialEq)]
pub enum Next {
    Frame,
    After(f64),
    Nothing,
}

/// The entry's id as the server writes it, for a draft too: the key it has in the view, so
/// that the stored answer takes the draft's place without a new start.
pub fn steady_id(entry: &Entry) -> &str {
    let id = entry_id(entry);
    id.strip_prefix(DRAFT_ID).unwrap_or(id)
}

fn is_draft(entry: &Entry) -> bool {
    entry_id(entry).starts_with(DRAFT_ID)
}

/// The answer's place, its text, and whether the text is complete.
fn find<'a>(answer: &Answer, entries: &'a [Entry]) -> Option<(usize, &'a str, bool)> {
    entries.iter().enumerate().rev().find_map(|(index, entry)| match entry {
        Entry::Assistant { text, .. } if steady_id(entry) == answer.id => {
            Some((index, text.as_str(), !is_draft(entry)))
        }
        _ => None,
    })
}

/// Lets the text go on to `clock` (seconds). Returns whether what shows may have changed.
pub fn track(answer: &mut Option<Answer>, entries: &[Entry], clock: f64) -> (bool, Next) {
    if let Some(Entry::Assistant { text, .. }) = entries.last().filter(|entry| is_draft(entry)) {
        let id = steady_id(&entries[entries.len() - 1]);
        if answer.as_ref().is_none_or(|known| known.id != id) {
            let shown = if text.len() > JOINED_LATE { text.len() as f64 } else { 0.0 };
            *answer = Some(Answer {
                id: id.to_owned(),
                shown,
                speed: 0.0,
                arrived: 0,
                stepped: clock,
                moved: clock,
                quiet: false,
            });
        }
    }
    let Some(now) = answer.as_mut() else { return (false, Next::Nothing) };
    let Some((_, text, ended)) = find(now, entries) else {
        *answer = None;
        return (true, Next::Nothing);
    };
    if text.len() != now.arrived {
        now.arrived = text.len();
        now.moved = clock;
        now.quiet = false;
    }
    let elapsed = (clock - now.stepped).clamp(0.0, MAX_FRAME);
    now.stepped = clock;
    let left = text.len() as f64 - now.shown;
    if left > 0.0 {
        let before = cut_at(text, now.shown, ended);
        let wanted = left / if ended { BEHIND_ENDED } else { BEHIND };
        let eased = if ended { 1.0 } else { 1.0 - (-elapsed / SPEED_EASE).exp() };
        now.speed += (wanted - now.speed) * eased;
        let step = now.speed.max(if ended { MIN_SPEED_ENDED } else { MIN_SPEED }) * elapsed;
        now.shown = (now.shown + step).min(text.len() as f64);
        now.moved = clock;
        let done = now.shown >= text.len() as f64;
        let changed = done || cut_at(text, now.shown, ended) != before;
        return (changed, if done { Next::After(QUIET_AFTER) } else { Next::Frame });
    }
    now.shown = text.len() as f64;
    if now.quiet {
        return (false, Next::Nothing);
    }
    let rest = QUIET_AFTER - (clock - now.moved);
    if rest > 0.0 {
        return (false, Next::After(rest));
    }
    if ended {
        *answer = None;
    } else {
        now.quiet = true;
    }
    (true, Next::Nothing)
}

/// The id of the answer that is being written, unless its text has stopped.
pub fn writing<'a>(answer: &'a Option<Answer>, entries: &[Entry]) -> Option<&'a str> {
    let answer = answer.as_ref().filter(|answer| !answer.quiet)?;
    let (index, text, _) = find(answer, entries)?;
    // Once something follows the answer, that is what happens now.
    (answer.shown < text.len() as f64 || index + 1 == entries.len()).then_some(answer.id.as_str())
}

/// The entries as they show: the answer as far as it is out, and nothing after it until then.
#[derive(Clone, Copy)]
pub struct Shown<'a> {
    pub entries: &'a [Entry],
    /// The answer that is not all out, and its text so far.
    cut: Option<(&'a Entry, &'a str)>,
}

impl<'a> Shown<'a> {
    pub fn all(entries: &'a [Entry]) -> Self {
        Self { entries, cut: None }
    }

    /// The text of the answer `entry`, which is `full` when all of it is out. `None`: nothing is.
    pub fn text(&self, entry: &Entry, full: &'a str) -> Option<&'a str> {
        match self.cut {
            Some((cut, text)) if std::ptr::eq(cut, entry) => Some(text).filter(|text| !text.is_empty()),
            _ => Some(full),
        }
    }

    /// The same for a part of the entries.
    pub fn part(self, part: std::ops::Range<usize>) -> Self {
        let end = part.end.min(self.entries.len());
        Self { entries: &self.entries[part.start.min(end)..end], ..self }
    }
}

pub fn shown<'a>(answer: &Option<Answer>, entries: &'a [Entry]) -> Shown<'a> {
    let Some(answer) = answer else { return Shown::all(entries) };
    let Some((index, full, ended)) = find(answer, entries) else { return Shown::all(entries) };
    let cut = cut_at(full, answer.shown, ended || answer.quiet);
    if cut == full.len() {
        return Shown::all(entries);
    }
    let end = if answer.shown >= full.len() as f64 { entries.len() } else { index + usize::from(cut > 0) };
    Shown { entries: &entries[..end], cut: Some((&entries[index], &full[..cut])) }
}

/// Where to cut `text` when `shown` bytes are out: at the end of a whole word, so no word
/// starts on one line and jumps to the next as it grows. `whole` takes the last word as it is.
fn cut_at(text: &str, shown: f64, whole: bool) -> usize {
    let mut end = (shown as usize).min(text.len());
    if end == text.len() && whole {
        return end;
    }
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let word = text[..end].char_indices().rev().take(LONGEST_WORD).find(|(_, char)| char.is_whitespace());
    match word {
        Some((at, space)) => at + space.len_utf8(),
        None if text[..end].chars().count() < LONGEST_WORD => 0,
        None => end,
    }
}

/// A last line that is only the start of a marker: a bullet, a rule, a fence, a number.
fn is_marker(line: &str) -> bool {
    let line = line.trim();
    let digits = line.trim_start_matches(|char: char| char.is_ascii_digit());
    let number = digits.len() < line.len() && matches!(digits, "." | ")");
    number || line.chars().all(|char| "-*+=_#>|`~:".contains(char))
}

/// Where the last paragraph or list item starts: a marker does not reach past its own block.
fn last_block_start(text: &str) -> usize {
    let (mut start, mut at) = (0, 0);
    for line in text.split_inclusive('\n') {
        let body = line.trim_start();
        let digits = body.trim_start_matches(|char: char| char.is_ascii_digit());
        let bullet = ["- ", "* ", "+ "].iter().any(|mark| body.starts_with(mark));
        let number = digits.len() < body.len() && (digits.starts_with(". ") || digits.starts_with(") "));
        if body.is_empty() {
            start = at + line.len();
        } else if bullet {
            start = at + line.len() - body.len() + 2;
        } else if number {
            start = at + line.len() - digits.len() + 2;
        }
        at += line.len();
    }
    start
}

/// `text`, a paragraph that is still being written, with its open markers closed.
fn close_inline(text: &str) -> String {
    let mut open: Vec<(&str, usize)> = Vec::new();
    let mut at = 0;
    while let Some(char) = text[at..].chars().next() {
        let rest = &text[at..];
        let run = &rest[..rest.len() - rest.trim_start_matches(char).len()];
        let before = text[..at].chars().next_back();
        match char {
            '\\' => at += 1 + rest[1..].chars().next().map_or(0, char::len_utf8),
            '`' => match rest[run.len()..].find(run) {
                Some(end) => at += end + 2 * run.len(),
                None => {
                    open.push((run, at));
                    break;
                }
            },
            '[' => {
                let label = rest[1..].find(']');
                let unfinished = match label {
                    None => true,
                    Some(end) => rest[end + 2..].starts_with('(') && !rest[end + 2..].contains(')'),
                };
                if unfinished {
                    // A link that is not complete shows its label alone; an image, nothing.
                    let image = before == Some('!');
                    let label = if image { "" } else { &rest[1..label.map_or(rest.len(), |end| end + 1)] };
                    let head = &text[..if image { at - 1 } else { at }];
                    return close_inline(&format!("{head}{}", label.replace(['`', '['], "")));
                }
                at += 1;
            }
            '*' | '_' | '~' => {
                let after = rest[run.len()..].chars().next();
                let closes = open.last().is_some_and(|(mark, _)| *mark == run)
                    && before.is_some_and(|char| !char.is_whitespace());
                let opens = after.is_none_or(|char| !char.is_whitespace())
                    && before.is_none_or(|char| !char.is_alphanumeric())
                    && (char != '~' || run == "~~")
                    && run.len() <= 3;
                if closes {
                    open.pop();
                } else if opens {
                    open.push((run, at));
                }
                at += run.len();
            }
            _ => at += char.len_utf8(),
        }
    }
    let mut kept = text.trim_end();
    // Openers with nothing after them yet are not shown.
    while let Some((mark, at)) = open.last().copied() {
        if at + mark.len() < kept.len() {
            break;
        }
        kept = kept[..at.min(kept.len())].trim_end();
        open.pop();
    }
    let mut out = kept.to_owned();
    out.extend(open.iter().rev().map(|(mark, _)| *mark));
    out
}

/// `text`, a prefix of a Markdown answer, as it should show until more of it arrives.
pub fn steady_markdown(text: &str) -> String {
    let mut fence: Option<&str> = None;
    for line in text.lines() {
        let line = line.trim_start();
        let mark = ["```", "~~~"].into_iter().find(|mark| line.starts_with(mark));
        fence = match (fence, mark) {
            (None, Some(mark)) => Some(mark),
            (Some(open), Some(mark)) if open == mark => None,
            (known, _) => known,
        };
    }
    let (head, last) = text.rsplit_once('\n').unwrap_or(("", text));
    if fence.is_some() {
        // Code shows as it is, without the first characters of its closing fence.
        return if matches!(last, "`" | "``" | "~" | "~~") { head.to_owned() } else { text.to_owned() };
    }
    if last.trim_start().starts_with("```") || last.trim_start().starts_with("~~~") {
        return text.to_owned();
    }
    let kept = if is_marker(last) { head } else { text };
    let start = last_block_start(kept);
    format!("{}{}", &kept[..start], close_inline(&kept[start..]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::contract::Num;

    fn entry(id: &str, text: &str) -> Entry {
        Entry::Assistant {
            id: id.into(),
            at: Num(1.0),
            text: text.into(),
            attachments: None,
            note: None,
            reactions: None,
            shell: None,
        }
    }

    fn length(answer: &Option<Answer>, entries: &[Entry]) -> usize {
        let shown = shown(answer, entries);
        match shown.entries.first() {
            Some(entry @ Entry::Assistant { text, .. }) => shown.text(entry, text).unwrap_or_default().len(),
            _ => 0,
        }
    }

    /// The same clumps as the web app's test: 60 characters every 300 ms.
    #[test]
    fn clumps_come_out_at_an_even_pace_and_to_the_end() {
        let full = "The beam swung out into the rain and she watched it go. ".repeat(20).trim().to_owned();
        let (mut answer, mut entries, mut last, mut largest) = (None, Vec::new(), 0, 0);
        let mut settled = false;
        for frame in 0..3000 {
            let clock = f64::from(frame) / 60.0;
            let arrived = (clock / 0.3) as usize * 60 + 60;
            entries =
                if arrived < full.len() { vec![entry("draft:3", &full[..arrived])] } else { vec![entry("3", &full)] };
            track(&mut answer, &entries, clock);
            let now = length(&answer, &entries);
            assert!(now >= last, "text is never taken back");
            largest = largest.max(now - last);
            last = now;
            settled = frame > 60 && answer.is_none();
            if settled {
                break;
            }
        }
        assert!(settled);
        assert_eq!(length(&answer, &entries), full.len());
        assert!(largest < 20, "{largest}");
    }

    #[test]
    fn a_marker_that_is_half_written_does_not_show() {
        for (text, want) in [
            ("a **bol", "a **bol**"),
            ("a **", "a"),
            ("a **bold** and *it", "a **bold** and *it*"),
            ("run `bun te", "run `bun te`"),
            ("see [the docs](https://exa", "see the docs"),
            ("see [the docs](https://example.com)", "see [the docs](https://example.com)"),
            ("Steps:\n-", "Steps:"),
            ("Steps:\n- one\n- **tw", "Steps:\n- one\n- **tw**"),
            ("1. one\n2.", "1. one"),
            ("2 * 3 and snake_case", "2 * 3 and snake_case"),
            ("```ts\nconst a = **b", "```ts\nconst a = **b"),
            ("```ts\na\n``", "```ts\na"),
        ] {
            assert_eq!(steady_markdown(text), want, "{text:?}");
        }
    }

    /// The transcript over an answer that is being written: a new line under a pinned view must
    /// not throw it up by a whole line (25px) at once.
    #[test]
    fn a_pinned_transcript_glides() {
        let full = "The beam swung out into the rain and she watched it go down to the sea. ".repeat(8);
        let mut s = crate::app::State { opening: Opening::Done, ..Default::default() };
        s.data.thread = serde_json::from_str(
            r#"{"id":"t","projectId":"p","kind":"orchestrator","title":"x","state":"Working","updatedAt":1}"#,
        )
        .ok();
        s.data.entries = vec![entry("1", &"Old text here. ".repeat(200))].into();
        let view = |s: &crate::app::State, _: &mut rune::Cx<crate::app::State>| {
            let palette = &crate::generated::tokens::LIGHT;
            rune::col().w_full().h_full().child(crate::ui::thread::conversation(s, palette, false, 1000.0, 24.0))
        };
        let mut app = rune::Runtime::new(s, view, (900.0, 600.0), rune::Env::new(true, 1.0));
        for _ in 0..10 {
            app.frame(1.0 / 60.0);
        }
        let place = |app: &rune::Runtime<crate::app::State>| app.find("fork-1").map_or(0.0, |at| at.1);
        let (start, mut last, mut largest) = (place(&app), place(&app), 0f32);
        for frame in 0..240 {
            let clock = f64::from(frame) / 60.0;
            let arrived = (clock / 0.3) as usize * 60 + 60;
            app.update(|s, _| {
                s.data.entries.truncate(1);
                s.data.entries.push(if arrived < full.len() {
                    entry("draft:2", &full[..arrived])
                } else {
                    entry("2", &full)
                });
                track(&mut s.answer, &s.data.entries, clock);
            });
            app.frame(1.0 / 60.0);
            largest = largest.max((place(&app) - last).abs());
            last = place(&app);
        }
        assert!(start - last > 100.0, "the view follows the text: {start} to {last}");
        assert!(largest < 12.0, "{largest}");
    }

    /// A tool call that the reader opens is there in full in the next frame.
    #[test]
    fn a_tool_call_opens_at_once() {
        let mut s = crate::app::State { opening: Opening::Done, ..Default::default() };
        s.data.thread = serde_json::from_str(
            r#"{"id":"t","projectId":"p","kind":"orchestrator","title":"x","state":"Idle","updatedAt":1}"#,
        )
        .ok();
        let input = "{\"command\":\"ls\"}\n".repeat(20);
        let call = serde_json::json!({ "_tag": "ToolCall", "id": "c1", "at": 1, "callId": "c1", "name": "bash", "input": input });
        s.data.entries =
            vec![entry("1", "Old text here."), serde_json::from_value(call).unwrap(), entry("2", "After.")].into();
        let view = |s: &crate::app::State, _: &mut rune::Cx<crate::app::State>| {
            let palette = &crate::generated::tokens::LIGHT;
            rune::col().w_full().h_full().child(crate::ui::thread::conversation(s, palette, false, 1000.0, 24.0))
        };
        let mut app = rune::Runtime::new(s, view, (900.0, 1000.0), rune::Env::new(true, 1.0));
        for _ in 0..10 {
            app.frame(1.0 / 60.0);
        }
        // The text under the tool call, from the tool call's summary.
        let below = |app: &rune::Runtime<crate::app::State>| {
            app.find("fork-2").expect("the text").1 - app.find("steps-c1").expect("the summary").1
        };
        for (key, least) in [("steps-c1", 30.0), ("step-c1", 300.0)] {
            let before = below(&app);
            app.click(key);
            app.frame(1.0 / 60.0);
            let first = below(&app);
            for _ in 0..60 {
                app.frame(1.0 / 60.0);
            }
            assert!(first - before > least, "{key} opens: {before} to {first}");
            assert!((below(&app) - first).abs() < 1.0, "{key} still moves: {first} to {}", below(&app));
        }
    }
}
