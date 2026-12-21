//! Pieces many screens share: icons, state glyphs, the composer, elevations.

use rune::tok::TextStyle;
use rune::{
    Color, El, Icon, LineCap, PopupItem, PopupMenu, Shape, Shortcut, Tx, canvas, col, el, row, text, text_input,
};

use crate::app::{Effective, effort_label, new_chat_current, new_chat_options, pick_new_chat_model, resolve_controls};
use crate::app::{
    Route, State, model_name, navigate, pick_files, picker_models, provider_name, send, set_thread_model, stage_files,
};
use crate::files;
use crate::generated::color::Shadow;
use crate::generated::contract::Attachment;
use crate::generated::contract::{ModelChoice, ModelEntry, PermissionMode, Provider, ThreadState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{self, sans};
use crate::ui::context::format_bytes;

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
fn ring(cx: f32, cy: f32, r: f32, k: f32) -> String {
    let (cx, cy, r) = (cx * k, cy * k, r * k);
    format!("M{} {cy}a{r} {r} 0 1 0 {} 0a{r} {r} 0 1 0 {} 0", cx - r, 2.0 * r, -2.0 * r)
}

/// The spinner ring for a working thread: a track and a quarter arc (`spinner` in Icons.ts).
pub fn spinner(size: f32, p: &Palette, ink: Color) -> El {
    let k = size / 24.0;
    let arc = format!("M{} {}a{} {} 0 0 1 {} {}", 12.0 * k, 4.0 * k, 8.0 * k, 8.0 * k, 8.0 * k, 8.0 * k);
    canvas(Shape::new().stroke_svg(&ring(12.0, 12.0, 8.0, k), 2.6 * k, LineCap::Butt, p.track.c()).stroke_svg(
        &arc,
        2.6 * k,
        LineCap::Round,
        ink,
    ))
    .size(size, size)
}

/// `.working-line`: what the agent does now. It keeps its place while it has nothing to say, so
/// the text above it does not move when it comes and goes.
pub fn activity_line(p: &Palette, text: Option<&str>) -> El {
    let line = row().key("working-line").h(20.0).gap(8.0).items_center();
    match text {
        Some(text) => line.child(spinner(13.0, p, p.ink3.c())).child(label(text, sans(13.0, 19.5, 400.0), p.ink3.c())),
        None => line,
    }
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

/// A 17px box that centers a glyph, as `.side-icon` does.
pub fn glyph_box(glyph: El) -> El {
    el().size(17.0, 17.0).center().child(glyph)
}

/// The send button: a 32px ink circle with an up arrow (`.send-button`), dimmed while empty.
pub fn send_button(p: &Palette, enabled: bool) -> El {
    let alpha = if enabled { 1.0 } else { 0.3 };
    el().size(32.0, 32.0).radius(999.0).fill(theme::mix(p.ink, p.raised, alpha)).center().child(icon(
        &icons::ARROW_UP_W24,
        16.0,
        theme::mix(p.sheet, p.raised, alpha),
    ))
}

/// One model a picker menu offers (`ModelOption`): value is "credentialId|model".
struct ModelOption {
    value: String,
    model: String,
    provider: Provider,
    label: String,
}

/// The menu's credential for a value.
fn credential_of(value: &str) -> &str {
    value.split('|').next().unwrap_or_default()
}

/// "Claude subscription", or "Claude subscription · Work" when the label differs.
fn group_title(option: &ModelOption) -> String {
    let name = provider_name(option.provider);
    if option.label.is_empty() || option.label == name {
        name.to_owned()
    } else {
        format!("{name} · {}", option.label)
    }
}

/// Short provider names for the button (`providerShort`).
fn provider_short(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription => "Claude",
        Provider::CodexSubscription => "Codex",
        Provider::AntigravitySubscription => "Antigravity",
        Provider::OpenrouterKey => "OpenRouter",
        Provider::AnthropicKey => "Anthropic API",
    }
}

/// Whose model a favorite is: the credential's label when it has its own, or the provider.
fn source_of(option: &ModelOption) -> &str {
    if option.label.is_empty() || option.label == provider_name(option.provider) {
        provider_short(option.provider)
    } else {
        &option.label
    }
}

/// The owner's favorite models, in their order.
fn favorites(s: &State) -> &[ModelEntry] {
    s.data
        .model_settings
        .as_ref()
        .and_then(|settings| settings.favorites.as_ref())
        .and_then(|favorites| favorites.as_deref())
        .unwrap_or_default()
}

/// A menu like Claude's (`ModelMenu`): names only, a check on the current one, number keys,
/// the owner's favorites first, "More models" for other providers grouped by credential, a
/// muted note at the foot.
fn model_menu(
    options: &[ModelOption],
    favorites: &[ModelEntry],
    current: &str,
    default_label: Option<String>,
    note: &str,
) -> PopupMenu {
    let head = options.iter().find(|option| option.value == current).or(options.first());
    let main_credential = head.map_or("", |option| credential_of(&option.value));
    let is_favorite =
        |option: &ModelOption| favorites.iter().any(|f| f.provider == option.provider && f.model == option.model);
    let starred: Vec<&ModelOption> = favorites
        .iter()
        .flat_map(|f| options.iter().filter(move |option| option.provider == f.provider && option.model == f.model))
        .collect();
    let (main, rest): (Vec<&ModelOption>, Vec<&ModelOption>) = options
        .iter()
        .filter(|option| !is_favorite(option))
        .partition(|option| credential_of(&option.value) == main_credential);
    let mut menu = PopupMenu::new();
    let main_title = main.first().map(|first| PopupItem::new("title", group_title(first)).enabled(false));
    if starred.is_empty()
        && !rest.is_empty()
        && let Some(title) = main_title.clone()
    {
        menu = menu.item(title);
    }
    let mut rows: Vec<(String, String)> = Vec::new();
    if let Some(label) = default_label {
        rows.push((String::new(), label));
    }
    let favorites_at = rows.len();
    rows.extend(
        starred
            .iter()
            .map(|option| (option.value.clone(), format!("{} · {}", model_name(&option.model), source_of(option)))),
    );
    let main_at = rows.len();
    rows.extend(main.iter().map(|option| (option.value.clone(), model_name(&option.model))));
    for (index, (value, title)) in rows.into_iter().enumerate() {
        if !starred.is_empty() && index == favorites_at {
            menu = menu.item(PopupItem::new("favorites", "Favorites").enabled(false));
        }
        if !starred.is_empty()
            && index == main_at
            && let Some(title) = main_title.clone()
        {
            menu = menu.item(title);
        }
        let mut item = PopupItem::new(menu_id(&value), title).checked(value == current);
        if index < 9
            && let Ok(shortcut) = (index + 1).to_string().parse::<Shortcut>()
        {
            item = item.key_equivalent(shortcut);
        }
        menu = menu.item(item);
    }
    if !rest.is_empty() {
        let mut more = PopupMenu::new();
        let mut groups: Vec<&str> = Vec::new();
        for option in &rest {
            let key = credential_of(&option.value);
            if groups.contains(&key) {
                continue;
            }
            if !groups.is_empty() {
                more = more.separator();
            }
            groups.push(key);
            more = more.item(PopupItem::new(format!("group:{key}"), group_title(option)).enabled(false));
            for member in rest.iter().filter(|member| credential_of(&member.value) == key) {
                more = more.item(
                    PopupItem::new(menu_id(&member.value), model_name(&member.model)).checked(member.value == current),
                );
            }
        }
        menu = menu.separator().submenu("More models", more);
    }
    menu.separator().item(PopupItem::new("note", note).enabled(false))
}

/// Menu ids must not be empty: the default row is "default".
fn menu_id(value: &str) -> String {
    if value.is_empty() { "default".to_owned() } else { value.to_owned() }
}

/// The picker button: the model's name, the provider's short name only when the same name is on
/// two providers, and a chevron (`.model-picker`).
fn picker_button(p: &Palette, shown: String, clash: Option<&'static str>) -> El {
    let style = sans(13.0, 17.0, 500.0);
    let mut picker = row()
        .key("model-picker")
        .h(32.0)
        .px(10.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .hover_fill(p.sunken.c())
        .child(label(shown, style, p.ink.c()));
    if let Some(short) = clash {
        picker = picker.child(label(short, style, p.ink3.c()));
    }
    picker.child(icon(&icons::CHEVRON_DOWN, 12.0, p.ink2.c()))
}

/// The provider to show beside the current option, when its name clashes.
fn clash(options: &[ModelOption], current: &str) -> Option<&'static str> {
    let option = options.iter().find(|option| option.value == current)?;
    options
        .iter()
        .any(|other| other.provider != option.provider && model_name(&other.model) == model_name(&option.model))
        .then(|| provider_short(option.provider))
}

/// The thread's options: each credential's picker models, with the thread's own model kept.
fn thread_options(s: &State) -> Vec<ModelOption> {
    let own = s.data.thread.as_ref().and_then(|thread| thread.model.clone());
    s.data
        .credentials
        .iter()
        .flat_map(|credential| {
            let mut models = picker_models(s.data.model_settings.as_ref(), credential.provider);
            if let Some(choice) = own.as_ref().filter(|choice| choice.credential_id == credential.id)
                && !models.contains(&choice.model)
            {
                models.insert(0, choice.model.clone());
            }
            models.into_iter().map(|model| ModelOption {
                value: format!("{}|{model}", credential.id),
                model,
                provider: credential.provider,
                label: credential.label.clone(),
            })
        })
        .collect()
}

/// The thread's picked value: "" for the project default.
fn thread_current(s: &State) -> String {
    s.data
        .thread
        .as_ref()
        .and_then(|thread| thread.model.as_ref())
        .map(|choice| format!("{}|{}", choice.credential_id, choice.model))
        .unwrap_or_default()
}

/// The model picker in the composer: "Opus 5.5 ⌄".
pub fn model_picker(s: &State, p: &Palette) -> El {
    let options = thread_options(s);
    let current = thread_current(s);
    let project_model = s.data.project.as_ref().and_then(|project| project.model.clone());
    let shown = match options.iter().find(|option| option.value == current) {
        Some(option) => model_name(&option.model),
        None => project_model.map_or_else(|| "Choose a model".to_owned(), |choice| model_name(&choice.model)),
    };
    let picker = picker_button(p, shown, clash(&options, &current));
    picker.on_press(pick_thread_model)
}

/// Home's `.model-picker`: the model a new chat starts on, or Connect a model.
fn home_model_picker(s: &State, p: &Palette) -> El {
    let Some((current, model, _)) = new_chat_current(s) else {
        return picker_button(p, "Connect a model".to_owned(), None)
            .on_press(|s: &mut State| navigate(s, Route::Settings));
    };
    let options = home_options(s);
    picker_button(p, model_name(&model), clash(&options, &current)).on_press(|s: &mut State, tx: &mut Tx| {
        let selected = new_chat_current(s).map(|option| option.0).unwrap_or_default();
        let note = "New chats start on this model. Change the list in Settings > Models.";
        tx.popup_menu(
            model_menu(&home_options(s), favorites(s), &selected, None, note),
            "model-picker",
            |s: &mut State, picked, _| {
                if let Some(value) = picked.filter(|value| value.contains('|')) {
                    pick_new_chat_model(s, value);
                }
            },
        );
    })
}

/// Home's options, as the menu takes them.
fn home_options(s: &State) -> Vec<ModelOption> {
    new_chat_options(s)
        .into_iter()
        .map(|(value, model, credential)| ModelOption {
            value,
            model,
            provider: credential.provider,
            label: credential.label.clone(),
        })
        .collect()
}

/// The composer's model menu: the project default, then the current provider's models.
fn pick_thread_model(s: &mut State, tx: &mut Tx) {
    let default = match s.data.project.as_ref().and_then(|project| project.model.as_ref()) {
        Some(choice) => format!("Default ({})", model_name(&choice.model)),
        None => "Default".to_owned(),
    };
    let note = "Applies to this thread. Change the list in Settings > Models.";
    let menu = model_menu(&thread_options(s), favorites(s), &thread_current(s), Some(default), note);
    tx.popup_menu(menu, "model-picker", |s: &mut State, picked, _| {
        let Some(value) = picked else { return };
        let model = match value {
            "default" => None,
            _ => match value.split_once('|') {
                Some((id, model)) => Some(ModelChoice { credential_id: id.to_owned(), model: model.to_owned() }),
                None => return,
            },
        };
        set_thread_model(s, model);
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

/// "12k", "1.2M" (`tokenCount`).
fn token_count(tokens: f64) -> String {
    if tokens >= 1_000_000.0 {
        format!("{:.1}M", tokens / 1_000_000.0)
    } else if tokens >= 1000.0 {
        format!("{}k", (tokens / 1000.0).round())
    } else {
        format!("{}", tokens.round())
    }
}

/// `.context-meter`: how full the model's context is after the last call, as a ring and a
/// share, blue from 80% (`CONTEXT_WARN`). A press puts `/compact` in the composer.
fn context_meter(s: &State, p: &Palette) -> Option<El> {
    let context = s.data.thread.as_ref()?.context.as_ref()?;
    let used = context.used_tokens.0;
    let share = context.window_tokens.filter(|w| w.0 > 0.0).map(|w| (used / w.0).min(1.0));
    let ink = if share.is_some_and(|share| share >= 0.8) { p.signal.c() } else { p.ink2.c() };
    let k = 16.0 / 20.0;
    let mut shape = Shape::new().stroke_svg(&ring(10.0, 10.0, 8.0, k), 2.4 * k, LineCap::Butt, p.track.c());
    if let Some(share) = share.filter(|share| *share > 0.0) {
        let angle = share.min(0.9999) * std::f64::consts::TAU;
        let (x, y) = (10.0 + 8.0 * angle.sin(), 10.0 - 8.0 * angle.cos());
        let large = if angle > std::f64::consts::PI { 1 } else { 0 };
        let arc =
            format!("M{} {}A{} {} 0 {large} 1 {} {}", 10.0 * k, 2.0 * k, 8.0 * k, 8.0 * k, x as f32 * k, y as f32 * k);
        shape = shape.stroke_svg(&arc, 2.4 * k, LineCap::Round, ink);
    }
    let text = match share {
        Some(share) => format!("{}%", (share * 100.0).round()),
        None => token_count(used),
    };
    Some(
        row()
            .key("context-meter")
            .h(32.0)
            .px(8.0)
            .gap(6.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .hover_fill(p.sunken.c())
            .child(canvas(shape).size(16.0, 16.0))
            .child(label(text, sans(12.5, 16.0, 500.0), ink))
            .on_press(|s: &mut State| s.draft = rune::TextEdit::new("/compact ")),
    )
}

/// `.composer-tools`: the sliders, blue when a control is narrower than the default, with
/// the permission mode beside them unless it is Auto (`Controls.ts`).
fn tools_button(s: &State, p: &Palette) -> El {
    let effective = s.data.controls.as_ref().map(resolve_controls);
    let limited = effective.as_ref().is_some_and(Effective::limited);
    let mode = effective.as_ref().map_or(PermissionMode::Auto, |e| e.mode);
    let ink = if limited { p.signal.c() } else { p.ink2.c() };
    let mut button = row()
        .h(32.0)
        .px(8.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::SLIDERS, 16.0, ink))
        .key("tools-button")
        .on_press(|s: &mut State| s.tools_open = !s.tools_open);
    let text = match mode {
        PermissionMode::Auto => None,
        PermissionMode::AcceptEdits => Some("Accept edits"),
        PermissionMode::Ask => Some("Ask"),
        PermissionMode::Plan => Some("Plan"),
    };
    if let Some(text) = text {
        button = button.child(label(text, sans(12.5, 16.0, 500.0), ink));
    }
    if let Some(effort) = effective.and_then(|e| e.effort) {
        button = button.child(label(effort_label(effort), sans(12.5, 16.0, 500.0), ink));
    }
    button
}

/// `.composer`: a raised, rounded box with the input over a row of hint, picker and send.
/// Return sends; Shift+Return starts a new line.
pub fn composer(s: &State, p: &Palette, placeholder: &str, hint: &str, input_height: f32, picker: bool) -> El {
    let input = text_input(&s.draft, sans(15.0, 22.5, 400.0))
        .key("composer")
        .label(placeholder)
        .w_full()
        .min_h(input_height)
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.draft)
        .on_submit(|s: &mut State, _| send(s));
    let note = match &s.send_error {
        Some(reason) => label(reason.as_str(), sans(12.0, 18.0, 400.0), p.danger.c()),
        None => label(hint, sans(12.0, 18.0, 400.0), p.ink3.c()),
    };
    // `.composer-attach`: opens the file dialog; files can also be dropped on the composer.
    let attach = el()
        .size(32.0, 32.0)
        .ml(-6.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::PLUS, 17.0, p.ink2.c()))
        .key("composer-attach")
        .on_press(pick_files);
    let mut controls =
        row().h(32.0).gap(6.0).items_center().child(attach).child(note.shrink().truncate()).child(el().grow(1.0));
    if picker {
        controls = controls.children(context_meter(s, p)).child(tools_button(s, p)).child(model_picker(s, p));
    } else if s.route == Route::Home {
        controls = controls.child(home_model_picker(s, p));
    }
    let ready = !s.draft.text.trim().is_empty() || !s.staged.is_empty();
    controls = controls.child(send_button(p, ready).on_press(|s: &mut State| send(s)));
    elevate(
        col()
            .pt(14.0)
            .pr(12.0)
            .pb(10.0)
            .pl(18.0)
            .gap(10.0)
            .radius(tokens::RADIUS_COMPOSER)
            .fill(p.raised.c())
            .on_drop_files(|s: &mut State, paths: &[std::path::PathBuf], _: &mut rune::Tx| stage_files(s, paths))
            .children((!s.staged.is_empty()).then(|| staged_files(s, p)))
            .child(input)
            .child(controls),
        p.composer,
    )
    .key("composer-box")
}

/// `.button`: 36px (32px small), raised with a control shadow, or ink for `.button-primary`.
pub fn button(p: &Palette, text: &str, primary: bool, height: f32) -> El {
    let base = row().h(height).px(14.0).center().radius(tokens::RADIUS_BUTTON);
    let body = if primary { base.fill(p.ink.c()) } else { elevate(base.fill(p.raised.c()), p.control) };
    body.child(label(text, sans(13.0, 16.0, 500.0), if primary { p.on_ink.c() } else { p.ink.c() }))
}

/// `.rail-progress`: a 2px track with the ink bar where the web app's paused animation leaves it.
pub fn progress(p: &Palette, width: f32) -> El {
    el().w(width)
        .h(2.0)
        .radius(999.0)
        .fill(p.line.c())
        .child(el().w(width * 0.3).h(2.0).radius(999.0).fill(p.ink.c()).absolute(width * 0.114, 0.0))
}

/// Opens `route` when the element is pressed, as a link in the web app does.
pub fn link(element: El, route: Route) -> El {
    element.on_press(move |s: &mut State| navigate(s, route.clone()))
}

/// `.page.settings-page`: the centred 824px column of a settings screen.
pub fn settings_page(children: impl IntoIterator<Item = El>) -> El {
    let page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(28.0).children(children);
    col().w_full().h_full().items_center().child(page)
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
    let mut body = col().max_w(560.0).items_end().gap(6.0);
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
                .fill(p.bubble.c())
                .child(label(text, sans(14.5, 22.475, 400.0), p.ink.c()).wrap()),
        );
    }
    row().w_full().justify_end().child(body)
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
fn staged_files(s: &State, p: &Palette) -> El {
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
