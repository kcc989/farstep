//! A project's own icon and color (`iconOf`, `hueOf` in the contract), and the dialog that
//! changes them (`lookPicker`).

use rune::{El, Icon, col, el, row};

use super::layer::sheet;
use super::parts::{icon, label, link};
use crate::app::{Route, State};
use crate::generated::color::Rgba;
use crate::generated::contract::{Project, ProjectHue, ProjectIcon, ProjectRef};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::layer::{is_chat, pick_hue, pick_icon};
use crate::theme::{self, sans};

/// The hues a new project gets. Gray is only for an owner who asks for it.
const STARTING_HUES: [ProjectHue; 6] =
    [ProjectHue::Violet, ProjectHue::Blue, ProjectHue::Teal, ProjectHue::Green, ProjectHue::Orange, ProjectHue::Pink];

const ICONS: [(ProjectIcon, &str); 16] = [
    (ProjectIcon::Folder, "Folder"),
    (ProjectIcon::Terminal, "Terminal"),
    (ProjectIcon::Keyboard, "Keyboard"),
    (ProjectIcon::Database, "Database"),
    (ProjectIcon::Globe, "Globe"),
    (ProjectIcon::Chart, "Chart"),
    (ProjectIcon::Briefcase, "Briefcase"),
    (ProjectIcon::Cart, "Cart"),
    (ProjectIcon::Home, "Home"),
    (ProjectIcon::Heart, "Heart"),
    (ProjectIcon::Book, "Book"),
    (ProjectIcon::Flask, "Flask"),
    (ProjectIcon::Rocket, "Rocket"),
    (ProjectIcon::Camera, "Camera"),
    (ProjectIcon::Music, "Music"),
    (ProjectIcon::Star, "Star"),
];

/// A project starts with a color from its id, so it is the same on every device.
fn hue_of(project: &Project) -> ProjectHue {
    let sum: usize = project.id.encode_utf16().map(usize::from).sum();
    project.hue.flatten().unwrap_or(STARTING_HUES[sum % STARTING_HUES.len()])
}

fn icon_of(project: &Project) -> ProjectIcon {
    project.icon.flatten().unwrap_or(ProjectIcon::Folder)
}

pub const fn glyph(name: ProjectIcon) -> &'static Icon {
    match name {
        ProjectIcon::Folder => &icons::FOLDER,
        ProjectIcon::Terminal => &icons::TERMINAL,
        ProjectIcon::Keyboard => &icons::KEYBOARD,
        ProjectIcon::Database => &icons::DATABASE,
        ProjectIcon::Globe => &icons::GLOBE,
        ProjectIcon::Chart => &icons::CHART,
        ProjectIcon::Briefcase => &icons::BRIEFCASE,
        ProjectIcon::Cart => &icons::CART,
        ProjectIcon::Home => &icons::HOME,
        ProjectIcon::Heart => &icons::HEART,
        ProjectIcon::Book => &icons::BOOK,
        ProjectIcon::Flask => &icons::FLASK,
        ProjectIcon::Rocket => &icons::ROCKET,
        ProjectIcon::Camera => &icons::CAMERA,
        ProjectIcon::Music => &icons::MUSIC,
        ProjectIcon::Star => &icons::STAR,
    }
}

const fn color(p: &Palette, hue: ProjectHue) -> Rgba {
    match hue {
        ProjectHue::Violet => p.hue_violet,
        ProjectHue::Blue => p.hue_blue,
        ProjectHue::Teal => p.hue_teal,
        ProjectHue::Green => p.hue_green,
        ProjectHue::Orange => p.hue_orange,
        ProjectHue::Pink => p.hue_pink,
        ProjectHue::Gray => p.hue_gray,
    }
}

/// `.project-icon`
pub fn project_icon(p: &Palette, project: &Project, size: f32) -> El {
    icon(glyph(icon_of(project)), size, color(p, hue_of(project)).c())
}

/// `projectLink`: another project by its icon and name, for a line of text. A press opens it.
pub fn project_link(p: &Palette, key: String, project: &ProjectRef, size: f32, line: f32) -> El {
    let to = row()
        .key(key)
        .gap(5.0)
        .items_center()
        .min_w(0.0)
        .max_w_full()
        .child(icon(glyph(project.icon), 15.0, color(p, project.hue).c()))
        .child(label(&project.name, sans(size, line, 500.0), p.ink.c()).truncate().max_lines(1).min_w(0.0))
        .help(format!("Open the project “{}”", project.name));
    link(to, Route::Project(project.id.clone()))
}

/// The icon beside the name in Project settings, which opens the picker (`.look-button`).
pub fn look_button(p: &Palette, project: &Project) -> El {
    let hue = color(p, hue_of(project));
    el().size(38.0, 38.0)
        .center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(theme::mix(hue, p.sheet, 0.15))
        .hover_fill(theme::mix(hue, p.sheet, 0.25))
        .child(project_icon(p, project, 18.0))
        .key("project-look")
        .label("Icon and color")
        .help("Icon and color")
}

/// The fill of the owner's messages: a project's color, or gray in a chat (`.project-tint`).
pub fn bubble(s: &State, p: &Palette) -> rune::Color {
    match s.data.project.as_ref().filter(|project| !is_chat(project)) {
        Some(project) => theme::mix(color(p, hue_of(project)), p.sheet, 0.15),
        None => p.bubble.c(),
    }
}

/// The dialog behind "Icon and color".
pub fn picker(p: &Palette, project: &Project) -> El {
    let (now, shape) = (hue_of(project), icon_of(project));
    let hues = STARTING_HUES.into_iter().chain([ProjectHue::Gray]).map(|hue| {
        let ring = el().size(26.0, 26.0).radius(tokens::RADIUS_PILL).center();
        let ring = if hue == now { ring.border(1.5, color(p, hue).c()) } else { ring };
        let dot = el().size(18.0, 18.0).radius(tokens::RADIUS_PILL).fill(color(p, hue).c());
        let id = project.id.clone();
        el().size(38.0, 34.0)
            .center()
            .radius(tokens::RADIUS_CONTROL)
            .hover_fill(p.sunken.c())
            .child(ring.child(dot))
            .key(format!("hue-{hue:?}"))
            .label(format!("{hue:?}"))
            .on_press(move |s: &mut State| pick_hue(s, &id, hue))
    });
    let tile = |(name, title): &(ProjectIcon, &'static str)| {
        let (name, on) = (*name, *name == shape);
        let id = project.id.clone();
        let tile = el().size(62.0, 44.0).center().radius(tokens::RADIUS_CONTROL);
        let tile =
            if on { tile.fill(theme::mix(color(p, now), p.raised, 0.15)) } else { tile.hover_fill(p.sunken.c()) };
        tile.child(icon(glyph(name), 19.0, if on { color(p, now).c() } else { p.ink2.c() }))
            .key(format!("icon-{name:?}"))
            .label(*title)
            .on_press(move |s: &mut State| pick_icon(s, &id, name))
    };
    let shapes = ICONS.chunks(4).map(|line| row().w_full().justify_between().children(line.iter().map(tile)));
    sheet(p, 320.0, "Icon and color")
        .child(row().w_full().justify_between().children(hues))
        .child(col().w_full().gap(4.0).children(shapes))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same project has the same color on the web (`hueOf`).
    #[test]
    fn a_new_project_gets_its_color_from_its_id() {
        let project = |id: &str| -> Project {
            serde_json::from_value(serde_json::json!({
                "id": id, "name": "", "orchestratorId": "o", "instructions": "", "repositories": [], "mcp": [], "createdAt": 0
            }))
            .expect("a project")
        };
        // 'a' + 'b' = 195, and 195 % 6 = 3.
        assert_eq!(hue_of(&project("ab")), ProjectHue::Green);
        // 'a' = 97, and 97 % 6 = 1.
        assert_eq!(hue_of(&project("a")), ProjectHue::Blue);
    }
}
