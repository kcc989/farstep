//! The widths a person gave the side parts of the window (`client/Sizes.ts`), kept on this Mac.

use rune::{Cursor, Drag, El, Phase, Tx, el};
use serde::{Deserialize, Serialize};

use crate::app::State;
use crate::generated::tokens::{self, Palette};

/// `None`: the part has its own width.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Widths {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidebar: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub panel: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub beside: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Part {
    Sidebar,
    Panel,
    Beside,
}

/// What stays for the chat, however wide the parts beside it are.
const CHAT_LEAST: f32 = 360.0;
const SIDE_LEAST: f32 = 360.0;

/// The sidebar's width; none while it is hidden.
pub fn sidebar(s: &State) -> f32 {
    if s.sidebar_hidden { 0.0 } else { s.widths.sidebar.unwrap_or(tokens::SIDEBAR_WIDTH).clamp(200.0, 420.0) }
}

/// If a thread `room` wide has a place for its own panel beside the chat.
pub fn details_fit(room: f32) -> bool {
    room >= tokens::RAIL_WIDTH + CHAT_LEAST
}

fn fit(width: f32, room: f32) -> f32 {
    width.min(room - CHAT_LEAST).max(SIDE_LEAST).round()
}

/// `--panel-width`: a third of the window, between 360px and 480px, or the width the person gave
/// it. `room` is what the chat and the panel have together.
pub fn panel(s: &State, window: f32, room: f32) -> f32 {
    if s.panel_full {
        return room;
    }
    fit(s.widths.panel.unwrap_or((window * 0.34).clamp(SIDE_LEAST, 480.0)), room)
}

/// The width of a thread beside the page: half of the room, or the width the person gave it.
pub fn beside(s: &State, room: f32) -> f32 {
    fit(s.widths.beside.unwrap_or(room / 2.0), room)
}

fn set(s: &mut State, part: Part, width: Option<f32>) {
    match part {
        Part::Sidebar => s.widths.sidebar = width,
        Part::Panel => s.widths.panel = width,
        Part::Beside => s.widths.beside = width,
    }
}

fn save(s: &State) {
    let mut saved = crate::config::read();
    saved.widths = (s.widths != Widths::default()).then_some(s.widths);
    let _unsaved = crate::config::write(&saved);
}

/// `.resizer`: the line between two parts of the window. A drag changes the width of `part`,
/// which is `now`; a double click gives the part its own width back.
pub fn handle(p: &Palette, part: Part, now: f32, room: f32) -> El {
    let least_most = match part {
        Part::Sidebar => (200.0, 420.0),
        Part::Panel | Part::Beside => (SIDE_LEAST, (room - CHAT_LEAST).max(SIDE_LEAST)),
    };
    let key = match part {
        Part::Sidebar => "resize-sidebar",
        Part::Panel => "resize-panel",
        Part::Beside => "resize-beside",
    };
    let grows = if part == Part::Sidebar { 1.0 } else { -1.0 };
    el().key(key)
        .label("Resize")
        .w(8.0)
        .cursor(Cursor::ResizeColumn)
        .no_window_drag()
        .hover_group()
        .child(el().w(2.0).h_full().fill(p.line.c()).group_opacity(0.0, 1.0).pin(Some(3.0), Some(0.0), None, Some(0.0)))
        .on_drag(move |s: &mut State, drag: &mut Drag, _: &mut Tx| {
            if drag.phase == Phase::Down {
                drag.data = now;
                return;
            }
            if drag.cancelled() {
                set(s, part, Some(drag.data));
                return;
            }
            // A press that did not move is a click.
            if drag.clicks >= 2 {
                if drag.phase == Phase::Up {
                    set(s, part, None);
                    save(s);
                }
                return;
            }
            if drag.dx != 0.0 {
                set(s, part, Some((drag.data + drag.dx * grows).clamp(least_most.0, least_most.1).round()));
            }
            if drag.phase == Phase::Up {
                save(s);
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_side_part_leaves_room_for_the_chat() {
        let widths = Widths { sidebar: Some(900.0), panel: Some(900.0), beside: Some(10.0) };
        let mut s = State { widths, ..State::default() };
        assert_eq!(sidebar(&s), 420.0);
        assert_eq!(panel(&s, 1280.0, 1000.0), 640.0);
        assert_eq!(beside(&s, 1000.0), 360.0);
        s.panel_full = true;
        assert_eq!(panel(&s, 1280.0, 1000.0), 1000.0);
    }
}
