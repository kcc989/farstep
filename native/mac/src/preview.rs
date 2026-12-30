//! A file of a message, open over the app: a picture, its text, or, for other files, Quick Look.
//! The file is in storage, or on this Mac while it waits in the message box.

use std::path::{Path, PathBuf};

use rune::Tx;

use crate::app::{State, Update, run_jobs};
use crate::context::{Kind, kind_of, name_of};
use crate::files::{self, Staged};
use crate::generated::contract::Attachment;
use crate::generated::num::Num;
use crate::layer::Layer;
use crate::pictures::Full;

#[derive(Debug, Clone, PartialEq)]
pub struct Preview {
    pub file: Attachment,
    /// Where the file is on this Mac, before it is sent.
    pub local: Option<PathBuf>,
    pub text: Option<String>,
    /// The picture at its full size. The small one of the chat shows until it is here.
    pub picture: Option<Full>,
    pub failed: bool,
    /// The file is on its way to Quick Look.
    pub busy: bool,
}

/// What a job of the open file brought back.
pub enum News {
    Text(String),
    Picture(Full),
    /// A copy on this Mac that Quick Look can show.
    Copy(PathBuf),
    Failed,
}

impl Preview {
    pub fn kind(&self) -> Kind {
        kind_of(&self.file.name, &self.file.content_type, self.file.size.0)
    }
}

/// The key of the picture of a file that waits to be sent.
pub fn staged_key(file: &Staged) -> String {
    format!("staged:{}", file.id)
}

/// Opens a file that waits in the message box.
pub fn open_staged(s: &mut State, file: &Staged) {
    let shown = Attachment {
        path: staged_key(file),
        name: file.name.clone(),
        content_type: file.content_type.clone(),
        size: Num(file.size as f64),
    };
    open(s, shown, Some(file.path.clone()));
}

pub fn open(s: &mut State, file: Attachment, local: Option<PathBuf>) {
    let local = local.or_else(|| crate::first::local_file(s, &file.path));
    let preview = Preview { file, local, text: None, picture: None, failed: false, busy: false };
    let kind = preview.kind();
    let path = preview.file.path.clone();
    let (read, waker) = (reader(s, &preview), s.live.waker());
    s.layer = Some(Layer::File(Box::new(preview)));
    if kind == Kind::Other {
        return;
    }
    run_jobs(s, move |_, send| {
        send(match read() {
            None => Update::Preview(path, News::Failed),
            Some(bytes) if kind == Kind::Image => {
                let picture = crate::pictures::decode(bytes, waker);
                Update::Preview(path, picture.map_or(News::Failed, News::Picture))
            }
            Some(bytes) => Update::Preview(path, News::Text(String::from_utf8_lossy(&bytes).into_owned())),
        });
    });
}

/// Reads the bytes of the file, off the UI thread.
fn reader(s: &State, preview: &Preview) -> impl FnOnce() -> Option<Vec<u8>> + Send + 'static {
    reader_of(s, &preview.file.path, preview.local.clone())
}

/// Reads the bytes of the file at `path`, which is on this Mac or in storage.
pub fn reader_of(
    s: &State,
    path: &str,
    local: Option<PathBuf>,
) -> impl FnOnce() -> Option<Vec<u8>> + Send + use<> + 'static {
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let local = local.or_else(|| crate::first::local_file(s, path));
    let path = path.to_owned();
    move || match local {
        Some(local) => std::fs::read(local).ok(),
        None => files::download_whole(&project_id, &path),
    }
}

/// Where the copy for Quick Look goes. Its name keeps the extension: that says how to show it.
fn copy_place(path: &str) -> PathBuf {
    std::env::temp_dir().join("farstep-preview").join(files::safe_file_name(name_of(path)))
}

/// Shows the file in Quick Look, which reads many types and runs nothing.
pub fn look(s: &mut State, tx: &mut Tx) {
    let Some(Layer::File(preview)) = &mut s.layer else { return };
    if preview.busy {
        return;
    }
    if let Some(local) = preview.local.clone() {
        preview.failed = !show(tx, &local);
        return;
    }
    (preview.busy, preview.failed) = (true, false);
    let preview = preview.clone();
    let (read, path) = (reader(s, &preview), preview.file.path);
    run_jobs(s, move |_, send| {
        let place = copy_place(&path);
        let kept = read().filter(|bytes| {
            place.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok())
                && std::fs::write(&place, bytes).is_ok()
        });
        send(Update::Preview(path, if kept.is_some() { News::Copy(place) } else { News::Failed }));
    });
}

fn show(tx: &mut Tx, path: &Path) -> bool {
    tx.quick_look_path(path).is_ok()
}

/// Applies what a job brought back, when its file is still open.
pub fn take(s: &mut State, tx: &mut Tx, path: &str, news: News) {
    match &news {
        News::Picture(full) => crate::pictures::take_copy(s, tx, path, Ok(full.clone())),
        News::Failed => crate::pictures::take_copy(s, tx, path, Err(())),
        _ => {}
    }
    let Some(Layer::File(preview)) = &mut s.layer else { return };
    if preview.file.path != path {
        return;
    }
    preview.busy = false;
    match news {
        News::Text(text) => preview.text = Some(text),
        News::Picture(full) => preview.picture = Some(full),
        News::Copy(place) => preview.failed = !show(tx, &place),
        News::Failed => preview.failed = true,
    }
}

/// Reads the open file again after it did not load.
pub fn try_again(s: &mut State) {
    if let Some(Layer::File(preview)) = &s.layer {
        let (file, local) = (preview.file.clone(), preview.local.clone());
        open(s, file, local);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_stays_in_its_folder() {
        let folder = std::env::temp_dir().join("farstep-preview");
        assert_eq!(copy_place("attachments/thr_1/ab-plan.pdf"), folder.join("ab-plan.pdf"));
        assert_eq!(copy_place("attachments/thr_1/.."), folder.join("file"));
    }
}
