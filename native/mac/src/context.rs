//! The Context tab of the project chat (`ContextPanel.ts`): the project's files, which live in
//! project storage, and the instructions. What the panel shows, and the calls that change it.

use std::path::{Path, PathBuf};

use rune::{FileDialogOptions, PopupItem, PopupMenu, TextEdit, Tx};

use crate::app::{Route, State, Update, run_jobs};
use crate::files;
use crate::generated::contract::{
    ArtifactSummary, DeleteFile, DeleteFilePayload, GetProjectPayload, ListArtifacts, ListFiles, PinFile,
    PinFilePayload, ProjectFile, ProjectStorage, UpdateProject, UpdateProjectPayload, WriteTextFile,
    WriteTextFilePayload,
};
use crate::integrations::error_text;
use crate::pictures::{self, Full, Room, Source, Wanted};
use crate::rpc::Client;
use crate::select::Options;

/// Larger text is downloaded, not shown (`TEXT_LIMIT`).
const TEXT_LIMIT: f64 = 1_000_000.0;

/// `TEXT_EXTENSIONS` of the contract: files that can be read as text.
const TEXT: [&str; 23] = [
    "md", "markdown", "txt", "json", "yaml", "yml", "toml", "csv", "tsv", "xml", "html", "css", "js", "ts", "tsx",
    "jsx", "py", "rs", "go", "sh", "sql", "ini", "env",
];

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Sort {
    #[default]
    Edited,
    Name,
    Size,
}

const SORTS: [(Sort, &str, &str); 3] =
    [(Sort::Edited, "edited", "Last edited"), (Sort::Name, "name", "Name"), (Sort::Size, "size", "Size")];

/// What a file shows when it is open.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Markdown,
    Text,
    Image,
    /// No preview: it can be downloaded.
    Other,
}

#[derive(Default)]
pub struct Panel {
    /// The Context tab is on show in place of the threads.
    pub open: bool,
    pub storage: Option<ProjectStorage>,
    /// The pages agents made, newest first.
    pub pages: Vec<ArtifactSummary>,
    /// The open folder, "" for the top.
    pub folder: String,
    /// The search field; `None` while it is closed.
    pub query: Option<TextEdit>,
    pub sort: Sort,
    /// The list runs the other way: oldest, Z or smallest first.
    pub reversed: bool,
    /// The storage box shows its details.
    pub storage_open: bool,
    /// The path of the open file.
    pub file: Option<String>,
    /// The open file's text: its path, its edit time, and the text (`Err`: not loaded).
    pub text: Option<(String, f64, Result<String, ()>)>,
    /// The open image at its full size, by its key (`None`: on its way, `Err`: not loaded).
    pub picture: Option<(String, Option<Result<Full, ()>>)>,
    /// The open file's text while it is edited.
    pub draft: Option<TextEdit>,
    /// A new note: its name and its text.
    pub note: Option<(TextEdit, TextEdit)>,
    pub instructions: Option<TextEdit>,
    /// The path whose Delete was pressed once; a second press deletes.
    pub confirm: Option<String>,
    pub notice: Option<String>,
    /// The files did not load.
    pub unread: bool,
    /// What runs now, such as "Uploading".
    pub busy: Option<&'static str>,
    /// Where the files go that are dragged over the panel.
    pub over: Option<Zone>,
}

/// The parts of the panel that take files. Pinned stands in the other.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Zone {
    All,
    Pinned,
}

/// Files came over a part of the panel, or left it.
pub fn dragged(s: &mut State, zone: Zone, over: bool) {
    if over {
        s.context.over = Some(zone);
    } else if s.context.over == Some(zone) {
        s.context.over = None;
    }
}

/// What a job of the panel brought back.
pub enum News {
    Storage(Option<ProjectStorage>),
    Pages(Vec<ArtifactSummary>),
    Text(String, f64, Result<String, ()>),
    Picture(String, Result<Full, ()>),
    /// A change ended: the files as they are now, or why it failed.
    Changed(Done, Result<(), String>, Option<ProjectStorage>),
}

/// The change that ended, so that only its own form closes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Done {
    File,
    Draft,
    Note,
}

pub enum Entry<'a> {
    Folder { path: String, name: String, count: usize, size: f64, updated_at: f64 },
    File { name: &'a str, file: &'a ProjectFile },
}

impl Entry<'_> {
    pub fn updated_at(&self) -> f64 {
        match self {
            Entry::Folder { updated_at, .. } => *updated_at,
            Entry::File { file, .. } => file.updated_at.0,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Entry::Folder { name, .. } => name,
            Entry::File { name, .. } => name,
        }
    }

    fn size(&self) -> f64 {
        match self {
            Entry::Folder { size, .. } => *size,
            Entry::File { file, .. } => file.size.0,
        }
    }
}

pub fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn order(entries: &mut [Entry<'_>], sort: Sort) {
    entries.sort_by(|a, b| match sort {
        Sort::Edited => b.updated_at().total_cmp(&a.updated_at()),
        Sort::Name => a.name().to_lowercase().cmp(&b.name().to_lowercase()),
        Sort::Size => b.size().total_cmp(&a.size()),
    });
}

fn prefix_of(folder: &str) -> String {
    if folder.is_empty() { String::new() } else { format!("{folder}/") }
}

/// The folders and files directly inside `folder` (`entriesIn`).
pub fn entries_in<'a>(files: &'a [ProjectFile], folder: &str, sort: Sort) -> Vec<Entry<'a>> {
    let prefix = prefix_of(folder);
    let mut entries: Vec<Entry<'a>> = Vec::new();
    for file in files {
        let Some(rest) = file.path.strip_prefix(&prefix) else { continue };
        let Some((name, _)) = rest.split_once('/') else {
            entries.push(Entry::File { name: rest, file });
            continue;
        };
        let known = entries.iter_mut().find_map(|entry| match entry {
            Entry::Folder { name: known, count, size, updated_at, .. } if known == name => {
                Some((count, size, updated_at))
            }
            _ => None,
        });
        if let Some((count, size, updated_at)) = known {
            *count += 1;
            *size += file.size.0;
            *updated_at = updated_at.max(file.updated_at.0);
        } else {
            entries.push(Entry::Folder {
                path: format!("{prefix}{name}"),
                name: name.to_owned(),
                count: 1,
                size: file.size.0,
                updated_at: file.updated_at.0,
            });
        }
    }
    order(&mut entries, sort);
    entries
}

/// Every file under `folder` whose path holds all the words (`filesMatching`).
pub fn matching<'a>(files: &'a [ProjectFile], folder: &str, query: &str, sort: Sort) -> Vec<Entry<'a>> {
    let prefix = prefix_of(folder);
    let query = query.to_lowercase();
    let mut entries: Vec<Entry<'a>> = files
        .iter()
        .filter(|file| {
            file.path.strip_prefix(&prefix).is_some_and(|rest| {
                let rest = rest.to_lowercase();
                query.split_whitespace().all(|word| rest.contains(word))
            })
        })
        .map(|file| Entry::File { name: name_of(&file.path), file })
        .collect();
    order(&mut entries, sort);
    entries
}

/// How a file shows, from its name, type and size.
pub fn kind_of(path: &str, content_type: &str, size: f64) -> Kind {
    let extension = path.rsplit_once('.').map(|(_, ext)| ext.to_lowercase()).unwrap_or_default();
    if files::IMAGE_TYPES.contains(&content_type) {
        return if size > files::MAX_ATTACHMENT_BYTES as f64 { Kind::Other } else { Kind::Image };
    }
    if size > TEXT_LIMIT
        || !(content_type.starts_with("text/")
            || content_type == "application/json"
            || TEXT.contains(&extension.as_str()))
    {
        return Kind::Other;
    }
    if extension == "md" || extension == "markdown" { Kind::Markdown } else { Kind::Text }
}

/// The open file, while it is still in storage.
pub fn open_file(panel: &Panel) -> Option<&ProjectFile> {
    let path = panel.file.as_ref()?;
    panel.storage.as_ref()?.files.iter().find(|file| &file.path == path)
}

/// Which image is open: a changed file loads again.
pub fn image_key(file: &ProjectFile) -> String {
    format!("file:{}@{}", file.path, file.updated_at.0)
}

/// Larger images show the file icon in the list (`THUMB_LIMIT`).
const THUMB_LIMIT: f64 = 5_000_000.0;

pub fn has_thumb(file: &ProjectFile) -> bool {
    files::IMAGE_TYPES.contains(&file.content_type.as_str()) && file.size.0 <= THUMB_LIMIT
}

/// The key of an image's small picture in the list.
pub fn small_key(file: &ProjectFile) -> String {
    format!("small:{}@{}", file.path, file.updated_at.0)
}

/// Loads an image's small picture when its row comes on screen.
pub fn ask_small(s: &mut State, file: &ProjectFile) {
    let Some(project_id) = project(s) else { return };
    let from = Source::Stored { project_id, path: file.path.clone() };
    pictures::call(s, Wanted { key: small_key(file), room: Room::Row, from });
}

fn storage(client: &Client, project_id: &str) -> Option<ProjectStorage> {
    client.call::<ListFiles>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()
}

fn project(s: &State) -> Option<String> {
    s.route.project_id().map(str::to_owned)
}

pub fn pages(client: &Client, project_id: &str) -> Option<Vec<ArtifactSummary>> {
    let mut pages = client.call::<ListArtifacts>(&GetProjectPayload { project_id: project_id.to_owned() }).ok()?;
    pages.sort_by(|a, b| b.updated_at.0.total_cmp(&a.updated_at.0));
    Some(pages)
}

/// `load_pages` for a headless scene, which draws once.
pub fn read_pages_now(s: &mut State, client: &Client) {
    if let Route::Project(id) = &s.route {
        s.context.pages = pages(client, id).unwrap_or_default();
    }
}

/// Reads the list of pages. The last one stays when the Api can't be reached.
pub fn load_pages(s: &mut State) {
    let Some(id) = project(s) else { return };
    run_jobs(s, move |client, send| {
        if let Some(now) = pages(client, &id) {
            send(Update::Context(id, News::Pages(now)));
        }
    });
}

/// Shows the Context tab, and reads the files again: agents save files too.
pub fn show(s: &mut State) {
    s.panel_hidden = false;
    s.context.open = true;
    s.issues.open = false;
    s.workflows.open = false;
    crate::page::close(s);
    load_pages(s);
    s.context.unread = false;
    let Some(id) = project(s) else { return };
    run_jobs(s, move |client, send| {
        let now = storage(client, &id);
        send(Update::Context(id, News::Storage(now)));
    });
}

/// `show` for a headless scene, which draws once.
pub fn show_now(s: &mut State, client: &Client, file: Option<&str>) {
    s.context.open = true;
    let Some(id) = project(s) else { return };
    s.context.storage = storage(client, &id);
    s.context.unread = s.context.storage.is_none();
    s.context.pages = pages(client, &id).unwrap_or_default();
    s.context.file = file.map(str::to_owned);
    if let Some(file) = open_file(&s.context).cloned() {
        s.context.text = Some((file.path.clone(), file.updated_at.0, read_text(&id, &file.path)));
    }
}

pub fn show_threads(s: &mut State) {
    s.panel_hidden = false;
    s.context.open = false;
    s.issues.open = false;
    s.workflows.open = false;
    crate::page::close(s);
}

pub fn open_folder(s: &mut State, path: String) {
    let panel = &mut s.context;
    panel.folder = path;
    panel.file = None;
    panel.query = None;
    panel.draft = None;
    panel.confirm = None;
    panel.notice = None;
}

fn read_text(project_id: &str, path: &str) -> Result<String, ()> {
    files::download(project_id, path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).ok_or(())
}

pub fn open(s: &mut State, path: String) {
    s.context.file = Some(path);
    s.context.draft = None;
    s.context.confirm = None;
    s.context.notice = None;
    load(s);
}

/// Reads what the open file shows, when it is not here yet.
fn load(s: &mut State) {
    let Some(id) = project(s) else { return };
    let Some(file) = open_file(&s.context).cloned() else { return };
    match kind_of(&file.path, &file.content_type, file.size.0) {
        Kind::Other => {}
        Kind::Image => {
            let key = image_key(&file);
            let known = s.context.picture.as_ref();
            if known.is_some_and(|(open, picture)| *open == key && *picture != Some(Err(()))) {
                return;
            }
            s.context.picture = Some((key.clone(), None));
            let waker = s.live.waker();
            run_jobs(s, move |_, send| {
                let picture = files::download(&id, &file.path).and_then(|bytes| pictures::decode(bytes, waker));
                send(Update::Context(id, News::Picture(key, picture.ok_or(()))));
            });
        }
        Kind::Markdown | Kind::Text => {
            let known = s.context.text.as_ref();
            if known.is_some_and(|(path, at, text)| *path == file.path && *at == file.updated_at.0 && text.is_ok()) {
                return;
            }
            run_jobs(s, move |_, send| {
                let text = read_text(&id, &file.path);
                send(Update::Context(id, News::Text(file.path, file.updated_at.0, text)));
            });
        }
    }
}

/// Applies what a job brought back, when its project is still on show.
pub fn take(s: &mut State, project_id: &str, news: News) {
    if s.route != Route::Project(project_id.to_owned()) {
        return;
    }
    match news {
        News::Storage(Some(now)) => {
            s.context.storage = Some(now);
            s.context.unread = false;
            load(s);
        }
        News::Storage(None) => {
            s.context.unread = s.context.storage.is_none();
        }
        News::Pages(now) => s.context.pages = now,
        News::Text(path, at, text) => s.context.text = Some((path, at, text)),
        News::Picture(key, picture) => {
            if let Some(open) = s.context.picture.as_mut().filter(|(open, _)| *open == key) {
                open.1 = Some(picture);
            }
        }
        News::Changed(done, result, now) => {
            s.context.busy = None;
            if now.is_some() {
                s.context.storage = now;
            }
            match result {
                Ok(()) => match done {
                    Done::File => {}
                    Done::Draft => s.context.draft = None,
                    Done::Note => s.context.note = None,
                },
                // What the person wrote stays in its form.
                Err(reason) => s.context.notice = Some(reason),
            }
            load(s);
        }
    }
}

/// Runs one change at a time, then reads the files again.
fn change(
    s: &mut State,
    done: Done,
    busy: &'static str,
    job: impl FnOnce(&Client, &str) -> Result<(), String> + Send + 'static,
) {
    let Some(id) = project(s).filter(|_| s.context.busy.is_none()) else { return };
    s.context.busy = Some(busy);
    s.context.notice = None;
    run_jobs(s, move |client, send| {
        let result = job(client, &id);
        let now = storage(client, &id);
        send(Update::Context(id, News::Changed(done, result, now)));
    });
}

pub fn pin(s: &mut State, path: String, pinned: bool) {
    change(s, Done::File, "Saving", move |client, id| {
        let payload = PinFilePayload { project_id: id.to_owned(), path, pinned };
        client.call::<PinFile>(&payload).map_err(|e| error_text(e, "That did not work. Try again."))
    });
}

/// The first press asks, the second deletes.
pub fn delete(s: &mut State, path: String) {
    if s.context.confirm.as_ref() != Some(&path) {
        s.context.confirm = Some(path);
        return;
    }
    s.context.confirm = None;
    change(s, Done::File, "Deleting", move |client, id| {
        let payload = DeleteFilePayload { project_id: id.to_owned(), path };
        client.call::<DeleteFile>(&payload).map_err(|e| error_text(e, "It was not deleted. Try again."))
    });
}

fn write(client: &Client, id: &str, path: String, content: String) -> Result<(), String> {
    let payload = WriteTextFilePayload { project_id: id.to_owned(), path, content };
    client.call::<WriteTextFile>(&payload).map_err(|e| error_text(e, "The file was not saved. Try again."))
}

pub fn save_draft(s: &mut State) {
    let (Some(path), Some(draft)) = (&s.context.file, &s.context.draft) else { return };
    let (path, content) = (path.clone(), draft.text.clone());
    change(s, Done::Draft, "Saving", move |client, id| write(client, id, path, content));
}

/// Where a new note is saved: Markdown, unless the name says something else (`notePath`).
fn note_path(name: &str) -> String {
    if name_of(name).contains('.') { name.to_owned() } else { format!("{name}.md") }
}

pub fn save_note(s: &mut State) {
    let Some((name, body)) = &s.context.note else { return };
    let (name, content) = (name.text.trim(), body.text.clone());
    if name.is_empty() || name.ends_with('/') {
        s.context.notice = Some("Give the note a file name.".into());
        return;
    }
    let path = note_path(name);
    if s.context.storage.as_ref().is_some_and(|storage| storage.files.iter().any(|file| file.path == path)) {
        s.context.notice = Some("A file with this name exists. Pick another name.".into());
        return;
    }
    change(s, Done::Note, "Saving", move |client, id| write(client, id, path, content));
}

/// Saves the instructions; they show at once.
pub fn save_instructions(s: &mut State) {
    let Some(edit) = s.context.instructions.take() else { return };
    let Some(id) = project(s) else { return };
    if let Some(project) = &mut s.data.project {
        project.instructions.clone_from(&edit.text);
    }
    let payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: None,
        github_comments: None,
        thread_limit: None,
        project_id: id.clone(),
        instructions: Some(Some(edit.text.clone())),
        name: None,
        repositories: None,
        environment_id: None,
        model: None,
        orchestrator_model: None,
        orchestrator_effort: None,
        thread_effort: None,
        pinned: None,
        icon: None,
        hue: None,
    };
    run_jobs(s, move |client, send| {
        if client.call::<UpdateProject>(&payload).is_err() {
            send(Update::Context(id, News::Changed(Done::File, Err("The instructions were not saved.".into()), None)));
        }
    });
}

/// The files at these paths and in these folders, each with its place under the open folder.
fn gather(paths: &[PathBuf], folder: &str) -> Vec<(PathBuf, String)> {
    fn walk(path: &Path, place: &str, out: &mut Vec<(PathBuf, String)>) {
        let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        // Finder's notes and git's own data are not for sharing.
        if name == ".DS_Store" || name == ".git" {
            return;
        }
        let place = format!("{place}{}", files::safe_file_name(&name));
        if path.is_file() {
            out.push((path.to_owned(), place));
            return;
        }
        let Ok(items) = std::fs::read_dir(path) else { return };
        let place = format!("{place}/");
        for item in items.flatten() {
            // A link can lead back to its own folder.
            if item.file_type().is_ok_and(|kind| !kind.is_symlink()) {
                walk(&item.path(), &place, out);
            }
        }
    }
    let mut out = Vec::new();
    for path in paths {
        walk(path, &prefix_of(folder), &mut out);
    }
    out
}

/// Uploads files and folders into the open folder, or pins them at the top.
pub fn upload(s: &mut State, paths: &[PathBuf], pinned: bool) {
    let folder = if pinned { String::new() } else { s.context.folder.clone() };
    let paths = paths.to_vec();
    change(s, Done::File, "Uploading", move |client, id| {
        for (path, place) in gather(&paths, &folder) {
            let name = name_of(&place).to_owned();
            files::put_file(id, &place, &path).map_err(|why| format!("{name}: {why}"))?;
            if pinned {
                let payload = PinFilePayload { project_id: id.to_owned(), path: place, pinned };
                client.call::<PinFile>(&payload).map_err(|_| format!("{name} was uploaded but not pinned."))?;
            }
        }
        Ok(())
    });
}

/// The + menu: upload files, upload a folder, or write a note.
pub fn add_menu(_: &mut State, tx: &mut Tx) {
    let menu = PopupMenu::new()
        .item(PopupItem::new("files", "Upload files"))
        .item(PopupItem::new("folder", "Upload a folder"))
        .separator()
        .item(PopupItem::new("note", "New note"));
    tx.popup_menu(menu, "ctx-add", |s: &mut State, picked, tx| match picked {
        Some("files") => {
            let options = FileDialogOptions { title: "Add files".into(), ..Default::default() };
            tx.open_files(options, |s: &mut State, picked, _| match picked {
                Ok(Some(paths)) => upload(s, &paths, false),
                Ok(None) => {}
                Err(e) => s.context.notice = Some(format!("Could not open the file dialog: {e}")),
            });
        }
        Some("folder") => {
            let options = FileDialogOptions { title: "Add a folder".into(), ..Default::default() };
            tx.open_folder(options, |s: &mut State, picked, _| match picked {
                Ok(Some(path)) => upload(s, &[path], false),
                Ok(None) => {}
                Err(e) => s.context.notice = Some(format!("Could not open the folder dialog: {e}")),
            });
        }
        Some("note") => {
            s.context.note = Some((TextEdit::new(prefix_of(&s.context.folder)), TextEdit::default()));
            s.context.notice = None;
            tx.focus("ctx-note-name", false);
        }
        _ => {}
    });
}

pub fn sort_menu(s: &mut State, tx: &mut Tx) {
    let now = SORTS.iter().find(|(sort, ..)| *sort == s.context.sort).map_or("", |(_, id, _)| id);
    let options = Options::new(SORTS.map(|(_, id, title)| (id, title)), now);
    crate::select::open(s, tx, "ctx-sort", options, |s: &mut State, picked| {
        if let Some((sort, ..)) = SORTS.iter().find(|(_, id, _)| picked == *id) {
            s.context.sort = *sort;
            s.context.reversed = false;
        }
    });
}

/// A press on a column's head: order by it, or turn its order around.
pub fn sort_by(s: &mut State, sort: Sort) {
    s.context.reversed = s.context.sort == sort && !s.context.reversed;
    s.context.sort = sort;
}

pub fn toggle_search(s: &mut State, tx: &mut Tx) {
    if s.context.query.take().is_none() {
        s.context.query = Some(TextEdit::default());
        tx.focus("ctx-search", false);
    }
}

/// Asks where to save a copy, then saves it.
pub fn save_copy(s: &mut State, tx: &mut Tx, path: String) {
    let Some(id) = project(s) else { return };
    let options = FileDialogOptions {
        title: "Download".into(),
        file_name: Some(name_of(&path).to_owned()),
        ..FileDialogOptions::default()
    };
    tx.save_file(options, move |s: &mut State, picked, _| {
        let Ok(Some(to)) = picked else { return };
        let (id, from) = (id.clone(), path.clone());
        change(s, Done::File, "Downloading", move |_, _| {
            let bytes = files::download_whole(&id, &from).ok_or("The file could not be downloaded.")?;
            std::fs::write(&to, bytes).map_err(|_| "Could not save the file.".to_owned())
        });
    });
}

/// Reads the open file again after it did not load.
pub fn try_file(s: &mut State) {
    s.context.text = None;
    load(s);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generated::num::Num;

    fn file(path: &str, size: f64, at: f64) -> ProjectFile {
        ProjectFile {
            path: path.into(),
            size: Num(size),
            content_type: "text/plain".into(),
            pinned: false,
            updated_at: Num(at),
        }
    }

    #[test]
    fn folders_sorting_and_search() {
        let files = [file("a/one.md", 5.0, 1.0), file("b.md", 7.0, 2.0), file("a/x/two.md", 9.0, 3.0)];
        let names = |entries: Vec<Entry<'_>>| entries.iter().map(|e| e.name().to_owned()).collect::<Vec<_>>();
        assert_eq!(names(entries_in(&files, "", Sort::Edited)), ["a", "b.md"]);
        assert_eq!(names(entries_in(&files, "a", Sort::Name)), ["one.md", "x"]);
        assert_eq!(names(matching(&files, "a", "TWO x", Sort::Size)), ["two.md"]);
        assert_eq!((note_path("v1.2/plan"), note_path("a.txt")), ("v1.2/plan.md".into(), "a.txt".into()));
    }

    #[test]
    fn a_folder_keeps_its_shape_and_leaves_clutter() {
        let root = std::env::temp_dir().join(format!("farstep-context-{}", std::process::id()));
        std::fs::create_dir_all(root.join("site/css")).unwrap();
        std::fs::create_dir_all(root.join("site/.git")).unwrap();
        for name in ["site/css/a.css", "site/.git/HEAD", "site/.DS_Store"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        let places: Vec<String> = gather(&[root.join("site")], "in").into_iter().map(|(_, place)| place).collect();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(places, ["in/site/css/a.css"]);
    }
}
