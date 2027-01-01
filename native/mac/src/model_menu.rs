//! The model menu below the message box (`ModelMenu.ts`): which rows it has, and what the
//! pointer and the keys do in it. `ui/model_menu.rs` draws it.

use rune::{Key, KeyEvent, Tx};

use crate::app::{
    State, effort_label, go_on_with, inherited_model, model_name, new_chat_current, new_chat_options,
    pick_new_chat_model, set_thread_model,
};
use crate::beside::on_side;
use crate::generated::contract::{Effort, ModelChoice};
use crate::layer::Layer;
use crate::models::{FRONT, Offer};
use crate::reviews::takes_messages;
use crate::ui::controls::{chat_effort, set_chat_effort};
use crate::ui::notice::ends_with_fault;
use crate::ui::parts::{options_with, thread_choice, thread_runs_on};

/// The button that the menu opens on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Place {
    Chat,
    Home,
    NewProject,
    /// The card of an error: the failed turn goes on with the picked model.
    Fault,
}

/// The lists that open beside the menu.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Side {
    Effort,
    More,
}

/// The row that is lit: in the menu, or in the list beside it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mark {
    pub beside: bool,
    pub at: usize,
}

/// The open menu.
#[derive(Debug, Clone, PartialEq)]
pub struct Menu {
    pub place: Place,
    /// The side of the app that it belongs to (`beside.rs`).
    pub right: bool,
    pub side: Option<Side>,
    pub mark: Option<Mark>,
    /// Where the pointer was at its last move over a row.
    pointer: Option<(f32, f32)>,
}

/// What a row does.
#[derive(Debug, Clone, PartialEq)]
pub enum Act {
    /// "credentialId|model".
    Model(String),
    Effort(Effort),
    Open(Side),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub act: Act,
    pub name: String,
    /// Gray text: the account of a model, or the effort in use.
    pub sub: String,
    /// It is the current one.
    pub on: bool,
}

pub struct Rows {
    /// The models, then the rows that open a list.
    pub main: Vec<Row>,
    /// The open list beside the menu.
    pub beside: Vec<Row>,
    pub note: String,
}

impl Rows {
    fn at(&self, mark: Mark) -> Option<&Row> {
        if mark.beside { &self.beside } else { &self.main }.get(mark.at)
    }
}

/// The button's key.
pub fn anchor(menu: &Menu) -> &'static str {
    match (menu.place, menu.right) {
        (Place::NewProject, _) => "new-project-model",
        (Place::Fault, true) => "fault-model-right",
        (Place::Fault, false) => "fault-model",
        (_, true) => "model-picker-right",
        (_, false) => "model-picker",
    }
}

pub fn is_open(s: &State, place: Place) -> bool {
    s.model_menu.as_ref().is_some_and(|menu| menu.place == place && menu.right == s.right)
}

/// Opens the menu, or closes it when it is open.
pub fn toggle(s: &mut State, place: Place) {
    s.model_menu = match s.model_menu.take() {
        Some(_) => None,
        None => Some(Menu { place, right: s.right, side: None, mark: None, pointer: None }),
    };
}

/// The models that a failed turn of the thread on show can go on with. A reviewer's model is
/// picked in the project's settings.
pub fn other_models(s: &State) -> Vec<Offer> {
    if !s.data.thread.as_ref().is_some_and(takes_messages) {
        return Vec::new();
    }
    let (options, current) = options_with(s, thread_choice(s).or(inherited_model(s)));
    options.into_iter().filter(|offer| offer.value != current).collect()
}

/// The menu's rows; `None` when what it was opened for is gone.
pub fn rows(s: &State, menu: &Menu) -> Option<Rows> {
    let s = if s.right == menu.right { s } else { s.beside.as_deref()? };
    let (options, current, note) = match menu.place {
        Place::Chat => {
            s.data.thread.as_ref()?;
            let (options, current) = options_with(s, thread_choice(s).or(inherited_model(s)));
            let note = match thread_runs_on(s) {
                Some(provider) => format!("Runs on {provider}. Change the list in Settings > Models."),
                None => "Change the list in Settings > Models.".to_owned(),
            };
            (options, current, note)
        }
        Place::Home => {
            let current = new_chat_current(s)?.value;
            let note = "New chats start on this model. Change the list in Settings > Models.";
            (new_chat_options(s), current, note.to_owned())
        }
        Place::NewProject => {
            let Some(Layer::NewProject(form)) = &s.layer else { return None };
            let current = crate::projects::current_model(s, form)?;
            let note = "The project's threads start on this model. Each can use another.";
            (new_chat_options(s), current, note.to_owned())
        }
        Place::Fault => {
            // The turn can run again by itself while the menu is open.
            if !ends_with_fault(&s.data.entries) {
                return None;
            }
            let note = "The work goes on at once with the model that you pick.";
            (other_models(s), String::new(), note.to_owned())
        }
    };
    let model = |offer: &Offer| Row {
        on: current == offer.value,
        act: Act::Model(offer.value.clone()),
        name: model_name(&offer.model),
        sub: offer.account.clone(),
    };
    let opener =
        |side, name: &str, sub: &str| Row { act: Act::Open(side), name: name.into(), sub: sub.into(), on: false };

    let mut main: Vec<Row> = options.iter().take(FRONT).map(model).collect();
    let effort = match menu.place {
        Place::Chat => chat_effort(s),
        Place::Home => crate::app::new_chat_level(s),
        Place::NewProject | Place::Fault => None,
    };
    main.extend(effort.iter().map(|(level, _)| opener(Side::Effort, "Effort", effort_label(*level))));
    main.extend((options.len() > FRONT).then(|| opener(Side::More, "More models", "")));

    let beside = match menu.side {
        None => Vec::new(),
        Some(Side::More) => options.iter().skip(FRONT).map(model).collect(),
        Some(Side::Effort) => effort
            .iter()
            .flat_map(|(current, levels)| levels.iter().map(move |level| (level, level == current)))
            .map(|(level, on)| Row {
                act: Act::Effort(*level),
                name: effort_label(*level).to_owned(),
                sub: String::new(),
                on,
            })
            .collect(),
    };
    Some(Rows { main, beside, note })
}

/// A press on a row, or Return.
pub fn act(s: &mut State, act: &Act) {
    if let Act::Open(side) = act {
        if let Some(menu) = &mut s.model_menu {
            menu.side = Some(*side);
        }
        return;
    }
    let Some(menu) = s.model_menu.take() else { return };
    on_side(s, menu.right, |s| match (act, menu.place) {
        (Act::Effort(effort), Place::Home) => s.new_chat_effort = Some(*effort),
        (Act::Effort(effort), _) => set_chat_effort(s, *effort),
        (Act::Model(value), Place::Chat | Place::Fault) => {
            if let Some((id, model)) = value.split_once('|') {
                let choice = ModelChoice { credential_id: id.to_owned(), model: model.to_owned() };
                match menu.place {
                    Place::Fault => go_on_with(s, choice),
                    _ => set_thread_model(s, Some(choice)),
                }
            }
        }
        (Act::Model(value), Place::Home) => pick_new_chat_model(s, value),
        (Act::Model(value), Place::NewProject) => {
            if let Some(form) = crate::projects::form(s) {
                form.picked = Some(value.clone());
            }
        }
        (Act::Open(_), _) => {}
    });
}

/// The pointer moved over a row, to a point of the window.
pub fn over(s: &mut State, mark: Mark, act: &Act, to: (f32, f32)) {
    let Some(menu) = &mut s.model_menu else { return };
    let from = menu.pointer.replace(to);
    let opens = if let Act::Open(side) = act { Some(*side) } else { None };
    if !mark.beside {
        // A pointer that goes more to the side than up or down is on its way to the open list,
        // so the rows it crosses do not close that list.
        let aside = from.is_none_or(|from| (to.0 - from.0).abs() >= (to.1 - from.1).abs());
        if menu.side.is_some() && menu.side != opens && aside {
            return;
        }
        menu.side = opens;
    }
    menu.mark = Some(mark);
}

/// The pointer left the menu. While a list is open beside it, the row of that list stays lit.
pub fn left(s: &mut State) {
    if let Some(menu) = &mut s.model_menu
        && menu.side.is_none()
    {
        menu.mark = None;
    }
}

/// The key of a row, for the scroll to it.
pub fn row_key(mark: Mark) -> String {
    format!("model-menu-{}{}", if mark.beside { "side-" } else { "" }, mark.at)
}

/// The keys while the menu is open: it takes them all, apart from those of the app's commands.
pub fn key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = s.model_menu.clone() else { return false };
    let Some(rows) = rows(s, &menu) else {
        s.model_menu = None;
        return false;
    };
    let lit = menu.mark.and_then(|mark| rows.at(mark));
    let mut next = menu.clone();
    match &ev.key {
        Key::Command(key) => {
            s.model_menu = None;
            return *key == '.';
        }
        Key::Escape => {
            s.model_menu = None;
            return true;
        }
        Key::Up | Key::Down => {
            let beside = menu.mark.is_some_and(|mark| mark.beside);
            let count = if beside { rows.beside.len() } else { rows.main.len() };
            let at = match (menu.mark, ev.key == Key::Down) {
                (None, true) => 0,
                (None, false) => count - 1,
                (Some(mark), true) => (mark.at + 1) % count,
                (Some(mark), false) => (mark.at + count - 1) % count,
            };
            next.mark = Some(Mark { beside, at });
            if !beside {
                next.side = None;
            }
        }
        Key::Left => {
            if let Some(side) = menu.side {
                let at = rows.main.iter().position(|row| row.act == Act::Open(side));
                next.mark = at.map(|at| Mark { beside: false, at });
                next.side = None;
            }
        }
        Key::Enter | Key::Right => match lit.map(|row| row.act.clone()) {
            Some(Act::Open(side)) => {
                next.side = Some(side);
                let at = self::rows(s, &next).and_then(|rows| rows.beside.iter().position(|row| row.on));
                next.mark = Some(Mark { beside: true, at: at.unwrap_or(0) });
            }
            Some(picked) if ev.key == Key::Enter => {
                act(s, &picked);
                return true;
            }
            _ => {}
        },
        Key::Text(text) => {
            let at = text.parse::<usize>().ok().filter(|number| (1..=9).contains(number));
            let row = at.and_then(|number| rows.main.get(number - 1));
            if let Some(Row { act: picked @ Act::Model(_), .. }) = row {
                act(s, picked);
            }
            return true;
        }
        _ => {}
    }
    if let Some(mark) = next.mark {
        tx.scroll_into_view(row_key(mark));
    }
    s.model_menu = Some(next);
    true
}

#[cfg(test)]
mod tests {
    use super::{Act, Mark, Menu, Place, Side, over};
    use crate::app::State;

    #[test]
    fn a_list_stays_open_for_a_pointer_on_its_way_to_it() {
        let menu = Menu { place: Place::Chat, right: false, side: None, mark: None, pointer: None };
        let mut s = State { model_menu: Some(menu), ..State::default() };
        let (model, effort) = (Act::Model(String::new()), Act::Open(Side::Effort));
        let row = |at| Mark { beside: false, at };
        let side = |s: &State| s.model_menu.as_ref().and_then(|menu| menu.side);

        over(&mut s, row(9), &effort, (200.0, 300.0));
        assert_eq!(side(&s), Some(Side::Effort));
        // Across a model's row, to the left: open. Up over the models: closed.
        over(&mut s, row(8), &model, (180.0, 290.0));
        assert_eq!(side(&s), Some(Side::Effort));
        over(&mut s, row(7), &model, (178.0, 250.0));
        assert_eq!(side(&s), None);
        assert_eq!(s.model_menu.and_then(|menu| menu.mark), Some(row(7)));
    }
}
