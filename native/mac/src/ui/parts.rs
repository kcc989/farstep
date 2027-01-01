//! Pieces many screens share: icons, state glyphs, the composer, elevations.

use rune::tok::TextStyle;
use rune::{Color, Cycle, El, Icon, LineCap, LoopSpec, Shape, Tx, canvas, col, el, row, text};

use crate::app::{FormSave, Route, State, discard_form, effort_label, entry_at, model_name, navigate, provider_name};
use crate::app::{inherited_model, new_chat_current, new_chat_options};
use crate::beside::{go, on_side};
use crate::files;
use crate::generated::color::Shadow;
use crate::generated::contract::{Attachment, Entry, EntryMessageDirection};
use crate::generated::contract::{ModelChoice, ReplyTo, ReplyToFrom, ThreadNow, ThreadNowKind, ThreadState};
use crate::generated::contract::{SentComments, SentCommentsOn};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::model_menu::{Place, is_open, toggle};
use crate::models::{Offer, key_of, offer_for, value_of};
use crate::pictures::{self, Room, Wanted};
use crate::replies::{self, Answering};
use crate::select::Options;
use crate::theme::{self, mono, sans};
use crate::ui::context::format_bytes;
use crate::ui::controls::chat_effort;
use crate::ui::look;
use crate::ui::prose::{typed_prose, written_words};
use crate::web::duration;

/// A menu over the app: files that are dragged over it go to the chat below.
pub fn lets_files_through(s: &State, menu: El) -> El {
    if s.files_near { menu.inert() } else { menu }
}

/// Adds a shadow token's layers to an element.
pub fn elevate(mut element: El, layers: &[Shadow]) -> El {
    for layer in theme::shadows(layers) {
        element = element.box_shadow(layer);
    }
    element
}

/// The yellow card of a comment on a text, a line of a diff or a part of a page.
pub fn comment_card(p: &Palette) -> El {
    col().w_full().py(10.0).px(12.0).radius(tokens::RADIUS_CARD).fill(p.comment.c()).border(1.0, p.comment_line.c())
}

/// The eye that hides the comments, or shows them again.
pub fn hide_button(p: &Palette, size: f32, hidden: bool) -> El {
    let (glyph, name) = if hidden { (&icons::EYE_OFF, "Show comments") } else { (&icons::EYE, "Hide comments") };
    row()
        .size(size, size)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(glyph, 16.0, p.ink2.c()))
        .help(name)
        .label(name)
}

/// A line icon from the web app's set, `size` px square, in `color`.
pub fn icon(source: &'static Icon, size: f32, color: Color) -> El {
    rune::icon(source, size).color(color)
}

/// The Farstep mark in its two greens, as `mark` in the web app's `Icons.ts`.
pub fn mark(p: &Palette, size: f32) -> El {
    el().size(size, size)
        .child(icon(&icons::MARK_RING, size, p.mark_ring.c()).absolute(0.0, 0.0))
        .child(icon(&icons::MARK_BASE, size, p.mark_base.c()).absolute(0.0, 0.0))
}

/// The picture of a place with nothing to do, as `scene` in the web app's `Icons.ts`.
pub fn scene(p: &Palette) -> El {
    let part = |source, color| icon(source, 180.0, color).absolute(0.0, 0.0);
    el().size(180.0, 144.0)
        .child(part(&icons::SCENE_SKY, p.bubble.c()))
        .child(part(&icons::SCENE_FAR, p.track.c()))
        .child(part(&icons::SCENE_RING, p.mark_ring.c()))
        .child(part(&icons::SCENE_BASE, p.mark_base.c()))
}

/// One line of text in a style and color.
pub fn label(content: impl Into<String>, style: TextStyle, color: Color) -> El {
    text(content.into()).font(style).color(color)
}

/// How a text gets more lines. The only way to do it (`bun run stack:check`): `wrap` of Rune breaks only
/// at spaces, and both of its ways keep the full width in a row, so a long address leaves its box.
pub trait Words {
    /// It goes on in the next line at the edge of its place, in the middle of a word when that word
    /// alone is too long.
    fn wraps(self) -> Self;
}

impl Words for El {
    fn wraps(self) -> Self {
        self.wrap_anywhere().shrink()
    }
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

/// The quarter arc of the spinner. It is an icon because Rune turns an icon in place, with no new
/// layout or paint of the window for each frame.
const SPINNER_ARC: Icon = Icon::svg(
    "spinner-arc",
    "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.6\" stroke-linecap=\"round\"><path d=\"M12 4a8 8 0 0 1 8 8\"/></svg>",
);

/// The spinner ring for a working thread: a track and a quarter arc that turns with each frame of
/// the screen (`spinner` in Icons.ts).
pub fn spinner(size: f32, p: &Palette, ink: Color) -> El {
    let k = size / 24.0;
    let ring = canvas(Shape::new().stroke_svg(&ring(12.0, 12.0, 8.0, k), 2.6 * k, LineCap::Butt, p.track.c()));
    let arc = rune::icon(&SPINNER_ARC, size).color(ink).absolute(0.0, 0.0).looping(LoopSpec::rotation(0.9));
    el().size(size, size).child(ring.size(size, size)).child(arc)
}

/// `.thread-dots`: four dots that light up in turn while a thread works.
pub fn working_dots(ink: Color) -> El {
    // Ease in and out: Rune draws straight lines between the stops.
    const STOPS: &[(f32, f32)] = &[
        (0.0, 0.3),
        (0.05, 0.347),
        (0.1, 0.475),
        (0.15, 0.65),
        (0.2, 0.825),
        (0.25, 0.953),
        (0.3, 1.0),
        (0.35, 0.953),
        (0.4, 0.825),
        (0.45, 0.65),
        (0.5, 0.475),
        (0.55, 0.347),
        (0.6, 0.3),
        (1.0, 0.3),
    ];
    row().gap(3.0).items_center().children((0..4).map(|index| {
        let phase = index as f32 * 0.125;
        el().size(3.5, 3.5).radius(tokens::RADIUS_PILL).fill(ink).cycle(Cycle {
            period: 1.2,
            phase,
            stops: STOPS,
            still: 0.7,
            fps: Cycle::DISPLAY_RATE,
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
    el().size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_SMALL)
        .hover_fill(p.sunken.c())
        .child(icon(glyph, 15.0, p.ink3.c()))
        .help(name)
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

/// "about 3 min left": when a step is expected to end, if anyone knows (`leftText`).
pub fn left_text(step: &ThreadNow, now: f64) -> Option<String> {
    let left = step.started_at.0 + step.usual_ms?.0 - now;
    if left <= 0.0 {
        return Some("longer than usual".into());
    }
    let minutes = (left / 60_000.0).ceil() as i64;
    Some(match minutes {
        ..60 => format!("about {minutes} min left"),
        _ => format!("about {} h {} min left", minutes / 60, minutes % 60),
    })
}

/// `.working-line`: what the agent does now, and how long it has worked.
pub fn activity_line(s: &State, p: &Palette, text: &str) -> El {
    let style = sans(14.0, 21.0, 400.0);
    // The task list says which task it is. A long command, or a wait, is what the line is for.
    let step = s.data.thread.as_ref().and_then(|thread| thread.now.as_ref());
    let step = step.filter(|step| step.kind != ThreadNowKind::Task);
    let text = step.map_or(text, |step| step.title.as_str());
    let since = step.map(|step| step.started_at.0).or_else(|| turn_start(&s.data.entries));
    let left = step.and_then(|step| left_text(step, s.now));
    let time = since.map(|since| {
        let time = duration(s.now - since);
        label(left.map_or(time.clone(), |left| format!("{time} · {left}")), style, p.ink3.c())
    });
    row()
        .key("working-line")
        .w_full()
        .h(24.0)
        .gap(8.0)
        .items_center()
        .child(spinner(13.0, p, p.primary.c()))
        .child(label(text, style, p.ink3.c()).truncate())
        .children(time)
}

/// `.loading-line`: the chat is not all here yet, or gets no news.
pub fn loading_line(s: &State, p: &Palette) -> Option<El> {
    // What is here stays, and says that no news comes.
    if s.link == crate::app::Link::Refused {
        return Some(super::failed::load(p, "New messages did not load"));
    }
    let text = label(crate::app::loading_line(s)?, sans(14.0, 24.0, 400.0), p.ink3.c());
    let line = row().key("loading-line").w_full().h(24.0).items_center();
    Some(if s.data.entries.is_empty() {
        col().w_full().pt(28.0).child(line.justify_center().child(text))
    } else {
        line.child(text)
    })
}

/// Over the first message, while there are older ones on the server.
pub fn older_line(s: &State, p: &Palette) -> Option<El> {
    let text = || label("Loading older messages", sans(14.0, 24.0, 400.0), p.ink3.c());
    s.data.part.older.then(|| row().key("older-line").w_full().h(24.0).justify_center().child(text()))
}

/// `.unread-dot`: gray is to read, blue is to do.
pub fn dot(fill: Color) -> El {
    el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(fill)
}

/// An answer that nobody has read yet (`unreadDot`).
pub fn unread_dot(p: &Palette) -> El {
    dot(p.ink3.c()).help("Unread")
}

/// The state glyph every view uses (`stateGlyph` in Icons.ts), 16px. Each state has
/// a shape of its own.
pub fn state_glyph(state: ThreadState, sign_in: bool, p: &Palette, ink2: Color) -> El {
    if sign_in {
        return icon(&icons::FAILED_W22, 15.0, p.danger.c());
    }
    match state {
        ThreadState::WaitingOnYou => icon(&icons::WAITING_W2, 16.0, p.comment_ink.c()),
        ThreadState::Idle => icon(&icons::IDLE_W24, 16.0, ink2),
        ThreadState::ReadyForReview => icon(&icons::READY_W2, 16.0, ink2),
        ThreadState::Landing => icon(&icons::MERGE_W2, 16.0, ink2),
        ThreadState::Resolved => icon(&icons::CHECK_W2, 16.0, p.ink3.c()),
        ThreadState::Working => spinner(16.0, p, p.ink.c()),
    }
}

/// "Opus 5.5", or "Opus 5.5 (Work)" when two accounts run it (`optionName`).
fn offer_name(offer: &Offer) -> String {
    let name = model_name(&offer.model);
    if offer.account.is_empty() { name } else { format!("{name} ({})", offer.account) }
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

/// The choices of a model field in a form, such as Project settings.
pub fn model_field_options(s: &State, own: Option<&ModelChoice>) -> Options {
    let (options, current) = options_with(s, own);
    Options::new(options.iter().map(|offer| (offer.value.clone(), offer_name(offer))), current)
}

/// The owner's list, and the value that stands for `own` in it. A model that is not in the
/// list comes first, so the picker still shows it (`modelOptions`).
pub fn options_with(s: &State, own: Option<&ModelChoice>) -> (Vec<Offer>, String) {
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
pub fn thread_choice(s: &State) -> Option<&ModelChoice> {
    s.data.thread.as_ref().and_then(|thread| thread.model.as_ref())
}

/// The sign-in that the thread on show runs on, known from its first message on.
pub fn thread_runs_on(s: &State) -> Option<&'static str> {
    let choice = thread_choice(s)?;
    let credential = s.data.credentials.iter().find(|credential| credential.id == choice.credential_id)?;
    Some(provider_name(credential.provider))
}

/// The picker's button while its menu is open (`.model-picker[aria-expanded="true"]`).
fn lit(button: El, s: &State, p: &Palette, place: Place) -> El {
    let open = is_open(s, place);
    let button = if open { button.fill(theme::mix(p.ink, p.sheet, 0.07)) } else { button };
    button.expanded(open)
}

/// The model picker in the composer, with the chat's effort: "Opus 5.6 Low".
pub fn model_picker(s: &State, p: &Palette) -> El {
    if !s.data.loaded && thread_choice(s).or(inherited_model(s)).is_none() {
        return el();
    }
    let shown = thread_choice(s)
        .or(inherited_model(s))
        .map_or_else(|| "Choose a model".to_owned(), |choice| model_name(&choice.model));
    let help = match thread_runs_on(s) {
        Some(provider) => format!("{shown} · {provider}"),
        None => "Model and effort".to_owned(),
    };
    let effort = chat_effort(s).map(|(level, _)| effort_label(level));
    lit(picker_button(s, p, shown, effort), s, p, Place::Chat)
        .help(&help)
        .on_press(|s: &mut State| toggle(s, Place::Chat))
}

/// Home's `.model-picker`: the model a new chat starts on, or Connect a model.
pub fn home_model_picker(s: &State, p: &Palette) -> El {
    let Some(current) = new_chat_current(s) else {
        if !s.data.loaded {
            return el();
        }
        return picker_button(s, p, "Connect a model".to_owned(), None)
            .on_press(|s: &mut State| navigate(s, Route::Models));
    };
    let effort = crate::app::new_chat_level(s).map(|(level, _)| effort_label(level));
    lit(picker_button(s, p, model_name(&current.model), effort), s, p, Place::Home)
        .on_press(|s: &mut State| toggle(s, Place::Home))
}

/// The New project dialog's picker (`.model-picker`): the model the project's threads start on.
pub fn project_model_picker(s: &State, p: &Palette, form: &crate::projects::Form) -> El {
    let style = sans(13.0, 16.0, 500.0);
    let options = new_chat_options(s);
    let current = crate::projects::current_model(s, form);
    let option = options.iter().find(|option| Some(&option.value) == current.as_ref());
    if option.is_none() && !s.data.loaded {
        return el();
    }
    let shown = option.map_or_else(|| "Connect a model".to_owned(), |option| model_name(&option.model));
    let picker = row()
        .key("new-project-model")
        .h(32.0)
        .px(10.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .hover_fill(theme::mix(p.ink, p.sheet, 0.07))
        .child(label(shown, style, p.ink.c()));
    if option.is_none() {
        return link(picker, Route::Models);
    }
    let chevron = icon(&icons::CHEVRON_DOWN_W22, 12.0, p.ink2.c());
    lit(picker, s, p, Place::NewProject).child(chevron).on_press(|s: &mut State| toggle(s, Place::NewProject))
}

/// `.icon-button`: a 36px square around a 17px icon, filled on hover.
pub fn icon_button(p: &Palette, glyph: &'static Icon) -> El {
    row().size(36.0, 36.0).center().radius(tokens::RADIUS_CONTROL).hover_fill(p.sunken.c()).child(icon(
        glyph,
        17.0,
        p.ink2.c(),
    ))
}

/// `.rail-tab`: a tab in a bar at the top. The one on show has a line around it.
pub fn bar_tab(p: &Palette, height: f32, on: bool) -> El {
    let tab = row().h(height).px(if height < 32.0 { 8.0 } else { 10.0 }).gap(7.0).items_center();
    let tab = tab.radius(tokens::RADIUS_CONTROL);
    if on { tab.fill(p.bubble.c()).border(1.0, p.bar_line.c()) } else { tab.hover_fill(p.sunken.c()) }
}

/// `.button`: 36px (32px small), raised with a control shadow, or ink for `.button-primary`. It is never
/// wider than its place: a longer text ends with "…".
pub fn button(p: &Palette, text: &str, primary: bool, height: f32) -> El {
    let base = row().h(height).max_w_full().px(14.0).center().radius(tokens::RADIUS_BUTTON);
    let body = if primary { base.fill(p.ink.c()) } else { elevate(base.fill(p.raised.c()), p.control) };
    body.child(label(text, sans(13.0, 16.0, 500.0), if primary { p.on_ink.c() } else { p.ink.c() }).truncate())
}

/// Opens `route` when the element is pressed, as a link in the web app does.
pub fn link(element: El, route: Route) -> El {
    element.on_press(move |s: &mut State| go(s, route.clone()))
}

/// A press that goes from a thread to one of its reviewers, or back, on the side that shows it.
pub fn step_link(element: El, s: &State, project_id: &str, thread_id: &str) -> El {
    let (right, project_id, thread_id) = (s.right, project_id.to_owned(), thread_id.to_owned());
    element.on_press(move |s: &mut State| crate::beside::step(s, right, project_id.clone(), thread_id.clone()))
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
        .child(label(sub, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wraps().mt(6.0));
    let head = row().w_full().items_end().gap(12.0).child(text);
    match side {
        Some(side) => head.child(side),
        None => head,
    }
}

/// `.ps-body > .page`: a section in the window of project settings, which scrolls.
pub fn window_page(head: El, children: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().pt(16.0).px(28.0).pb(40.0).gap(28.0).children(children);
    let list = col()
        .key("window-page")
        .w_full()
        .grow(1.0)
        .flex_basis(0.0)
        .min_h(0.0)
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(page);
    // The title and Save stay in view while the page scrolls.
    col().w_full().h_full().child(row().w_full().pt(24.0).px(28.0).pb(12.0).child(head)).child(list)
}

/// The role of a box that has one text field inside a margin: a press on the margin, or on a sign
/// beside the field, goes to the field. Without it, that press takes the cursor away.
pub const TEXT_BOX: &str = "textbox";

/// A text field that grows with its text up to `height`, then scrolls and keeps the caret in view.
/// `max_h` on the field itself would draw the rest of the text outside it. A long address breaks
/// where the line ends.
pub fn scrolling_field(key: String, height: f32, input: El) -> El {
    col().key(key).max_h(height).scroll(rune::ScrollSpec { stick_bottom: false }).child(input.wraps().w_full())
}

/// Discard and Save of a project settings page, with what the last Save did before them. Save is
/// dim while there is nothing to save.
pub fn save_actions(s: &State, p: &Palette, changed: bool, save: fn(&mut State)) -> El {
    let now = s.form_save;
    let runs = now.runs();
    let notice = match now {
        FormSave::Saved if !changed => Some(("Saved", p.ink3.c())),
        FormSave::Failed => Some(("Could not save", p.danger.c())),
        _ => None,
    };
    let button_of = |text: &str, primary| button(p, text, primary, 36.0);
    let press = |element: El, on: bool, act: fn(&mut State)| {
        if on { element.on_press(act) } else { element.opacity(0.45) }
    };
    row()
        .gap(8.0)
        .items_center()
        .children(
            notice
                .map(|(text, ink)| label(text, sans(tokens::TYPE_META, 18.75, 400.0), ink).pr(4.0).key("form-notice")),
        )
        .child(press(button_of("Discard", false).key("form-discard"), changed && !runs, discard_form))
        .child(press(button_of(if runs { "Saving" } else { "Save" }, true).key("form-save"), changed && !runs, save))
}

/// `page_head` in the window of project settings, with a smaller title.
pub fn window_head(p: &Palette, title: &str, sub: &str, side: Option<El>) -> El {
    let text = col()
        .grow(1.0)
        .min_w(0.0)
        .child(label(title, sans(tokens::TYPE_HEADING, 19.8, 600.0).tracking(-0.36), p.ink.c()))
        .child(label(sub, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wraps().mt(6.0));
    row().w_full().items_end().gap(12.0).child(text).children(side)
}

/// `.setting-head`'s title and sub line.
pub fn setting_head(p: &Palette, title: &str, sub: &str) -> El {
    col()
        .grow(1.0)
        .min_w(0.0)
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps().mt(3.0))
}

/// `.button-quiet`: no fill until hovered.
pub fn quiet_button(p: &Palette, text: &str) -> El {
    row()
        .h(32.0)
        .max_w_full()
        .px(12.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(label(text, sans(13.0, 16.0, 500.0), p.ink2.c()).truncate())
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
        let base = row().h(30.0).px(12.0).center().radius(tokens::RADIUS_CONTROL);
        let base = if on { elevate(base.fill(p.raised.c()), p.control) } else { base };
        base.child(label(text, sans(13.0, 16.0, 500.0), if on { p.ink.c() } else { p.ink2.c() }))
            .key(format!("segment-{text}"))
            .on_press(move |s: &mut State| pick(s, choice))
    });
    row()
        .padding(3.0)
        .gap(2.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .children(segments)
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

/// A press on a file of a message opens it over the app.
fn opens(view: El, item: &Attachment) -> El {
    let file = item.clone();
    view.key(item.path.clone())
        .help(format!("Open {}", item.name))
        .on_press(move |s: &mut State| crate::preview::open(s, file.clone(), None))
}

/// `.msg-answered`: over a message that answers another one, the start of that one. A press goes
/// to it, when it is in this chat.
fn answered_line(p: &Palette, reply: &ReplyTo) -> El {
    let words = format!("“{}”", replies::snippet(&reply.text));
    let line = row()
        .max_w(480.0)
        .shrink()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .child(icon(&icons::REPLY, 14.0, p.ink3.c()))
        .child(label(words, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).shrink().truncate());
    let line = match reply.id.clone() {
        None => line,
        Some(id) => line
            .help("Go to this message")
            .key(format!("answered-{id}"))
            .on_press(move |s: &mut State, tx: &mut Tx| crate::place::show(s, tx, &id)),
    };
    // The chat can be narrower than the line.
    row().max_w_full().child(line)
}

/// `.composer-answering`: in the message box, the message that the next one answers.
pub fn answering_card(p: &Palette, answering: &Answering) -> El {
    let remove = el()
        .size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .child(icon(&icons::CLOSE, 16.0, p.ink3.c()))
        .help("Do not reply to this message")
        .key("answering-remove")
        .on_press(|s: &mut State, tx: &mut Tx| {
            s.answering = None;
            tx.focus(s.at("composer"), false);
        });
    row()
        .w_full()
        .py(4.0)
        .pl(10.0)
        .pr(4.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .child(icon(&icons::REPLY, 16.0, p.ink3.c()))
        .child(
            row()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label(format!("“{}”", answering.text), sans(14.0, 21.0, 400.0), p.ink3.c()).shrink().truncate()),
        )
        .child(remove)
}

/// A person's message: what it answers, its attachments, then the grey bubble (`.msg-user-body`).
pub fn user_message(
    s: &State,
    p: &Palette,
    text: &str,
    attachments: &[Attachment],
    reply: Option<&ReplyTo>,
    comments: Option<&SentComments>,
) -> El {
    // A row child keeps its full width unless it has `shrink`, and then runs past its box.
    let mut body =
        col().shrink().max_w(560.0).items_end().gap(6.0).children(reply.map(|reply| answered_line(p, reply)));
    if !attachments.is_empty() {
        body = body.child(row().justify_end().flex_wrap().gap(6.0).children(attachments.iter().map(|item| {
            let view = if files::IMAGE_TYPES.contains(&item.content_type.as_str()) {
                thumb(s, p, &item.path, pictures::TILE).on_secondary_press(copies(item))
            } else {
                file_chip(p, &item.name, item.size.0)
            };
            opens(view, item)
        })));
    }
    if let Some(comments) = comments {
        return row().w_full().justify_end().child(body.w_full().child(sent_comments(s, p, comments)));
    }
    if !text.is_empty() {
        body = body.child(bubble(s, p, text));
    }
    row().w_full().justify_end().child(body)
}

/// A person's words on the color of the project.
fn bubble(s: &State, p: &Palette, text: &str) -> El {
    let typed = text.trim_start();
    // A command (`!ls *.ts`) shows as it was typed.
    let words = if typed.starts_with('!') && !typed.starts_with("![") {
        label(text, sans(tokens::TYPE_PROSE, 24.025, 400.0), p.ink.c()).wraps().selectable(true)
    } else {
        typed_prose(s, text, p)
    };
    el().py(10.0).px(16.0).radius(tokens::RADIUS_COMPOSER).fill(look::bubble(s, p)).child(words)
}

/// The comments that a person sent from a document, a diff or the running app, on a card as the one
/// of a page. Their own words have the color of a message (`SentComments.ts`).
fn sent_comments(s: &State, p: &Palette, comments: &SentComments) -> El {
    const META: TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);
    const WORDS: TextStyle = sans(14.0, 21.0, 400.0);
    let count = match comments.items.len() {
        1 => "1 comment".to_owned(),
        count => format!("{count} comments"),
    };
    let (glyph, name) = match comments.on {
        SentCommentsOn::Document => (&icons::FILE, "Document"),
        SentCommentsOn::Change => (&icons::CODE_BLOCK, "Code changes"),
        SentCommentsOn::App => (&icons::GLOBE, "Running app"),
    };
    let title = comments.document.as_ref().map_or(name, |document| document.title.as_str());
    let tile = el()
        .size(40.0, 40.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(icon(glyph, 18.0, p.ink2.c()));
    let head = row().w_full().pt(10.0).pr(14.0).pb(10.0).pl(10.0).gap(12.0).items_center().child(tile).child(
        col()
            .grow(1.0)
            .min_w(0.0)
            .gap(1.0)
            .child(label(title, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
            .child(label(count, META, p.ink3.c())),
    );
    let head = match &comments.document {
        None => head,
        Some(document) => {
            let id = document.id.clone();
            head.child(label("Open", META, p.ink3.c()))
                .hover_fill(p.sunken.c())
                .key(format!("sent-comments-{id}"))
                .on_press(move |s: &mut State| crate::page::show_listed(s, id.clone()))
        }
    };
    let own = |text: &str| {
        el().py(7.0)
            .px(12.0)
            .radius(tokens::RADIUS_CARD)
            .fill(look::bubble(s, p))
            .child(written_words(text, p, WORDS, p.ink))
    };
    let items = comments.items.iter().enumerate().map(|(at, item)| {
        let whole = item.place.is_empty() && item.quote.is_empty();
        let place = if whole { "The whole document" } else { &item.place };
        let place = (!place.is_empty()).then(|| label(place, META, p.ink3.c()).wraps().w_full());
        let quote = (!item.quote.is_empty()).then(|| {
            let style =
                if comments.on == SentCommentsOn::Change { mono(tokens::TYPE_CODE, 18.75, 400.0) } else { META };
            el().w_full()
                .pl(10.0)
                .border_sides([0.0, 0.0, 0.0, 2.0], p.track.c())
                .child(label(&item.quote, style, p.ink2.c()).wraps().max_lines(3).w_full())
        });
        let replies = item.replies.iter().flatten().map(|reply| {
            if reply.from_agent {
                let words = written_words(&reply.text, p, WORDS, p.ink);
                col().w_full().child(label("Agent", META, p.ink3.c())).child(words)
            } else {
                own(&reply.text)
            }
        });
        let view = col()
            .w_full()
            .items_start()
            .pt(12.0)
            .px(14.0)
            .pb(14.0)
            .gap(6.0)
            .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
            .children(place)
            .children(quote)
            .child(own(&item.text))
            .children(replies);
        // A press shows the passage in its document.
        match &comments.document {
            Some(document) if !item.quote.is_empty() => {
                let (id, quote) = (document.id.clone(), item.quote.clone());
                let nth = item.nth.as_ref().map_or(0, |nth| nth.0 as usize);
                view.hover_fill(p.sunken.c()).key(format!("sent-comment-{id}-{at}")).on_press(move |s: &mut State| {
                    crate::page::show_passage(s, id.clone(), quote.clone(), nth);
                })
            }
            _ => view,
        }
    });
    let card = elevate(col().w_full().radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .child(col().w_full().clip_rounded(tokens::RADIUS_CARD).child(head).children(items));
    col()
        .w_full()
        .max_w(460.0)
        .items_end()
        .gap(6.0)
        .children((!comments.note.is_empty()).then(|| bubble(s, p, &comments.note)))
        .child(card)
}

/// The files an agent shows (`share_files`): pictures whole and large enough to read, other files
/// as chips.
pub fn shared_files(s: &State, p: &Palette, attachments: &[Attachment]) -> Option<El> {
    const WIDE: f32 = pictures::SHARED.0;
    const TALL: f32 = pictures::SHARED.1;
    let shown = attachments.iter().map(|item| {
        let view = if !files::IMAGE_TYPES.contains(&item.content_type.as_str()) {
            file_chip(p, &item.name, item.size.0)
        } else {
            match s.pictures.size(&item.path) {
                Some((across, down)) if across > 0.0 && down > 0.0 => {
                    let ratio = across / down;
                    let width = (TALL * ratio).min(WIDE);
                    let place = el()
                        .aspect_fit(ratio)
                        .max_w(width)
                        .max_h(width / ratio)
                        .radius(tokens::RADIUS_CARD)
                        .clip_rounded(tokens::RADIUS_CARD)
                        .border(1.0, p.line.c())
                        .on_secondary_press(copies(item));
                    let inside = match s.pictures.get(&item.path) {
                        Some(image) => noted(s, el().pixels_fit(image.pixels(), rune::SurfaceFit::Fit), &item.path),
                        None => called(s, el().fill(p.sunken.c()), &item.path, Room::Shared),
                    };
                    place.child(inside.w_full().h_full())
                }
                _ => {
                    let icon = icon(&icons::FILE, 18.0, p.ink3.c());
                    let wait = called(s, el().center().child(icon), &item.path, Room::Shared);
                    empty_tile(p, pictures::TILE).child(wait.size(pictures::TILE, pictures::TILE))
                }
            }
        };
        opens(view, item)
    });
    (!attachments.is_empty()).then(|| col().w_full().mt(10.0).gap(6.0).items_start().children(shown))
}

/// `.attach-thumb`: an image cropped to a square, or a file glyph while it loads.
fn thumb(s: &State, p: &Palette, path: &str, size: f32) -> El {
    let inside = match s.pictures.get(path) {
        Some(image) => noted(s, el().pixels_fit(image.pixels(), rune::SurfaceFit::Fill), path),
        None => called(s, el().center().child(icon(&icons::FILE, 18.0, p.ink3.c())), path, Room::Tile),
    };
    empty_tile(p, size).clip_rounded(tokens::RADIUS_CARD).child(inside.size(size, size))
}

fn empty_tile(p: &Palette, size: f32) -> El {
    el().size(size, size).center().radius(tokens::RADIUS_CARD).fill(p.sunken.c()).border(1.0, p.line.c())
}

/// Notes when the picture comes on screen: those that nobody saw for long make room for others.
fn noted(s: &State, view: El, path: &str) -> El {
    let (right, path) = (s.right, path.to_owned());
    view.key("here").on_visible(move |s: &mut State, on, tx| {
        tx.live_only();
        if on {
            on_side(s, right, |s| pictures::seen(s, &path));
        }
    })
}

/// The place of a picture that is not here: it loads first when it comes on screen.
fn called(s: &State, view: El, path: &str, room: Room) -> El {
    let Some(from) = pictures::source(s, path) else { return view };
    let (right, wanted) = (s.right, Wanted { key: path.to_owned(), room, from });
    view.key("wait").on_visible(move |s: &mut State, on, tx| {
        tx.live_only();
        if on {
            on_side(s, right, |s| pictures::call(s, wanted.clone()));
        }
    })
}

/// A right click on the picture opens the menu that copies it.
fn copies(item: &Attachment) -> impl Fn(&mut State, rune::PointerPress, &mut Tx) + 'static {
    let item = item.clone();
    move |s, at, tx| pictures::menu(s, tx, at, &item)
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
        .child(label(format_bytes(size), sans(tokens::TYPE_META, 12.5, 400.0), p.ink3.c()))
}

/// Files waiting in the composer, each with a round remove button (`.attach-staged`).
pub fn staged_files(s: &State, p: &Palette) -> El {
    row().w_full().flex_wrap().gap(6.0).children(s.staged.iter().map(|file| {
        let item = if file.is_image() {
            thumb(s, p, &crate::preview::staged_key(file), 56.0)
        } else {
            file_chip(p, &file.name, file.size as f64)
        };
        let opened = file.clone();
        let item = item
            .key(format!("open-{}", file.id))
            .help(format!("Open {}", file.name))
            .on_press(move |s: &mut State| crate::preview::open_staged(s, &opened));
        let id = file.id.clone();
        let remove = el()
            .size(20.0, 20.0)
            .center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.ink.c())
            .child(icon(&icons::CLOSE_W24, 11.0, p.raised.c()))
            .on_press(move |s: &mut State| {
                s.staged.retain(|file| file.id != id);
                s.pictures.forget(&format!("staged:{id}"));
            })
            .pin(None, Some(-6.0), Some(-6.0), None);
        el().key(file.id.clone()).child(item).child(remove)
    }))
}

/// Messages on their way to the server, which look like sent ones (`sendingMessages`).
pub fn sending_messages(s: &State, p: &Palette) -> Vec<(String, El)> {
    let view = |message: &crate::sending::Sending| {
        let reply = message.answering.as_ref().map(|answering| ReplyTo {
            id: Some(answering.id.clone()),
            from: ReplyToFrom::Agent,
            thread_id: None,
            aside: None,
            text: answering.text.clone(),
        });
        let body = user_message(s, p, &message.text, &message.attachments, reply.as_ref(), None);
        (format!("sending-{}", message.request_id), body)
    };
    crate::sending::on_show(s).into_iter().map(view).collect()
}

/// Messages the agent has not taken yet, each with Send now, Edit and Remove (`waitingMessages`).
pub fn waiting_messages(s: &State, p: &Palette) -> Vec<(String, El)> {
    let waiting = s.data.thread.as_ref().and_then(|thread| thread.waiting.as_deref()).unwrap_or_default();
    waiting
        .iter()
        .map(|message| {
            let act = |name: &str| {
                label(name, sans(tokens::TYPE_META, 18.75, 500.0), p.ink2.c())
                    .key(format!("{name}-{}", message.request_id))
            };
            let id = || message.request_id.clone();
            let (now, edit, remove) = (id(), id(), id());
            let text = message.text.clone();
            let answering = Answering::again(message.reply_to.as_ref());
            let mut actions = row()
                .w_full()
                .justify_end()
                .mt(6.0)
                .gap(12.0)
                .child(label("Waiting", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
                .child(act("Send now").on_press(move |s: &mut State| crate::app::send_now(s, now.clone())));
            // A file that is already in storage cannot go back in the composer here.
            if message.attachments.is_empty() {
                actions = actions.child(act("Edit").on_press(move |s: &mut State| {
                    crate::app::take_back(s, edit.clone(), text.clone(), answering.clone(), true);
                }));
            }
            actions = actions.child(act("Remove").on_press(move |s: &mut State| {
                crate::app::take_back(s, remove.clone(), String::new(), None, false);
            }));
            let (reply, comments) = (message.reply_to.as_ref(), message.comments.as_ref());
            let body = user_message(s, p, &message.text, &message.attachments, reply, comments).opacity(0.6);
            (format!("waiting-{}", message.request_id), col().w_full().child(body).child(actions))
        })
        .collect()
}
