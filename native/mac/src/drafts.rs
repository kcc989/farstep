//! What is typed and not sent, one for each chat: a draft stays with its chat when the owner
//! opens another one, and its text is kept between runs of the app (`Drafts.ts` on the web).

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};

use rune::TextEdit;

use crate::app::{Route, State};
use crate::files::Staged;
use crate::replies::Answering;

/// What waits in a message box: the text, the files, and the message that it answers.
type Kept = (TextEdit, Vec<Staged>, Option<Answering>);

/// The drafts of the chats that are not on show, by `key_of`.
#[derive(Default)]
pub struct Drafts(HashMap<String, Kept>);

impl Drafts {
    /// Whether files wait in a chat that is not on show: only their text is kept between runs.
    pub fn hold_files(&self) -> bool {
        self.0.values().any(|(_, files, _)| !files.is_empty())
    }
}

thread_local! {
    /// What is typed in the windows of single threads (`thread_window.rs`), also after they close.
    /// The main window writes it to the file with its own.
    static SHARED: RefCell<BTreeMap<String, String>> = const { RefCell::new(BTreeMap::new()) };
}

/// Each poll of a thread's own window: the other windows can see its draft.
pub fn share(s: &State) {
    let Some(key) = key_of(&s.route) else { return };
    SHARED.with_borrow_mut(|shared| {
        if shared.get(&key).is_none_or(|text| *text != s.draft.text) {
            shared.insert(key, s.draft.text.clone());
        }
    });
}

/// Writes them to the file with what is there: the main window may be closed.
pub fn save_shared() {
    let mut texts = crate::config::read_drafts();
    texts.extend(SHARED.with_borrow(Clone::clone));
    texts.retain(|_, text| !text.trim().is_empty());
    if let Err(e) = crate::config::write_drafts(&texts) {
        eprintln!("Farstep: could not save the drafts: {e}");
    }
}

/// The deployment they belong to is no longer in use.
pub fn forget_shared() {
    SHARED.take();
}

/// The message box a route shows, if it has one.
fn key_of(route: &Route) -> Option<String> {
    match route {
        Route::Home => Some("home".into()),
        Route::Project(id) => Some(format!("p:{id}")),
        Route::Thread(_, id) => Some(format!("t:{id}")),
        _ => None,
    }
}

/// Puts the draft on show away and takes out the one of the route that opens.
pub fn swap(s: &mut State, to: &Route) {
    let (from, to) = (key_of(&s.route), key_of(to));
    if from == to {
        return;
    }
    let focused = std::mem::take(&mut s.draft.focused);
    if let Some(from) = from {
        let kept = (std::mem::take(&mut s.draft), std::mem::take(&mut s.staged), s.answering.take());
        s.send_error = None;
        put(s, from, kept);
    }
    if let Some((text, files, answering)) = to.as_ref().and_then(|to| s.drafts.0.remove(to)) {
        s.draft = text;
        s.staged = files;
        s.answering = answering;
    }
    // What was typed in the thread's own window is newer.
    let shared = to.as_ref().and_then(|to| SHARED.with_borrow_mut(|shared| shared.remove(to)));
    if let Some(text) = shared.filter(|text| *text != s.draft.text) {
        s.draft = TextEdit::new(text);
    }
    // The person goes on typing in the chat that opens.
    s.draft.focused = focused && to.is_some();
    write(s, to);
}

fn put(s: &mut State, key: String, (text, files, answering): Kept) {
    if text.text.trim().is_empty() && files.is_empty() {
        s.drafts.0.remove(&key);
    } else {
        s.drafts.0.insert(key, (text, files, answering));
    }
}

/// Keeps a message that was not sent for its chat, which is no longer on show.
pub fn keep(s: &mut State, route: &Route, text: String, files: Vec<Staged>, answering: Option<Answering>) {
    let Some(key) = key_of(route) else { return };
    let mut typed = s.drafts.0.remove(&key);
    // What was typed in the thread's own window is newer.
    if let Some(text) = SHARED.with_borrow_mut(|shared| shared.remove(&key)) {
        typed.get_or_insert_default().0 = TextEdit::new(text);
    }
    let (text, mut files, answering) = match typed {
        Some((later, more, newer)) if !later.text.trim().is_empty() => {
            (format!("{text}\n\n{}", later.text), files.into_iter().chain(more).collect(), newer.or(answering))
        }
        Some((_, more, newer)) => (text, files.into_iter().chain(more).collect(), newer.or(answering)),
        None => (text, files, answering),
    };
    files.truncate(crate::files::MAX_ATTACHMENTS);
    put(s, key, (TextEdit::new(text), files, answering));
    save(s);
}

/// Adds words to the message box on show, after what was typed there.
pub fn add(s: &mut State, words: &str) {
    let typed = s.draft.text.trim_end();
    s.set_draft(if typed.is_empty() { words.to_owned() } else { format!("{typed}\n\n{words}") });
}

/// Whether the chat has text or files that wait to be sent.
pub fn waits(s: &State, route: &Route) -> bool {
    let shared = |key: &str| SHARED.with_borrow(|shared| shared.get(key).map(|text| !text.trim().is_empty()));
    key_of(route).is_some_and(|key| shared(&key).unwrap_or_else(|| s.drafts.0.contains_key(&key)))
}

/// Puts away what is typed on a side that closes.
pub fn put_away(s: &mut State, side: &mut State) {
    crate::review::keep(side);
    crate::document::keep(side);
    if let Some(key) = key_of(&side.route) {
        put(s, key, (std::mem::take(&mut side.draft), std::mem::take(&mut side.staged), side.answering.take()));
        save(s);
    }
}

/// Reads what the last run left. Files are not kept: they may have moved.
pub fn restore(s: &mut State) {
    crate::forms::restore(s);
    let texts = crate::config::read_drafts();
    s.drafts = Drafts(texts.into_iter().map(|(key, text)| (key, (TextEdit::new(text), Vec::new(), None))).collect());
    if let Some((text, ..)) = key_of(&s.route).and_then(|key| s.drafts.0.remove(&key)) {
        s.draft = text;
    }
}

/// Writes every draft's text, the one on show too.
pub fn save(s: &State) {
    crate::review::keep(s);
    crate::document::keep_all(s);
    if s.alone.is_none() {
        crate::forms::save(s);
    }
    write(s, key_of(&s.route));
}

/// `shown` is the chat whose draft is in the message box now.
fn write(s: &State, shown: Option<String>) {
    if s.alone.is_some() {
        share(s);
        return;
    }
    let shown = shown.map(|key| (key, s.draft.text.clone()));
    // The other side, and the page under a window with its own other side.
    let under = s.under.as_deref();
    let others = [s.beside.as_deref(), under, under.and_then(|page| page.beside.as_deref())].into_iter().flatten();
    let others = others.filter_map(|other| Some((key_of(&other.route)?, other.draft.text.clone())));
    let texts: BTreeMap<String, String> = (s.drafts.0.iter())
        .map(|(key, (text, ..))| (key.clone(), text.text.clone()))
        .chain(SHARED.with_borrow(Clone::clone))
        .chain(shown)
        .chain(others)
        .filter(|(_, text)| !text.trim().is_empty())
        .collect();
    if let Err(e) = crate::config::write_drafts(&texts) {
        eprintln!("Farstep: could not save the drafts: {e}");
    }
}
