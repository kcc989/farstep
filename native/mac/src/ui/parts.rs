//! Pieces many screens share: icons, state glyphs, the composer, elevations.

use rune::tok::TextStyle;
use rune::{Color, Cycle, El, Icon, LineCap, PopupItem, PopupMenu, Shape, Shortcut, Tx, canvas, col, el, row, text};

use crate::app::{Route, State, effort_label, entry_at, model_name, navigate, provider_name, set_thread_model};
use crate::app::{inherited_model, new_chat_current, new_chat_options, pick_new_chat_model};
use crate::beside::{go, on_side};
use crate::files;
use crate::generated::color::Shadow;
use crate::generated::contract::{Attachment, Effort, Entry, EntryMessageDirection};
use crate::generated::contract::{ModelChoice, ThreadState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::models::{FRONT, Offer, key_of, offer_for, value_of};
use crate::theme::{self, sans};
use crate::ui::context::format_bytes;
use crate::ui::controls::{chat_effort, effort_menu, pick_chat_effort};
use crate::ui::look;
use crate::web::duration;

/// Adds a shadow token's layers to an element.
pub fn elevate(mut element: El, layers: &[Shadow]) -> El {
    for layer in theme::shadows(layers) {
        element = element.box_shadow(layer);
    }
    element
}

/// A line icon from the web app's set, `size` px square, in `color`.
pub fn icon(source: &'static Icon, size: f32, color: Color) -> El {
    rune::icon(source, size).color(color)
}

/// One line of text in a style and color.
pub fn label(content: impl Into<String>, style: TextStyle, color: Color) -> El {
    text(content.into()).font(style).color(color)
}

/// Underlined text, as a link.
pub fn underlined(content: impl Into<String>, style: TextStyle, color: Color) -> El {
    let content = content.into();
    let span = rune::Span::new(0, content.len()).underline(color);
    rune::rich(content, vec![span]).font(style).color(color)
}

/// A circle as SVG path data, scaled from the 24px icon grid.
pub fn ring(cx: f32, cy: f32, r: f32, k: f32) -> String {
    let (cx, cy, r) = (cx * k, cy * k, r * k);
    format!("M{} {cy}a{r} {r} 0 1 0 {} 0a{r} {r} 0 1 0 {} 0", cx - r, 2.0 * r, -2.0 * r)
}

/// How many places the spinner's arc has in one turn.
const TURN: usize = 16;

/// Shows an element in one of the `TURN` places, and only there.
const ONE_PLACE: &[(f32, f32)] =
    &[(0.0, 1.0), (1.0 / TURN as f32 - 0.0001, 1.0), (1.0 / TURN as f32, 0.0), (0.9999, 0.0), (1.0, 1.0)];

/// The spinner ring for a working thread: a track and a quarter arc that goes round
/// (`spinner` in Icons.ts). The arc is drawn once in each place, and one of them shows.
pub fn spinner(size: f32, p: &Palette, ink: Color) -> El {
    let k = size / 24.0;
    let ring = canvas(Shape::new().stroke_svg(&ring(12.0, 12.0, 8.0, k), 2.6 * k, LineCap::Butt, p.track.c()));
    let places = (0..TURN).map(|place| {
        let turn = place as f32 / TURN as f32;
        let at = |angle: f32| (k * (12.0 + 8.0 * angle.sin()), k * (12.0 - 8.0 * angle.cos()));
        let start = turn * std::f32::consts::TAU;
        let ((x0, y0), (x1, y1)) = (at(start), at(start + std::f32::consts::FRAC_PI_2));
        let arc = format!("M{x0} {y0}A{r} {r} 0 0 1 {x1} {y1}", r = 8.0 * k);
        canvas(Shape::new().stroke_svg(&arc, 2.6 * k, LineCap::Round, ink)).size(size, size).absolute(0.0, 0.0).cycle(
            Cycle {
                period: 0.9,
                phase: turn,
                stops: ONE_PLACE,
                still: if place == 0 { 1.0 } else { 0.0 },
                fps: TURN as f32 / 0.9,
            },
        )
    });
    el().size(size, size).child(ring.size(size, size)).children(places)
}

/// `.thread-dots`: four dots that light up in turn while a thread works.
pub fn working_dots(ink: Color) -> El {
    const STOPS: &[(f32, f32)] = &[(0.0, 0.3), (0.3, 1.0), (0.6, 0.3), (1.0, 0.3)];
    row().gap(3.0).items_center().children((0..4).map(|index| {
        let phase = index as f32 * 0.125;
        el().size(3.5, 3.5).radius(999.0).fill(ink).cycle(Cycle {
            period: 1.2,
            phase,
            stops: STOPS,
            still: 0.7,
            fps: 30.0,
        })
    }))
}

/// The time of a message today, or its date before that (`clockTime`).
pub fn clock_time(at: f64) -> String {
    let zone = jiff::tz::TimeZone::system();
    let Ok(stamp) = jiff::Timestamp::from_millisecond(at as i64) else { return String::new() };
    let time = stamp.to_zoned_datetime(zone.clone());
    let today = jiff::Timestamp::now().to_zoned_datetime(zone).date() == time.date();
    time.strftime(if today { "%-I:%M %p" } else { "%b %-d" }).to_string()
}

/// `.turn-tool`: a 28px icon under a message, or in its toolbar.
pub fn tool_button(p: &Palette, glyph: &'static Icon, name: &str) -> El {
    el().size(28.0, 28.0).center().radius(6.0).hover_fill(p.sunken.c()).child(icon(glyph, 15.0, p.ink3.c())).help(name)
}

/// Copies a message; a check stands in its place for a moment.
pub fn copy_button(s: &State, p: &Palette, id: &str, text: &str) -> El {
    let done = s.copied_id() == Some(id);
    let (glyph, name) = if done { (&icons::CHECK, "Copied") } else { (&icons::COPY, "Copy") };
    let (id, text) = (id.to_owned(), text.to_owned());
    tool_button(p, glyph, name)
        .key(format!("copy-{id}"))
        .on_press(move |s: &mut State, tx: &mut Tx| crate::app::copy(s, tx, id.clone(), text.clone()))
}

/// When the turn that runs now started: the last thing that sets a thread to work (`turnStart`).
fn turn_start(entries: &[Entry]) -> Option<f64> {
    let starts = |entry: &&Entry| {
        matches!(
            entry,
            Entry::User { .. }
                | Entry::Report { .. }
                | Entry::Message { direction: EntryMessageDirection::In, .. }
                | Entry::StateChanged { state: ThreadState::Working, .. }
        )
    };
    entries.iter().rev().find(starts).map(entry_at)
}

/// `.working-line`: what the agent does now, and how long it has worked.
pub fn activity_line(s: &State, p: &Palette, text: &str) -> El {
    let style = sans(14.0, 21.0, 400.0);
    let time = turn_start(&s.data.entries).map(|since| label(duration(s.now - since), style, p.ink3.c()));
    row()
        .key("working-line")
        .h(24.0)
        .gap(8.0)
        .items_center()
        .child(spinner(13.0, p, p.primary.c()))
        .child(label(text, style, p.ink3.c()))
        .children(time)
}

/// The state glyph every view uses (`stateGlyph` in Icons.ts), 15px.
pub fn state_glyph(state: ThreadState, sign_in: bool, p: &Palette, ink2: Color) -> El {
    if sign_in {
        return icon(&icons::FAILED_W22, 15.0, p.danger.c());
    }
    match state {
        ThreadState::WaitingOnYou => el().size(8.0, 8.0).radius(999.0).fill(p.signal.c()),
        ThreadState::Idle => el().size(9.0, 9.0).radius(999.0).border(1.5, p.ink3.c()),
        ThreadState::ReadyForReview => icon(&icons::READY_W2, 15.0, ink2),
        ThreadState::Landing => icon(&icons::MERGE_W2, 15.0, ink2),
        ThreadState::Resolved => icon(&icons::CHECK_W2, 15.0, ink2),
        ThreadState::Working => spinner(15.0, p, p.ink.c()),
    }
}

/// "Opus 5.5", or "Opus 5.5 (Work)" when two accounts run it (`optionName`).
fn offer_name(offer: &Offer) -> String {
    let name = model_name(&offer.model);
    if offer.account.is_empty() { name } else { format!("{name} ({})", offer.account) }
}

/// A menu like Claude's (`ModelMenu`): names only, a check on the current one, number keys, the
/// owner's list in their order with its end under "More models", a muted note at the foot.
fn model_menu(
    options: &[Offer],
    current: &str,
    default_label: Option<String>,
    effort: Option<PopupMenu>,
    note: &str,
) -> PopupMenu {
    let mut menu = PopupMenu::new();
    let front = options.iter().take(FRONT).map(|offer| (offer.value.clone(), offer_name(offer)));
    let rows = default_label.map(|label| (String::new(), label)).into_iter().chain(front);
    for (index, (value, title)) in rows.enumerate() {
        let mut item = PopupItem::new(menu_id(&value), title).checked(value == current);
        if index < 9
            && let Ok(shortcut) = (index + 1).to_string().parse::<Shortcut>()
        {
            item = item.key_equivalent(shortcut);
        }
        menu = menu.item(item);
    }
    if options.len() > FRONT {
        let more = options[FRONT..]
            .iter()
            .map(|offer| PopupItem::new(menu_id(&offer.value), offer_name(offer)).checked(offer.value == current));
        menu = menu.separator().submenu("More models", PopupMenu::new().items(more));
    }
    if let Some(effort) = effort {
        menu = menu.separator().submenu("Effort", effort);
    }
    menu.separator().item(PopupItem::new("note", note).enabled(false))
}

/// Menu ids must not be empty: the default row is "default".
fn menu_id(value: &str) -> String {
    if value.is_empty() { "default".to_owned() } else { value.to_owned() }
}

/// The picker below the message box: the model's name, and after it one quiet word, such as the
/// effort (`.composer-foot .model-picker`).
fn picker_button(s: &State, p: &Palette, shown: String, after: Option<&'static str>) -> El {
    let style = sans(13.0, 16.0, 400.0);
    let mut picker = row()
        .key(s.at("model-picker"))
        .h(28.0)
        .px(8.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(theme::mix(p.ink, p.sheet, 0.07))
        .child(label(shown, style, p.ink.c()));
    if let Some(after) = after {
        picker = picker.child(label(after, style, p.ink3.c()));
    }
    picker
}

/// The menu of a model in Project settings, General.
pub fn settings_model_menu(s: &State, own: Option<&ModelChoice>) -> PopupMenu {
    let (options, current) = options_with(s, own);
    model_menu(&options, &current, None, None, "Change the list in Settings > Models.")
}

/// `settings_model_menu` with a first row for no choice.
pub fn model_menu_or(s: &State, own: Option<&ModelChoice>, none: &str) -> PopupMenu {
    let (options, current) = options_with(s, own);
    model_menu(&options, &current, Some(none.to_owned()), None, "Change the list in Settings > Models.")
}

/// The owner's list, and the value that stands for `own` in it. A model that is not in the
/// list comes first, so the picker still shows it (`modelOptions`).
fn options_with(s: &State, own: Option<&ModelChoice>) -> (Vec<Offer>, String) {
    let mut options = new_chat_options(s);
    let Some(own) = own else { return (options, String::new()) };
    let value = value_of(own);
    if let Some(offer) = offer_for(&options, &value) {
        let current = offer.value.clone();
        return (options, current);
    }
    let (key, model) = (key_of(&own.model), own.model.clone());
    options.insert(0, Offer { key, value: value.clone(), model, account: String::new() });
    (options, value)
}

/// The model picked for the thread on show; `None` for the project default.
fn thread_choice(s: &State) -> Option<&ModelChoice> {
    s.data.thread.as_ref().and_then(|thread| thread.model.as_ref())
}

/// The sign-in that the thread on show runs on, known from its first message on.
fn thread_runs_on(s: &State) -> Option<&'static str> {
    let choice = thread_choice(s)?;
    let credential = s.data.credentials.iter().find(|credential| credential.id == choice.credential_id)?;
    Some(provider_name(credential.provider))
}

/// The model picker in the composer, with the chat's effort: "Opus 5.6 Low".
pub fn model_picker(s: &State, p: &Palette) -> El {
    let shown = thread_choice(s)
        .or(inherited_model(s))
        .map_or_else(|| "Choose a model".to_owned(), |choice| model_name(&choice.model));
    let help = match thread_runs_on(s) {
        Some(provider) => format!("{shown} · {provider}"),
        None => "Model and effort".to_owned(),
    };
    let effort: Option<Effort> = chat_effort(s);
    picker_button(s, p, shown, effort.map(effort_label)).help(&help).on_press(pick_thread_model)
}

/// Home's `.model-picker`: the model a new chat starts on, or Connect a model.
pub fn home_model_picker(s: &State, p: &Palette) -> El {
    let Some(current) = new_chat_current(s) else {
        return picker_button(s, p, "Connect a model".to_owned(), None)
            .on_press(|s: &mut State| navigate(s, Route::Models));
    };
    picker_button(s, p, model_name(&current.model), None).on_press(|s: &mut State, tx: &mut Tx| {
        let selected = new_chat_current(s).map(|offer| offer.value).unwrap_or_default();
        let note = "New chats start on this model. Change the list in Settings > Models.";
        tx.popup_menu(
            model_menu(&new_chat_options(s), &selected, None, None, note),
            "model-picker",
            |s: &mut State, picked, _| {
                if let Some(value) = picked.filter(|value| value.contains('|')) {
                    pick_new_chat_model(s, value);
                }
            },
        );
    })
}

/// The New project dialog's picker (`.model-picker`): the model the project's threads start on.
pub fn project_model_picker(s: &State, p: &Palette, form: &crate::projects::Form) -> El {
    let style = sans(13.0, 16.0, 500.0);
    let options = new_chat_options(s);
    let current = crate::projects::current_model(s, form);
    let option = options.iter().find(|option| Some(&option.value) == current.as_ref());
    let shown = option.map_or_else(|| "Connect a model".to_owned(), |option| model_name(&option.model));
    let picker = row()
        .key("new-project-model")
        .h(32.0)
        .px(10.0)
        .gap(6.0)
        .items_center()
        .radius(999.0)
        .hover_fill(theme::mix(p.ink, p.sheet, 0.07))
        .child(label(shown, style, p.ink.c()));
    let Some(option) = option else { return link(picker, Route::Models) };
    let selected = option.value.clone();
    let chevron = icon(&icons::CHEVRON_DOWN_W22, 12.0, p.ink2.c());
    picker.child(chevron).on_press(move |s: &mut State, tx: &mut Tx| {
        let note = "The project's threads start on this model. Each can use another.";
        let menu = model_menu(&new_chat_options(s), &selected, None, None, note);
        tx.popup_menu(menu, "new-project-model", |s: &mut State, picked, _| {
            let picked = picked.filter(|value| value.contains('|')).map(str::to_owned);
            if let (Some(form), Some(value)) = (crate::projects::form(s), picked) {
                form.picked = Some(value);
            }
        });
    })
}

/// The composer's model menu: the project default, then the owner's list.
pub fn pick_thread_model(s: &mut State, tx: &mut Tx) {
    let default = match inherited_model(s) {
        Some(choice) => format!("Default ({})", model_name(&choice.model)),
        None => "Default".to_owned(),
    };
    let note = match thread_runs_on(s) {
        Some(provider) => format!("Runs on {provider}. Change the list in Settings > Models."),
        None => "Change the list in Settings > Models.".to_owned(),
    };
    let (options, current) = options_with(s, thread_choice(s).or(inherited_model(s)));
    let current = if thread_choice(s).is_some() { current } else { String::new() };
    let menu = model_menu(&options, &current, Some(default), effort_menu(s), &note);
    let right = s.right;
    tx.popup_menu(menu, s.at("model-picker"), move |s: &mut State, picked, _| {
        let Some(value) = picked else { return };
        if on_side(s, right, |s| pick_chat_effort(s, value)) {
            return;
        }
        let model = match value {
            "default" => None,
            _ => match value.split_once('|') {
                Some((id, model)) => Some(ModelChoice { credential_id: id.to_owned(), model: model.to_owned() }),
                None => return,
            },
        };
        on_side(s, right, |s| set_thread_model(s, model));
    });
}

/// `.icon-button`: a 36px square around a 17px icon, filled on hover.
pub fn icon_button(p: &Palette, glyph: &'static Icon) -> El {
    row().size(36.0, 36.0).center().radius(tokens::RADIUS_CONTROL).hover_fill(p.sunken.c()).child(icon(
        glyph,
        17.0,
        p.ink2.c(),
    ))
}

/// `.button`: 36px (32px small), raised with a control shadow, or ink for `.button-primary`.
pub fn button(p: &Palette, text: &str, primary: bool, height: f32) -> El {
    let base = row().h(height).px(14.0).center().radius(tokens::RADIUS_BUTTON);
    let body = if primary { base.fill(p.ink.c()) } else { elevate(base.fill(p.raised.c()), p.control) };
    body.child(label(text, sans(13.0, 16.0, 500.0), if primary { p.on_ink.c() } else { p.ink.c() }))
}

/// Opens `route` when the element is pressed, as a link in the web app does.
pub fn link(element: El, route: Route) -> El {
    element.on_press(move |s: &mut State| go(s, route.clone()))
}

/// `.page.settings-page`: the centred 824px column of a settings screen. It keeps its own height:
/// a scroll view around it has nothing to scroll when the column is as tall as the view.
pub fn settings_page(children: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(28.0).children(children);
    col().w_full().items_center().child(page)
}

/// `settings_page` in its own scroll view.
pub fn settings_scroll(key: &'static str, children: impl IntoIterator<Item = El>) -> El {
    col().key(key).w_full().h_full().scroll(rune::ScrollSpec { stick_bottom: false }).child(settings_page(children))
}

/// `.page-head`: title and sub line, with an optional action at the right.
pub fn page_head(p: &Palette, title: &str, sub: &str, side: Option<El>) -> El {
    let text = col()
        .grow(1.0)
        .min_w(0.0)
        .child(label(title, sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c()))
        .child(label(sub, sans(13.5, 20.25, 400.0), p.ink3.c()).wrap().mt(6.0));
    let head = row().w_full().items_end().gap(12.0).child(text);
    match side {
        Some(side) => head.child(side),
        None => head,
    }
}

/// `.ps-body > .page`: a section in the window of project settings, which scrolls.
pub fn window_page(children: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().pt(24.0).px(28.0).pb(40.0).gap(28.0).children(children);
    col().key("window-page").w_full().h_full().scroll(rune::ScrollSpec { stick_bottom: false }).child(page)
}

/// `page_head` in the window of project settings, with a smaller title.
pub fn window_head(p: &Palette, title: &str, sub: &str, side: Option<El>) -> El {
    let text = col()
        .grow(1.0)
        .min_w(0.0)
        .child(label(title, sans(18.0, 19.8, 600.0).tracking(-0.36), p.ink.c()))
        .child(label(sub, sans(13.5, 20.25, 400.0), p.ink3.c()).wrap().mt(6.0));
    row().w_full().items_end().gap(12.0).child(text).children(side)
}

/// `.setting-head`'s title and sub line.
pub fn setting_head(p: &Palette, title: &str, sub: &str) -> El {
    col()
        .grow(1.0)
        .min_w(0.0)
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap().mt(3.0))
}

/// `.button-quiet`: no fill until hovered.
pub fn quiet_button(p: &Palette, text: &str) -> El {
    row().h(32.0).px(12.0).center().radius(tokens::RADIUS_CONTROL).hover_fill(p.sunken.c()).child(label(
        text,
        sans(13.0, 16.0, 500.0),
        p.ink2.c(),
    ))
}

/// `.segmented`: one choice of a few. `pick` stores the choice pressed.
pub fn segmented<T: Copy + PartialEq + 'static>(
    p: &Palette,
    choices: &[(T, &str)],
    selected: T,
    pick: fn(&mut State, T),
) -> El {
    let segments = choices.iter().map(|&(choice, text)| {
        let on = choice == selected;
        let base = row().h(30.0).px(12.0).center().radius(8.0);
        let base = if on { elevate(base.fill(p.raised.c()), p.control) } else { base };
        base.child(label(text, sans(13.0, 16.0, 500.0), if on { p.ink.c() } else { p.ink2.c() }))
            .on_press(move |s: &mut State| pick(s, choice))
    });
    row().padding(3.0).gap(2.0).radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c()).children(segments)
}

/// `.set-list`: a raised group of rows, a hairline between each.
pub fn list_box(p: &Palette, rows: impl IntoIterator<Item = El>) -> El {
    let rows = rows.into_iter().enumerate().map(|(index, line)| {
        if index == 0 { line } else { line.border_sides([1.0, 0.0, 0.0, 0.0], p.line.c()).border_layout() }
    });
    // The shadow goes on an outer box: `clip_rounded` would clip it away.
    let inner = col().w_full().radius(tokens::RADIUS_CARD).clip_rounded(tokens::RADIUS_CARD).children(rows);
    elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group).child(inner)
}

/// A person's message: its attachments, then the grey bubble (`.msg-user-body`).
pub fn user_message(s: &State, p: &Palette, text: &str, attachments: &[Attachment]) -> El {
    // A row child keeps its full width unless it has `shrink`, and then runs past its box.
    let mut body = col().shrink().max_w(560.0).items_end().gap(6.0);
    if !attachments.is_empty() {
        body = body.child(row().justify_end().wrap().gap(6.0).children(attachments.iter().map(|item| {
            if files::IMAGE_TYPES.contains(&item.content_type.as_str()) {
                thumb(p, s.thumbs.get(&item.path), 120.0).key(item.path.clone())
            } else {
                file_chip(p, &item.name, item.size.0).key(item.path.clone())
            }
        })));
    }
    if !text.is_empty() {
        body = body.child(
            el().py(10.0)
                .px(16.0)
                .radius(18.0)
                .fill(look::bubble(s, p))
                .child(label(text, sans(14.5, 22.475, 400.0), p.ink.c()).wrap_anywhere().shrink().selectable(true)),
        );
    }
    row().w_full().justify_end().child(body)
}

/// The files an agent shows (`share_files`): pictures whole and large enough to read, other files
/// as chips. A press saves a copy.
pub fn shared_files(s: &State, p: &Palette, attachments: &[Attachment]) -> Option<El> {
    const WIDE: f32 = 560.0;
    const TALL: f32 = 240.0;
    let save = |item: &Attachment| {
        let path = item.path.clone();
        move |s: &mut State, tx: &mut Tx| crate::context::save_copy(s, tx, path.clone())
    };
    let shown = attachments.iter().map(|item| {
        let view = if !files::IMAGE_TYPES.contains(&item.content_type.as_str()) {
            file_chip(p, &item.name, item.size.0)
        } else {
            match s.thumbs.get(&item.path).map(|image| (image.pixels(), image.pixels().size())) {
                Some((pixels, (across, down))) if across > 0 && down > 0 => {
                    let ratio = across as f32 / down as f32;
                    let width = (TALL * ratio).min(WIDE);
                    el().aspect_fit(ratio)
                        .max_w(width)
                        .max_h(width / ratio)
                        .radius(tokens::RADIUS_CARD)
                        .clip_rounded(tokens::RADIUS_CARD)
                        .border(1.0, p.line.c())
                        .pixels_fit(pixels, rune::SurfaceFit::Fit)
                }
                _ => thumb(p, None, 120.0),
            }
        };
        view.key(item.path.clone()).on_press(save(item))
    });
    (!attachments.is_empty()).then(|| col().w_full().mt(10.0).gap(6.0).items_start().children(shown))
}

/// `.attach-thumb`: an image cropped to a square, or a file glyph while it loads.
fn thumb(p: &Palette, image: Option<&rune::Image>, size: f32) -> El {
    let tile = el().size(size, size).center().radius(tokens::RADIUS_CARD).fill(p.sunken.c()).border(1.0, p.line.c());
    match image {
        Some(image) => tile
            .clip_rounded(tokens::RADIUS_CARD)
            .child(el().size(size, size).pixels_fit(image.pixels(), rune::SurfaceFit::Fill)),
        None => tile.child(icon(&icons::FILE, 18.0, p.ink3.c())),
    }
}

/// `.attach-chip`: a file's glyph, name and size.
fn file_chip(p: &Palette, name: &str, size: f64) -> El {
    row()
        .max_w(260.0)
        .h(40.0)
        .px(12.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .border_layout()
        .child(icon(&icons::FILE, 15.0, p.ink2.c()))
        .child(label(name, sans(13.0, 13.0, 400.0), p.ink.c()).shrink().truncate())
        .child(label(format_bytes(size), sans(12.0, 12.0, 400.0), p.ink3.c()))
}

/// Files waiting in the composer, each with a round remove button (`.attach-staged`).
pub fn staged_files(s: &State, p: &Palette) -> El {
    row().w_full().wrap().gap(6.0).children(s.staged.iter().map(|file| {
        let item = if file.is_image() {
            thumb(p, s.thumbs.get(&format!("staged:{}", file.id)), 56.0)
        } else {
            file_chip(p, &file.name, file.size as f64)
        };
        let id = file.id.clone();
        let remove = el()
            .size(20.0, 20.0)
            .center()
            .radius(999.0)
            .fill(p.ink.c())
            .child(icon(&icons::CLOSE_W24, 11.0, p.raised.c()))
            .on_press(move |s: &mut State| {
                s.staged.retain(|file| file.id != id);
                s.thumbs.remove(&format!("staged:{id}"));
            })
            .pin(None, Some(-6.0), Some(-6.0), None);
        el().key(file.id.clone()).child(item).child(remove)
    }))
}

/// Messages the agent has not taken yet, each with Send now, Edit and Remove (`waitingMessages`).
pub fn waiting_messages(s: &State, p: &Palette) -> Vec<(String, El)> {
    let waiting = s.data.thread.as_ref().and_then(|thread| thread.waiting.as_deref()).unwrap_or_default();
    waiting
        .iter()
        .map(|message| {
            let act = |name: &str| {
                label(name, sans(12.5, 18.75, 500.0), p.ink2.c()).key(format!("{name}-{}", message.request_id))
            };
            let id = || message.request_id.clone();
            let (now, edit, remove) = (id(), id(), id());
            let text = message.text.clone();
            let mut actions = row()
                .w_full()
                .justify_end()
                .mt(6.0)
                .gap(12.0)
                .child(label("Waiting", sans(12.5, 18.75, 400.0), p.ink3.c()))
                .child(act("Send now").on_press(move |s: &mut State| crate::app::send_now(s, now.clone())));
            // A file that is already in storage cannot go back in the composer here.
            if message.attachments.is_empty() {
                actions = actions.child(act("Edit").on_press(move |s: &mut State| {
                    crate::app::take_back(s, edit.clone(), text.clone(), true);
                }));
            }
            actions = actions.child(act("Remove").on_press(move |s: &mut State| {
                crate::app::take_back(s, remove.clone(), String::new(), false);
            }));
            let body = user_message(s, p, &message.text, &message.attachments).opacity(0.6);
            (format!("waiting-{}", message.request_id), col().w_full().child(body).child(actions))
        })
        .collect()
}
