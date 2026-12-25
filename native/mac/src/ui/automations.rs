//! Project settings, Automations (`Automations.ts`): the list with a switch each, the runs of the
//! open one, the form, and what happened in the project lately.

use rune::{El, TextEdit, Tx, col, el, row, text_input};

use super::controls::switch;
use super::flat::{copy_row, more};
use super::general::{field_box, select_box};
use super::parts::{
    button, elevate, icon, label, link, list_box, quiet_button, setting_head, underlined, window_head, window_page,
};
use crate::app::{Route, State, ago};
use crate::automations::{self, Form, MCP_EVENT, TARGETS, describe, target_label};
use crate::cron::{self, REPEATS, Repeat};
use crate::generated::contract::{
    Automation, AutomationBy, AutomationList, AutomationRun, AutomationRunOutcome, McpEventField, McpEventFieldKind,
    Routine, Target, Trigger,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::plugins::Part;
use crate::select::Options;
use crate::theme::{mono, sans};

pub fn view(s: &State, p: &Palette, project_id: &str) -> El {
    let page = &s.automations;
    let new = (page.form.is_none() && s.data.automations.is_some())
        .then(|| button(p, "New automation", true, 36.0).key("new-automation").on_press(automations::new_form));
    let head = window_head(
        p,
        "Automations",
        "Work that agents start by themselves, at a time or when something happens in this project.",
        new,
    );
    let mut children = Vec::new();
    let Some(list) = &s.data.automations else {
        children.push(label("Could not load the automations.", sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()));
        return window_page(head, children);
    };
    if let Some(form) = &page.form {
        children.push(form_view(s, p, form, list));
    } else if let Some(notice) = &page.notice {
        children.push(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()));
    }
    if !list.automations.is_empty() {
        children.push(list_box(p, list.automations.iter().map(|item| automation_row(s, p, project_id, item, list))));
    } else if page.form.is_none() {
        children.push(
            col()
                .w_full()
                .py(48.0)
                .gap(6.0)
                .items_center()
                .child(label("No automations yet", sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()))
                .child(
                    label(
                        "Let an agent reproduce each new bug, look into errors from production, or update the \
                         dependencies every week.",
                        sans(tokens::TYPE_UI, 21.0, 400.0),
                        p.ink3.c(),
                    )
                    .wrap()
                    .max_w(520.0),
                ),
        );
    }
    if page.form.is_none() && !s.data.routines.is_empty() {
        let rows = s.data.routines.iter().map(|routine| routine_row(s, p, routine, list));
        children.push(
            col()
                .w_full()
                .gap(12.0)
                .child(setting_head(
                    p,
                    "Ready-made routines",
                    "Upkeep that fits this project's code. Nothing runs until you turn it on. What an agent changes \
                     follows this project's merge rule.",
                ))
                .child(list_box(p, rows)),
        );
    }
    children.push(log(s, p, project_id));
    window_page(head, children)
}

fn trigger_tile(p: &Palette, on: &Trigger) -> El {
    let glyph = if matches!(on, Trigger::Schedule { .. }) { &icons::CLOCK } else { &icons::BOLT };
    row().size(34.0, 34.0).center().radius(tokens::RADIUS_CONTROL).fill(p.sunken.c()).child(icon(
        glyph,
        16.0,
        p.ink2.c(),
    ))
}

/// A ready-made automation (`routineRow`).
fn routine_row(s: &State, p: &Palette, routine: &Routine, list: &AutomationList) -> El {
    let Routine { id, about, draft, needs_setup } = routine;
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let customize = |element: El| {
        let id = id.clone();
        element.on_press(move |s: &mut State| automations::customize(s, &id))
    };
    let main = button(p, if *needs_setup { "Set up" } else { "Turn on" }, false, 32.0)
        .key(format!("routine-on-{id}"))
        .label(format!("{} {}", if *needs_setup { "Set up" } else { "Turn on" }, draft.title));
    let main = if *needs_setup {
        customize(main)
    } else if s.automations.busy {
        main.opacity(0.45)
    } else {
        let id = id.clone();
        main.on_press(move |s: &mut State| automations::turn_on(s, &id))
    };
    let other = (!needs_setup).then(|| {
        customize(quiet_button(p, "Customize"))
            .key(format!("routine-customize-{id}"))
            .label(format!("Customize {}", draft.title))
    });
    row()
        .key(format!("routine-{id}"))
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(14.0)
        .items_center()
        .child(trigger_tile(p, &draft.on))
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label(&draft.title, sans(14.0, 21.0, 500.0), p.ink.c()).truncate())
                .child(label(about, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap())
                .child(label(describe(&automations::own_time(draft).on, list), small, p.ink3.c()).wrap()),
        )
        .child(row().gap(6.0).items_center().children(other).child(main))
}

/// A line that opens a thread when there is one.
fn thread_line(p: &Palette, project_id: &str, text: &str, thread_id: Option<&String>) -> El {
    let style = sans(13.0, 19.5, 400.0);
    match thread_id {
        Some(id) => {
            link(underlined(text, style, p.ink.c()), Route::Thread(project_id.to_owned(), id.clone())).self_start()
        }
        None => label(text, style, p.ink.c()).wrap(),
    }
}

/// "What happened lately": the project's events, newest first.
fn log(s: &State, p: &Palette, project_id: &str) -> El {
    let page = &s.automations;
    let head = more(p, "What happened lately", page.log_open).key("automation-log").on_press(automations::toggle_log);
    let small = sans(13.0, 19.5, 400.0);
    let mut out = col().w_full().gap(8.0).child(head);
    if !page.log_open {
        return out;
    }
    match page.events.as_deref() {
        None => out = out.child(label("Loading", small, p.ink3.c())),
        Some([]) => out = out.child(label("Nothing yet.", small, p.ink3.c())),
        Some(events) => {
            for event in events.iter().take(50) {
                out = out.child(
                    row()
                        .w_full()
                        .gap(12.0)
                        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(thread_line(
                            p,
                            project_id,
                            &event.title,
                            event.thread_id.as_ref(),
                        )))
                        .child(label(format!("{} ago", ago(event.at.0, s.now)), small, p.ink3.c())),
                );
            }
        }
    }
    out
}

/// The form's text fields, each reached through the open form.
fn form_field(pick: fn(&mut Form) -> &mut TextEdit) -> impl Fn(&mut State) -> &mut TextEdit {
    move |s: &mut State| match s.automations.form.as_mut() {
        Some(form) => pick(form),
        None => &mut s.host_draft,
    }
}

/// `.field`: a title over its control, and an optional hint.
fn field(p: &Palette, title: &str, control: El, hint: Option<&str>) -> El {
    let mut out =
        col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(6.0).child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()));
    out = out.child(control);
    if let Some(hint) = hint {
        out = out.child(label(hint, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap());
    }
    out
}

fn input(
    p: &Palette,
    edit: &TextEdit,
    key: impl Into<String>,
    placeholder: &str,
    code: bool,
    height: f32,
    on_edit: impl Fn(&mut State) -> &mut TextEdit + 'static,
) -> El {
    let style = if code { mono(14.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    let boxed = field_box(p, height);
    let boxed = if height > 40.0 { boxed } else { boxed.items_center() };
    boxed.child(
        text_input(edit, style)
            .key(key.into())
            .label(placeholder)
            .placeholder(placeholder, p.ink3.c())
            .color(p.ink.c())
            .on_edit(on_edit)
            .grow(1.0),
    )
}

/// What to type in the filter of a fact.
fn hint_of(fact: &str) -> &'static str {
    match fact {
        "title" => "Any, or *crash*",
        "branch" => "Any, or main",
        "repository" => "Any, or owner/name",
        "outcome" => "Any, or failed",
        "trigger" => "Any, or merge",
        "from" => "Any, or team or outside",
        "reviewer" => "Any, or Security",
        "source" => "Any, or sentry",
        "reason" => "Any, or *limit*",
        _ => "Any, or a text",
    }
}

/// Two fields on a line; a single one keeps its half.
fn pair(left: El, right: Option<El>) -> El {
    row().w_full().gap(16.0).child(left).child(right.unwrap_or_else(|| el().grow(1.0).flex_basis(0.0)))
}

fn schedule_fields(p: &Palette, form: &Form) -> [El; 2] {
    let repeat_title = REPEATS.iter().find(|(r, ..)| *r == form.repeat).map_or("", |(_, _, title)| title);
    let repeat = select_box(p, repeat_title).key("automation-repeat").on_press(pick_repeat);
    let time = input(p, &form.time, "automation-time", "09:00", false, 38.0, form_field(|f| &mut f.time));
    let when = match form.repeat {
        Repeat::Custom => field(
            p,
            "Cron",
            input(p, &form.custom, "automation-cron", "0 9 * * 1-5", true, 38.0, form_field(|f| &mut f.custom)),
            Some("Minute, hour, day, month, weekday."),
        ),
        Repeat::Hourly => field(p, "Minute past the hour", time, None),
        _ => field(p, "Time", time.child(icon(&icons::CLOCK, 14.0, p.ink.c())), None),
    };
    let zone = field(
        p,
        "Time zone",
        input(p, &form.time_zone, "automation-zone", "Europe/London", true, 38.0, form_field(|f| &mut f.time_zone)),
        None,
    );
    let second = if form.repeat == Repeat::Weekly {
        let day = select_box(p, cron::weekday_name(form.weekday)).key("automation-day").on_press(pick_weekday);
        pair(field(p, "Day", day, None), Some(zone))
    } else {
        pair(zone, None)
    };
    [pair(field(p, "Repeat", repeat, None), Some(when)), second]
}

/// The text of one fact's filter, reached through the open form.
fn filter_edit(name: String) -> impl Fn(&mut State) -> &mut TextEdit {
    move |s: &mut State| {
        let filters = s.automations.form.as_mut().map(|form| &mut form.filters);
        match filters.and_then(|filters| filters.iter_mut().find(|(fact, _)| *fact == name)) {
            Some((_, like)) => like,
            None => &mut s.host_draft,
        }
    }
}

fn filter_field(p: &Palette, fact: &str, edit: &TextEdit) -> El {
    let key = format!("automation-filter-{fact}");
    let text = input(p, edit, key, hint_of(fact), false, 38.0, filter_edit(fact.to_owned()));
    field(p, &format!("Only when {fact} is"), text, None)
}

/// The text of one argument of a server's event, reached through the open form.
fn argument_edit(name: String) -> impl Fn(&mut State) -> &mut TextEdit {
    move |s: &mut State| {
        let args = s.automations.form.as_mut().map(|form| &mut form.source.args);
        match args.and_then(|args| args.iter_mut().find(|(field, _)| field.name == name)) {
            Some((_, text)) => text,
            None => &mut s.host_draft,
        }
    }
}

/// What the choice of no value is called.
fn no_option(required: bool) -> &'static str {
    if required { "Choose" } else { "Any" }
}

fn argument_field(p: &Palette, item: &McpEventField, edit: &TextEdit) -> El {
    let McpEventField { name, kind, about, required, options } = item;
    let key = format!("automation-argument-{name}");
    let control = if options.is_empty() {
        let is_json = *kind == McpEventFieldKind::Json;
        let hint = if is_json { "JSON" } else { "" };
        input(p, edit, key, hint, is_json, 38.0, argument_edit(name.clone()))
    } else {
        let shown = if edit.text.is_empty() { no_option(*required) } else { &edit.text };
        let (name, anchor) = (name.clone(), key.clone());
        select_box(p, shown).key(key).on_press(move |s: &mut State, tx: &mut Tx| pick_argument(s, tx, &name, &anchor))
    };
    let title = if *required { name.clone() } else { format!("{name} (optional)") };
    field(p, &title, control, Some(about.as_str()).filter(|about| !about.is_empty()))
}

fn pick_argument(s: &mut State, tx: &mut Tx, name: &str, anchor: &str) {
    let Some(form) = &s.automations.form else { return };
    let Some((item, edit)) = form.source.args.iter().find(|(field, _)| field.name == name) else { return };
    let options = item.options.iter().map(|option| (option.as_str(), option.as_str()));
    let menu = Options::new(std::iter::once(("", no_option(item.required))).chain(options), edit.text.clone());
    let name = name.to_owned();
    crate::select::open(s, tx, anchor, menu, move |s: &mut State, picked| {
        *argument_edit(name)(s) = TextEdit::new(picked);
    });
}

/// Which event of which connected server, and what the event takes (`serverFields`).
fn server_fields(s: &State, p: &Palette, form: &Form, list: &AutomationList) -> Vec<El> {
    let hint = sans(13.0, 19.5, 400.0);
    if list.servers.as_ref().is_none_or(Vec::is_empty) {
        let connect = link(underlined("Connect one", hint, p.ink.c()), Route::Plugins(None, Part::Connections))
            .key("connect-one");
        let none = label("This project uses no connected MCP server.", hint, p.ink3.c());
        return vec![row().w_full().gap(4.0).child(none).child(connect)];
    }
    let source = &form.source;
    let types = automations::server_events(s);
    let chosen = types.and_then(|types| types.as_ref().ok()?.iter().find(|kind| kind.name == source.event));
    let note = match types {
        _ if source.connection_id.is_empty() => None,
        None => Some("Reading the events of this server."),
        Some(Err(reason)) => Some(reason.as_str()),
        Some(Ok(types)) if types.is_empty() => Some("This server reports no events that Farstep can listen to."),
        Some(Ok(_)) => chosen.map(|kind| kind.description.as_str()).filter(|about| !about.is_empty()),
    };
    let event = chosen.and_then(|kind| kind.title.as_deref()).unwrap_or(&source.event);
    let named = |text: &str| if text.is_empty() { "Choose".to_owned() } else { text.to_owned() };
    let server = select_box(p, &named(&source.server)).key("automation-server").on_press(pick_server);
    let event = select_box(p, &named(event)).key("automation-server-event");
    let event = if types.is_some_and(|types| types.as_ref().is_ok_and(|types| !types.is_empty())) {
        event.on_press(pick_server_event)
    } else {
        event.opacity(0.45)
    };
    let mut out = vec![pair(field(p, "Server", server, None), Some(field(p, "Event", event, note)))];
    for args in source.args.chunks(2) {
        let mut fields = args.iter().map(|(item, edit)| argument_field(p, item, edit));
        if let Some(left) = fields.next() {
            out.push(pair(left, fields.next()));
        }
    }
    out
}

fn pick_server(s: &mut State, tx: &mut Tx) {
    let (Some(form), Some(list)) = (&s.automations.form, &s.data.automations) else { return };
    let servers = list.servers.iter().flatten().map(|item| (item.connection_id.as_str(), item.name.as_str()));
    let menu = Options::new(servers, form.source.connection_id.clone());
    crate::select::open(s, tx, "automation-server", menu, automations::pick_server);
}

fn pick_server_event(s: &mut State, tx: &mut Tx) {
    let Some(Ok(types)) = automations::server_events(s) else { return };
    let events = types.iter().map(|kind| (kind.name.as_str(), kind.title.as_deref().unwrap_or(&kind.name)));
    let selected = s.automations.form.as_ref().map(|form| form.source.event.clone()).unwrap_or_default();
    let menu = Options::new(events, selected);
    crate::select::open(s, tx, "automation-server-event", menu, automations::pick_server_event);
}

/// Where services send errors from production.
fn error_address(s: &State, p: &Palette) -> El {
    let about = "Let your error tracker, your alerts or your app send errors to this address, as a POST with JSON or \
                 text. The address is a secret.";
    let body = match &s.automations.address {
        None => row().child(
            button(p, "Show the address", false, 36.0)
                .key("automation-address")
                .on_press(|s: &mut State| automations::ask_address(s, false)),
        ),
        Some(url) => row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(copy_row(s, p, "error-address", url)))
            .child(quiet_button(p, "Make a new one").on_press(|s: &mut State| automations::ask_address(s, true))),
    };
    col()
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .child(label(about, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap())
        .child(body)
}

fn form_view(s: &State, p: &Palette, form: &Form, list: &AutomationList) -> El {
    let hint = sans(13.0, 19.5, 400.0);
    let problem = form.problem(s.now);
    let mut out =
        elevate(col().w_full().py(18.0).px(20.0).gap(14.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group);
    let title =
        input(p, &form.title, "automation-title", "Reproduce new bugs", false, 38.0, form_field(|f| &mut f.title));
    let starts = match &form.event {
        None => SCHEDULE_TITLE,
        Some(event) => list.events.iter().find(|kind| kind.name == *event).map_or(event.as_str(), |kind| &kind.label),
    };
    let starts = select_box(p, starts).key("automation-starts").on_press(pick_start);
    out = out.child(field(p, "Title", title, None)).child(field(p, "Starts when", starts, None));
    if form.event.is_none() {
        out = out.children(schedule_fields(p, form));
    }
    if form.event.as_deref() == Some(MCP_EVENT) {
        out = out.children(server_fields(s, p, form, list));
    }
    for facts in form.filters.chunks(2) {
        let mut fields = facts.iter().map(|(fact, edit)| filter_field(p, fact, edit));
        if let Some(left) = fields.next() {
            out = out.child(pair(left, fields.next()));
        }
    }
    if form.filters.iter().any(|(fact, _)| fact == "from") {
        let about = "Work from people outside the repository's team starts nothing, unless you fill in from.";
        out = out.child(label(about, hint, p.ink3.c()).wrap());
    }
    if form.event.as_deref() == Some("production.error") {
        out = out.child(error_address(s, p));
    }
    let prompt = input(
        p,
        &form.prompt,
        "automation-prompt",
        "What the agent should do each time",
        false,
        103.0,
        form_field(|f| &mut f.prompt),
    );
    let then = select_box(p, target_label(form.target)).key("automation-target").on_press(pick_target);
    let limit = form.event.is_some().then(|| {
        let runs = input(p, &form.max_per_day, "automation-max", "20", false, 38.0, form_field(|f| &mut f.max_per_day));
        field(p, "Runs in 24 hours, at most", runs, None)
    });
    out = out
        .child(field(p, "Prompt", prompt, form.event.as_ref().map(|_| "The agent also gets the details of the event.")))
        .child(pair(field(p, "Then", then, None), limit));
    if let Some(problem) = &problem {
        out = out.child(label(problem, hint, p.danger.c()).wrap());
    } else if form.event.is_none() {
        let runs: Vec<String> =
            cron::next_runs(&form.cron(), form.time_zone.text.trim(), s.now, 3).iter().map(cron::when).collect();
        out = out.child(label(format!("Next runs: {}", runs.join(" · ")), hint, p.ink2.c()).wrap());
    }
    let mut buttons = row().w_full().justify_end().items_center().gap(8.0).pt(4.0);
    if let Some(notice) = &s.automations.notice {
        buttons = buttons.child(label(notice, hint, p.danger.c()).grow(1.0));
    }
    let submit = button(p, if form.id.is_none() { "Create automation" } else { "Save automation" }, true, 36.0)
        .key("automation-save");
    let ready = problem.is_none() && !s.automations.busy;
    out.child(buttons.child(quiet_button(p, "Cancel").on_press(automations::close_form)).child(if ready {
        submit.on_press(automations::save)
    } else {
        submit.opacity(0.45)
    }))
}

/// The choice of "Starts when" that is not an event.
const SCHEDULE: &str = "schedule";
const SCHEDULE_TITLE: &str = "It is time (a schedule)";

fn pick_start(s: &mut State, tx: &mut Tx) {
    let (Some(form), Some(list)) = (&s.automations.form, &s.data.automations) else { return };
    let events = list.events.iter().map(|kind| (kind.name.as_str(), kind.label.as_str()));
    let menu = Options::new(
        std::iter::once((SCHEDULE, SCHEDULE_TITLE)).chain(events),
        form.event.as_deref().unwrap_or(SCHEDULE),
    );
    crate::select::open(s, tx, "automation-starts", menu, |s: &mut State, picked| {
        let (Some(form), Some(list)) = (s.automations.form.as_mut(), &s.data.automations) else { return };
        let event = Some(picked).filter(|id| *id != SCHEDULE);
        if event != form.event.as_deref() {
            form.start_on(event, list);
        }
    });
}

fn pick_target(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.automations.form else { return };
    let selected = TARGETS.iter().find(|(target, ..)| *target == form.target).map_or("thread", |(_, id, _)| id);
    let offered = TARGETS.iter().filter(|(target, ..)| *target != Target::Same || form.has_thread());
    let menu = Options::new(offered.map(|(_, id, title)| (*id, *title)), selected);
    crate::select::open(s, tx, "automation-target", menu, |s: &mut State, picked| {
        let Some(form) = s.automations.form.as_mut() else { return };
        if let Some((target, ..)) = TARGETS.iter().find(|(_, id, _)| *id == picked) {
            form.target = *target;
        }
    });
}

fn pick_repeat(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.automations.form else { return };
    let selected = REPEATS.iter().find(|(r, ..)| *r == form.repeat).map_or("weekdays", |(_, id, _)| id);
    let menu = Options::new(REPEATS.iter().map(|(_, id, title)| (*id, *title)), selected);
    crate::select::open(s, tx, "automation-repeat", menu, |s: &mut State, picked| {
        let Some(form) = s.automations.form.as_mut() else { return };
        let Some((repeat, ..)) = REPEATS.iter().find(|(_, id, _)| *id == picked) else { return };
        if *repeat == Repeat::Custom {
            form.custom = TextEdit::new(form.cron());
        }
        form.repeat = *repeat;
    });
}

fn pick_weekday(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.automations.form else { return };
    let ids: Vec<(String, &str)> = (0..7).map(|i| (i.to_string(), cron::weekday_name(i))).collect();
    let menu = Options::new(ids, form.weekday.to_string());
    crate::select::open(s, tx, "automation-day", menu, |s: &mut State, picked| {
        if let (Some(id), Some(form)) = (picked.parse::<u32>().ok(), s.automations.form.as_mut()) {
            form.weekday = id;
        }
    });
}

fn run_line(s: &State, p: &Palette, project_id: &str, run: &AutomationRun) -> El {
    let style = sans(13.0, 19.5, 400.0);
    let (word, ink) = match run.outcome {
        AutomationRunOutcome::Started => ("Started", p.ink3.c()),
        AutomationRunOutcome::Skipped => ("Skipped", p.ink3.c()),
        AutomationRunOutcome::Failed => ("Failed", p.danger.c()),
    };
    let cause = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(thread_line(p, project_id, &run.cause, run.thread_id.as_ref()))
        .children(
            run.reason.as_ref().map(|reason| label(reason, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap()),
        );
    row().w_full().gap(12.0).child(label(word, style, ink).w(58.0)).child(cause).child(label(
        format!("{} ago", ago(run.at.0, s.now)),
        style,
        p.ink3.c(),
    ))
}

/// The prompt, the last runs and the buttons of the open automation.
fn details(s: &State, p: &Palette, project_id: &str, item: &Automation) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let runs = s.automations.runs.as_deref();
    let title = match runs {
        None => "Loading runs".to_owned(),
        Some([]) => "It has not run yet.".to_owned(),
        Some([_]) => "Last run".to_owned(),
        Some(runs) => format!("Last {} runs", runs.len()),
    };
    let by = match item.by {
        AutomationBy::Person => None,
        AutomationBy::Agent => Some("Made by an agent".to_owned()),
        AutomationBy::Farstep => Some("Comes with Farstep".to_owned()),
    };
    let limit =
        matches!(item.on, Trigger::Event { .. }).then(|| format!("At most {} runs in 24 hours", item.max_per_day.0));
    let about = by.into_iter().chain(limit).collect::<Vec<_>>().join(" · ");
    let (run, edit, delete) = (item.id.clone(), item.id.clone(), item.id.clone());
    let buttons = row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(
            button(p, "Run now", false, 32.0)
                .key("automation-run")
                .on_press(move |s: &mut State| automations::run(s, run.clone())),
        )
        .child(
            quiet_button(p, "Edit").key("automation-edit").on_press(move |s: &mut State| automations::edit(s, &edit)),
        )
        .child(
            quiet_button(p, "Delete")
                .key("automation-delete")
                .on_press(move |s: &mut State| automations::delete(s, delete.clone())),
        )
        .child(label(about, small, p.ink3.c()));
    col()
        .w_full()
        .pl(64.0)
        .pr(16.0)
        .pb(16.0)
        .gap(12.0)
        .child(label(&item.prompt, sans(13.0, 19.5, 400.0), p.ink2.c()).wrap())
        .child(label(title, small, p.ink3.c()))
        .children(runs.unwrap_or_default().iter().map(|run| run_line(s, p, project_id, run)))
        .child(buttons)
}

fn automation_row(s: &State, p: &Palette, project_id: &str, item: &Automation, list: &AutomationList) -> El {
    let small = sans(tokens::TYPE_META, 18.75, 400.0);
    let last = match (&item.last_run_at, &item.last_error) {
        (None, _) => "Not run yet".to_owned(),
        (Some(at), None) => format!("Last run {} ago", ago(at.0, s.now)),
        (Some(at), Some(_)) => format!("Last run failed {} ago", ago(at.0, s.now)),
    };
    let last_ink = if item.last_error.is_some() { p.danger.c() } else { p.ink3.c() };
    let title_ink = if item.enabled { p.ink.c() } else { p.ink3.c() };
    let name = col()
        .grow(1.5)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label(&item.title, sans(14.0, 21.0, 500.0), title_ink).truncate())
        .child(label(format!("{} · {}", describe(&item.on, list), target_label(item.target)), small, p.ink3.c()).wrap())
        .children(item.problem.as_ref().map(|problem| label(problem, small, p.danger.c()).wrap()));
    let status = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(120.0)
        .children(
            automations::next(item, s.now).map(|next| label(next, sans(13.0, 19.5, 400.0), p.ink2.c()).truncate()),
        )
        .child(label(last, small, last_ink).truncate());
    let (open, id, enabled) = (item.id.clone(), item.id.clone(), item.enabled);
    let head = row()
        .w_full()
        .pr(16.0)
        .gap(14.0)
        .items_center()
        .child(
            row()
                .key(format!("automation-{}", item.id))
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .py(14.0)
                .pl(16.0)
                .gap(14.0)
                .items_center()
                .child(trigger_tile(p, &item.on))
                .child(name)
                .child(status)
                .on_press(move |s: &mut State| automations::toggle(s, open.clone())),
        )
        .child(
            switch(p, enabled)
                .key(format!("automation-switch-{}", item.id))
                .on_press(move |s: &mut State| automations::switch(s, id.clone(), !enabled)),
        );
    let shown = s.automations.shown.as_ref() == Some(&item.id);
    col().w_full().child(head).children(shown.then(|| details(s, p, project_id, item)))
}
