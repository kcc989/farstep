//! The pictures in chats and in the list of files. Each one is kept as small as it shows, and only so
//! many: a screenshot takes some 25 MB at its full size, and a chat can have a hundred. The large view
//! (`preview.rs`) and a copy read the full picture when a person asks for it.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::Duration;

use rune::{Image, ImageCache, PointerPress, PopupItem, PopupMenu, SurfaceFit, Tx, Waker};

use crate::app::{State, Update, now_ms, run_jobs};
use crate::files;
use crate::generated::contract::{Attachment, Entry};
use crate::preview::{News, reader_of, staged_key};

/// So many load at the same time.
const AT_ONCE: usize = 4;
/// The memory that the small pictures may take: some fifty screenshots.
const MOST_BYTES: usize = 96 * 1024 * 1024;
/// Pixels for each point, as the sharpest Mac screens have.
const SCALE: f32 = 2.0;
/// The wait after a first failure. Each later one is four times as long, up to `LONGEST`.
const FIRST_WAIT: f64 = 2_000.0;
const LONGEST: f64 = 60_000.0;

/// Where a picture shows, which says how large it must be.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Room {
    /// The square of a file that a person sends.
    Tile,
    /// A picture that an agent shows, whole.
    Shared,
    /// A row of the project's files.
    Row,
}

/// The square of a sent picture, and the box of one that an agent shows.
pub const TILE: f32 = 120.0;
pub const SHARED: (f32, f32) = (560.0, 240.0);
pub const ROW: (f32, f32) = (32.0, 40.0);

/// Where the bytes of a picture are.
#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    Stored {
        project_id: String,
        path: String,
    },
    /// On this Mac, while it waits to be sent.
    Here(PathBuf),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Wanted {
    pub key: String,
    pub room: Room,
    pub from: Source,
}

/// Why a picture did not load.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Lost {
    /// There is no such file, or it is no picture: it is not asked for again.
    Gone,
    /// The connection or the server failed.
    Later,
}

struct Held {
    image: Image,
    /// Its place in the order of arrival.
    came: u64,
}

struct Failed {
    times: i32,
    /// Infinite when it is gone.
    again_at: f64,
}

#[derive(Default)]
pub struct Pictures {
    held: HashMap<String, Held>,
    /// The size of each picture that was here. A place keeps it when its picture has to load again.
    sizes: HashMap<String, (f32, f32)>,
    /// When each one was last on screen, in the order of `clock`.
    seen: HashMap<String, u64>,
    clock: u64,
    loading: HashSet<String>,
    failed: HashMap<String, Failed>,
    /// Those that came on screen and are not here. They go first, the newest at the end.
    called: Vec<Wanted>,
    /// When the next failed one is due.
    next: Option<f64>,
}

impl Pictures {
    pub fn get(&self, key: &str) -> Option<&Image> {
        self.held.get(key).map(|held| &held.image)
    }

    /// Its own size, also while the picture itself is not here.
    pub fn size(&self, key: &str) -> Option<(f32, f32)> {
        self.sizes.get(key).copied()
    }

    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    fn see(&mut self, key: &str) {
        let now = self.tick();
        self.seen.insert(key.to_owned(), now);
    }

    /// The same picture has another name now: a sent file is in storage.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(held) = self.held.remove(from) {
            self.held.insert(to.to_owned(), held);
        }
        if let Some(size) = self.sizes.remove(from) {
            self.sizes.insert(to.to_owned(), size);
        }
        if let Some(seen) = self.seen.remove(from) {
            self.seen.insert(to.to_owned(), seen);
        }
    }

    pub fn forget(&mut self, key: &str) {
        self.held.remove(key);
        self.sizes.remove(key);
        self.seen.remove(key);
        self.failed.remove(key);
        self.called.retain(|wanted| wanted.key != key);
    }

    fn take(&mut self, key: String, result: Result<Image, Lost>, now: f64) {
        self.loading.remove(&key);
        match result {
            Ok(image) => {
                self.failed.remove(&key);
                self.called.retain(|wanted| wanted.key != key);
                if let Some([across, down]) = image.intrinsic_size() {
                    self.sizes.insert(key.clone(), (across, down));
                }
                let came = self.tick();
                self.held.insert(key, Held { image, came });
                self.make_room(MOST_BYTES);
            }
            Err(lost) => {
                let times = self.failed.get(&key).map_or(0, |failed| failed.times) + 1;
                let again_at = match lost {
                    Lost::Gone => f64::INFINITY,
                    Lost::Later => now + (FIRST_WAIT * 4_f64.powi(times - 1)).min(LONGEST),
                };
                if lost == Lost::Gone {
                    self.called.retain(|wanted| wanted.key != key);
                }
                self.failed.insert(key, Failed { times, again_at });
            }
        }
    }

    /// Drops what was on screen the longest time ago. Of those that never were, the last to come goes
    /// first: it is the farthest up in the chat.
    fn make_room(&mut self, most: usize) {
        let mut bytes: usize = self.held.values().map(|held| held.image.decoded_bytes()).sum();
        while bytes > most && self.held.len() > 1 {
            let age = |(key, held): &(&String, &Held)| {
                (self.seen.get(*key).copied().unwrap_or(0), std::cmp::Reverse(held.came))
            };
            let Some(key) = self.held.iter().min_by_key(age).map(|(key, _)| key.clone()) else { return };
            if let Some(held) = self.held.remove(&key) {
                bytes = bytes.saturating_sub(held.image.decoded_bytes());
            }
        }
    }

    /// Which of `wanted` to load now. Notes when the next failed one is due.
    fn pick(&mut self, wanted: Vec<Wanted>, now: f64, most: usize) -> Vec<Wanted> {
        let called = self.called.iter().rev().cloned();
        // One that was here loads again only when it comes on screen.
        let new = wanted.into_iter().filter(|wanted| !self.sizes.contains_key(&wanted.key));
        let mut picked = Vec::new();
        self.next = None;
        for wanted in called.chain(new).collect::<Vec<_>>() {
            if self.held.contains_key(&wanted.key) || self.loading.contains(&wanted.key) {
                continue;
            }
            match self.failed.get(&wanted.key).map(|failed| failed.again_at) {
                Some(at) if at.is_infinite() => continue,
                Some(at) if at > now => {
                    self.next = Some(self.next.map_or(at, |next| next.min(at)));
                    continue;
                }
                _ => {}
            }
            if self.loading.len() < most {
                self.loading.insert(wanted.key.clone());
                picked.push(wanted);
            }
        }
        picked
    }
}

fn is_picture(file: &Attachment) -> bool {
    files::IMAGE_TYPES.contains(&file.content_type.as_str())
}

/// Where the file of a message is: on this Mac until it is sent, then in storage.
pub fn source(s: &State, path: &str) -> Option<Source> {
    if let Some(file) = s.staged.iter().find(|file| staged_key(file) == path) {
        return Some(Source::Here(file.path.clone()));
    }
    if let Some(here) = crate::first::local_file(s, path) {
        return Some(Source::Here(here));
    }
    let project_id = s.route.project_id()?.to_owned();
    (!path.starts_with("staged:")).then(|| Source::Stored { project_id, path: path.to_owned() })
}

/// The pictures of the chat on show, the newest first, after those that wait in the message box.
fn of_chat(s: &State) -> Vec<Wanted> {
    let waiting = s.staged.iter().filter(|file| file.is_image()).map(|file| (staged_key(file), Room::Tile));
    let sent = s.data.entries.iter().rev().flat_map(|entry| {
        let (list, room) = match entry {
            Entry::User { attachments, .. } => (attachments, Room::Tile),
            Entry::Assistant { attachments, .. } | Entry::Report { attachments, .. } => (attachments, Room::Shared),
            _ => (&None, Room::Tile),
        };
        list.iter().flatten().filter(|file| is_picture(file)).map(move |file| (file.path.clone(), room))
    });
    let shots = s.data.reviews.iter().flat_map(crate::reviews::proof_of).flat_map(|item| &item.shots);
    let shots = shots.filter(|file| is_picture(file)).map(|file| (file.path.clone(), Room::Shared));
    waiting
        .chain(sent)
        .chain(shots)
        .filter(|(key, _)| !s.pictures.sizes.contains_key(key))
        .filter_map(|(key, room)| Some(Wanted { from: source(s, &key)?, key, room }))
        .collect()
}

/// Loads the pictures that the chat needs and does not have, a few at a time.
pub fn ask(s: &mut State) {
    let wanted = of_chat(s);
    for wanted in s.pictures.pick(wanted, now_ms(), AT_ONCE) {
        let (tell, waker) = (s.live.teller(), s.live.waker());
        crate::config::spawn(move || {
            let result = load(&wanted, waker);
            tell(Update::Picture(wanted.key, result));
        });
    }
}

/// Loads all of them before it returns: a headless scene draws once.
pub fn ask_now(s: &mut State) {
    let wanted = of_chat(s);
    for wanted in s.pictures.pick(wanted, now_ms(), usize::MAX) {
        let result = load(&wanted, None);
        s.pictures.take(wanted.key, result, now_ms());
    }
}

pub fn take(s: &mut State, key: String, result: Result<Image, Lost>) {
    s.pictures.take(key, result, now_ms());
}

/// Tries the failed ones again when they are due.
pub fn track(s: &mut State, tx: &mut Tx) {
    if s.pictures.next.is_some_and(|at| at <= now_ms()) {
        ask(s);
    }
    if let Some(at) = s.pictures.next {
        tx.wake_after(Duration::from_millis((at - now_ms()).max(0.0) as u64 + 10));
    }
}

/// A picture came on screen.
pub fn seen(s: &mut State, key: &str) {
    s.pictures.see(key);
}

/// The place of a picture that is not here came on screen: it goes first, also after a failure.
pub fn call(s: &mut State, wanted: Wanted) {
    let pictures = &mut s.pictures;
    pictures.see(&wanted.key);
    if pictures.failed.get(&wanted.key).is_some_and(|failed| failed.again_at.is_finite()) {
        pictures.failed.remove(&wanted.key);
    }
    pictures.called.retain(|other| other.key != wanted.key);
    pictures.called.push(wanted);
    ask(s);
}

fn load(wanted: &Wanted, waker: Option<Waker>) -> Result<Image, Lost> {
    let bytes = match &wanted.from {
        Source::Here(path) => std::fs::read(path).map_err(|_| Lost::Gone)?,
        Source::Stored { project_id, path } => {
            files::fetch(project_id, path).map_err(|()| Lost::Later)?.ok_or(Lost::Gone)?
        }
    };
    let (size, fit) = match wanted.room {
        Room::Tile => ([TILE, TILE], SurfaceFit::Fill),
        Room::Shared => ([SHARED.0, SHARED.1], SurfaceFit::Fit),
        Room::Row => ([ROW.0, ROW.1], SurfaceFit::Fill),
    };
    let image = cache(waker).load_resized(bytes, size, SCALE, fit);
    match image.wait() {
        Ok(_) => Ok(image),
        Err(_) => Err(Lost::Gone),
    }
}

fn cache(waker: Option<Waker>) -> ImageCache {
    ImageCache::new(waker.unwrap_or_else(|| std::sync::Arc::new(|| {})))
}

/// A picture at its full size, ready to draw. Blocking.
pub fn decode(bytes: Vec<u8>, waker: Option<Waker>) -> Option<Full> {
    let image = cache(waker).load(bytes);
    let ready = image.wait().is_ok();
    ready.then_some(Full(image))
}

/// A picture at its full size. Only what is open keeps one.
#[derive(Debug, Clone)]
pub struct Full(pub Image);

impl PartialEq for Full {
    fn eq(&self, other: &Self) -> bool {
        self.0.id() == other.0.id()
    }
}

/// A picture that a person copies.
pub struct Copying {
    /// Tells this menu from the one before it, which can close after this one opened.
    id: u64,
    path: String,
    /// `None`: on its way.
    full: Option<Result<Full, ()>>,
    /// They chose Copy, and wait for the full picture.
    chosen: bool,
}

/// The menu of a picture in a chat. The full picture starts to load at once, to be here when the
/// person chooses Copy.
pub fn menu(s: &mut State, tx: &mut Tx, at: PointerPress, file: &Attachment) {
    let path = file.path.clone();
    let id = s.pictures.tick();
    s.copying = Some(Copying { id, path: path.clone(), full: None, chosen: false });
    let (read, waker) = (reader_of(s, &path, None), s.live.waker());
    run_jobs(s, move |_, send| {
        let full = read().and_then(|bytes| decode(bytes, waker));
        send(Update::Preview(path, full.map_or(News::Failed, News::Picture)));
    });
    let menu = PopupMenu::new().item(PopupItem::new("copy-image", "Copy Image"));
    tx.popup_menu(menu, at, move |s: &mut State, picked, tx| {
        let Some(copying) = s.copying.as_mut().filter(|copying| copying.id == id) else { return };
        copying.chosen = picked.is_some();
        if copying.chosen {
            copy(s, tx);
        } else {
            s.copying = None;
        }
    });
}

/// Copies the picture when it is here and the person chose to. Says so when it did not come.
fn copy(s: &mut State, tx: &mut Tx) {
    let Some(copying) = s.copying.take_if(|copying| copying.chosen && copying.full.is_some()) else { return };
    match copying.full {
        Some(Ok(Full(image))) => tx.copy_image_then(&image, |s: &mut State, result, _| {
            if result.is_err() {
                s.send_error = Some(NOT_COPIED.into());
            }
        }),
        _ => s.send_error = Some(NOT_COPIED.into()),
    }
}

const NOT_COPIED: &str = "The picture could not be copied. Try again.";

/// The full picture for a copy came, or did not.
pub fn take_copy(s: &mut State, tx: &mut Tx, path: &str, full: Result<Full, ()>) {
    if let Some(copying) = s.copying.as_mut().filter(|copying| copying.path == path) {
        copying.full = Some(full);
        copy(s, tx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(key: &str) -> Wanted {
        Wanted { key: key.into(), room: Room::Shared, from: Source::Here(PathBuf::new()) }
    }

    fn keys(picked: &[Wanted]) -> Vec<&str> {
        picked.iter().map(|wanted| wanted.key.as_str()).collect()
    }

    fn image(shade: u8) -> Image {
        let image = cache(None).rgba(10, 10, vec![shade; 400]);
        image.wait().unwrap();
        image
    }

    #[test]
    fn copied_picture_and_screenshot_paste_as_files_beside_text() {
        let mut state = State::default();
        state.draft.focused = true;
        let view = |s: &State, _: &mut rune::Cx<State>| {
            crate::ui::composer::composer(s, &crate::generated::tokens::LIGHT, "Message")
        };
        let mut app = rune::Runtime::new(state, view, (500.0, 300.0), rune::Env::new(true, 1.0));
        let clipboard = rune::clipboard::memory();
        app.use_clipboard(&clipboard);
        app.frame(0.0);
        app.update(|s, tx| {
            s.copying = Some(Copying { id: 1, path: "picture".into(), full: Some(Ok(Full(image(255)))), chosen: true });
            copy(s, tx);
        });
        app.frame(0.0);
        let copied = clipboard.content().unwrap();
        let picture = copied.image().unwrap().clone();
        let screenshot = rune::ClipboardImage::from_rgba(1, 1, &[20, 30, 40, 255]).unwrap();
        let long = "x".repeat(crate::files::PASTED_TEXT_LIMIT + 1);
        for content in [
            copied,
            rune::ClipboardContent::new("fallback").with_image(screenshot.clone()),
            rune::ClipboardContent::new("caption"),
            rune::ClipboardContent::new(long.clone()),
        ] {
            clipboard.set_content(content);
            app.update(|_, tx| tx.request_paste());
            app.frame(0.0);
        }
        app.update(move |s, _| {
            assert_eq!(s.draft.text, "caption");
            assert_eq!(s.staged.len(), 3);
            assert_ne!(s.staged[0].name, s.staged[1].name);
            let expected =
                [("image/png", picture.png()), ("image/png", screenshot.png()), ("text/plain", long.as_bytes())];
            for (file, (kind, bytes)) in s.staged.iter().zip(expected) {
                assert_eq!(file.content_type, kind);
                assert_eq!(std::fs::read(&file.path).unwrap(), bytes);
                std::fs::remove_file(&file.path).unwrap();
                std::fs::remove_dir(file.path.parent().unwrap()).unwrap();
            }
        });
    }

    #[test]
    fn a_failed_picture_loads_again_and_a_missing_one_does_not() {
        let mut all = Pictures::default();
        let list = || vec![wanted("a"), wanted("b"), wanted("c")];
        assert_eq!(keys(&all.pick(list(), 0.0, 2)), ["a", "b"]);
        all.take("a".into(), Err(Lost::Later), 0.0);
        all.take("b".into(), Err(Lost::Gone), 0.0);
        assert_eq!(keys(&all.pick(list(), 0.0, 2)), ["c"]);
        assert_eq!(all.next, Some(FIRST_WAIT));
        assert_eq!(keys(&all.pick(list(), FIRST_WAIT, 2)), ["a"]);
        assert_eq!(all.next, None);
    }

    #[test]
    fn the_pictures_seen_last_stay() {
        let mut all = Pictures::default();
        for (shade, key) in ["old", "seen", "far"].into_iter().enumerate() {
            all.take(key.into(), Ok(image(shade as u8)), 0.0);
        }
        all.see("seen");
        let one = all.get("old").unwrap().decoded_bytes();
        all.make_room(one * 2);
        assert!(all.get("far").is_none() && all.get("old").is_some());
        all.make_room(one);
        assert!(all.get("old").is_none() && all.get("seen").is_some());
        // Its place keeps its size, and it loads again only when it is on screen.
        assert_eq!(all.size("far"), Some((10.0, 10.0)));
        assert!(all.pick(vec![wanted("far")], 0.0, 4).is_empty());
        all.called.push(wanted("far"));
        assert_eq!(keys(&all.pick(Vec::new(), 0.0, 4)), ["far"]);
    }
}
