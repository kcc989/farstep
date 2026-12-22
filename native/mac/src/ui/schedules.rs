//! Settings, Project, Scheduled tasks (`Schedules.ts`): prompts that start a thread on a
//! schedule, with Run now, Pause or Resume, and Delete.

use rune::{El, PopupMenu, Tx, col, el, row, text_input};

use super::general::{field_box, select_box};
use super::parts::{button, elevate, icon, label, list_box, quiet_button, window_head, window_page};
use crate::app::{State, TaskForm, ago, run_then_reload, save_task};
use crate::cron::{self, REPEATS, Repeat};
use crate::generated::contract::{
    DeleteScheduledTask, DeleteScheduledTaskPayload, PauseScheduledTask, PauseScheduledTaskPayload, RunScheduledTask,
    ScheduledTask,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

pub fn view(s: &State, p: &Palette, project_id: &str) -> El {
    let new_task = s.task_form.is_none().then(|| {
        button(p, "New task", true, 36.0).key("new-task").on_press(|s: &mut State| s.task_form = Some(TaskForm::new()))
    });
    let head =
        window_head(p, "Scheduled tasks", "Prompts that start a thread in this project on a schedule.", new_task);
    let mut children = vec![head];
    if let Some(form) = &s.task_form {
        children.push(task_form(p, form, s.now));
    }
    if s.data.schedules.is_empty() {
        if s.task_form.is_none() {
            children.push(
                col()
                    .w_full()
                    .py(48.0)
                    .gap(6.0)
                    .items_center()
                    .child(label("No scheduled tasks yet", sans(15.0, 22.5, 600.0), p.ink.c()))
                    .child(
                        label(
                            "Run a prompt every morning, every weekday or once a week, such as a dependency update \
                             or an issue triage.",
                            sans(13.5, 20.25, 400.0),
                            p.ink3.c(),
                        )
                        .wrap()
                        .max_w(520.0),
                    ),
            );
        }
    } else {
        children.push(list_box(p, s.data.schedules.iter().map(|task| task_row(p, project_id, task, s.now))));
    }
    window_page(children)
}

/// The form's text fields, each reached through the open form.
fn form_field(pick: fn(&mut TaskForm) -> &mut rune::TextEdit) -> impl Fn(&mut State) -> &mut rune::TextEdit {
    move |s: &mut State| match s.task_form.as_mut() {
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
        out = out.child(label(hint, sans(12.5, 18.75, 400.0), p.ink3.c()).wrap());
    }
    out
}

fn input(
    p: &Palette,
    edit: &rune::TextEdit,
    key: &'static str,
    placeholder: &'static str,
    code: bool,
    height: f32,
    on_edit: impl Fn(&mut State) -> &mut rune::TextEdit + 'static,
) -> El {
    let style = if code { mono(14.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    let boxed = field_box(p, height);
    let boxed = if height > 40.0 { boxed } else { boxed.items_center() };
    boxed.child(
        text_input(edit, style)
            .key(key)
            .label(placeholder)
            .placeholder(placeholder, p.ink3.c())
            .color(p.ink.c())
            .on_edit(on_edit)
            .grow(1.0),
    )
}

fn task_form(p: &Palette, form: &TaskForm, now: f64) -> El {
    let cron_text = form.cron();
    let zone = form.time_zone.text.trim();
    let problem = cron::problem(&cron_text, zone, now);
    let preview = match &problem {
        Some(problem) => label(problem, sans(13.0, 19.5, 400.0), p.danger.c()),
        None => {
            let runs: Vec<String> = cron::next_runs(&cron_text, zone, now, 3).iter().map(cron::when).collect();
            label(format!("Next runs: {}", runs.join(" · ")), sans(13.0, 19.5, 400.0), p.ink2.c())
        }
    }
    .wrap();
    let repeat_title = REPEATS.iter().find(|(r, ..)| *r == form.repeat).map_or("", |(_, _, title)| title);
    let repeat = select_box(p, repeat_title).key("task-repeat").on_press(pick_repeat);
    let when = match form.repeat {
        Repeat::Custom => field(
            p,
            "Cron",
            input(p, &form.custom, "task-cron", "0 9 * * 1-5", true, 38.0, form_field(|f| &mut f.custom)),
            Some("Minute, hour, day, month, weekday."),
        ),
        Repeat::Hourly => field(
            p,
            "Minute past the hour",
            input(p, &form.time, "task-time", "09:00", false, 38.0, form_field(|f| &mut f.time)),
            None,
        ),
        _ => field(
            p,
            "Time",
            input(p, &form.time, "task-time", "09:00", false, 38.0, form_field(|f| &mut f.time)).child(icon(
                &icons::CLOCK,
                14.0,
                p.ink.c(),
            )),
            None,
        ),
    };
    let mut zone_pair = row().w_full().gap(16.0);
    if form.repeat == Repeat::Weekly {
        zone_pair = zone_pair.child(field(
            p,
            "Day",
            select_box(p, cron::weekday_name(form.weekday)).key("task-day").on_press(pick_weekday),
            None,
        ));
    }
    zone_pair = zone_pair.child(field(
        p,
        "Time zone",
        input(p, &form.time_zone, "task-zone", "Europe/London", true, 38.0, form_field(|f| &mut f.time_zone)),
        None,
    ));
    if form.repeat != Repeat::Weekly {
        zone_pair = zone_pair.child(el().grow(1.0).flex_basis(0.0));
    }
    let mut buttons = row().w_full().justify_end().items_center().gap(8.0).pt(4.0);
    if let Some(notice) = &form.notice {
        buttons = buttons.child(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()).grow(1.0));
    }
    let submit = button(p, if form.id.is_none() { "Create task" } else { "Save task" }, true, 36.0).key("task-save");
    buttons = buttons
        .child(quiet_button(p, "Cancel").on_press(|s: &mut State| s.task_form = None))
        .child(if problem.is_none() { submit.on_press(save_task) } else { submit });
    elevate(col().w_full().py(18.0).px(20.0).gap(14.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .child(field(
            p,
            "Title",
            input(p, &form.title, "task-title", "Triage new issues", false, 38.0, form_field(|f| &mut f.title)),
            None,
        ))
        .child(field(
            p,
            "Prompt",
            input(
                p,
                &form.prompt,
                "task-prompt",
                "What the thread should do on each run",
                false,
                103.0,
                form_field(|f| &mut f.prompt),
            ),
            Some("Each run starts a new thread in this project with this prompt."),
        ))
        .child(row().w_full().gap(16.0).child(field(p, "Repeat", repeat, None)).child(when))
        .child(zone_pair)
        .child(preview)
        .child(buttons)
}

fn pick_repeat(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.task_form else { return };
    let selected = REPEATS.iter().find(|(r, ..)| *r == form.repeat).map_or("weekdays", |(_, id, _)| id);
    let menu = PopupMenu::picker(REPEATS.iter().map(|(_, id, title)| (*id, *title)), selected);
    tx.popup_menu(menu, "task-repeat", |s: &mut State, picked, _| {
        let (Some(id), Some(form)) = (picked, s.task_form.as_mut()) else { return };
        let Some((repeat, ..)) = REPEATS.iter().find(|(_, rid, _)| *rid == id) else { return };
        if *repeat == Repeat::Custom {
            form.custom = rune::TextEdit::new(form.cron());
        }
        form.repeat = *repeat;
    });
}

fn pick_weekday(s: &mut State, tx: &mut Tx) {
    let Some(form) = &s.task_form else { return };
    let ids: Vec<(String, &str)> = (0..7).map(|i| (i.to_string(), cron::weekday_name(i))).collect();
    let menu = PopupMenu::picker(ids, &form.weekday.to_string());
    tx.popup_menu(menu, "task-day", |s: &mut State, picked, _| {
        if let (Some(id), Some(form)) = (picked.and_then(|id| id.parse::<u32>().ok()), s.task_form.as_mut()) {
            form.weekday = id;
        }
    });
}

fn task_row(p: &Palette, project_id: &str, task: &ScheduledTask, now: f64) -> El {
    let small = sans(12.0, 18.0, 400.0);
    let last = match (&task.last_run_at, &task.last_error) {
        (None, _) => "Not run yet".to_owned(),
        (Some(at), None) => format!("Last run {} ago", ago(at.0, now)),
        (Some(at), Some(_)) => format!("Last run failed {} ago", ago(at.0, now)),
    };
    let next = if task.paused {
        "Paused".to_owned()
    } else {
        cron::next_run(&task.cron, &task.time_zone, now)
            .map(|at| cron::when(&at))
            .unwrap_or_else(|| "No next run".into())
    };
    let title_ink = if task.paused { p.ink3.c() } else { p.ink.c() };
    let status_ink = if task.paused { p.ink3.c() } else { p.ink2.c() };
    let last_ink = if task.last_error.is_some() { p.danger.c() } else { p.ink3.c() };

    let key =
        |project_id: &str| DeleteScheduledTaskPayload { project_id: project_id.to_owned(), task_id: task.id.clone() };
    let (run, delete) = (key(project_id), key(project_id));
    let task_id = task.id.clone();
    let edit = move |s: &mut State| {
        s.task_form = s.data.schedules.iter().find(|item| item.id == task_id).map(TaskForm::of);
    };
    let pause =
        PauseScheduledTaskPayload { project_id: project_id.to_owned(), task_id: task.id.clone(), paused: !task.paused };
    let actions = row()
        .gap(8.0)
        .items_center()
        .child(button(p, "Run now", false, 36.0).on_press(move |s: &mut State| {
            let run = run.clone();
            run_then_reload(s, move |client| client.call::<RunScheduledTask>(&run).is_ok());
        }))
        .child(button(p, if task.paused { "Resume" } else { "Pause" }, false, 36.0).on_press(move |s: &mut State| {
            let pause = pause.clone();
            run_then_reload(s, move |client| client.call::<PauseScheduledTask>(&pause).is_ok());
        }))
        .child(quiet_button(p, "Edit").on_press(edit))
        .child(quiet_button(p, "Delete").on_press(move |s: &mut State| {
            let delete = delete.clone();
            run_then_reload(s, move |client| client.call::<DeleteScheduledTask>(&delete).is_ok());
        }));

    row()
        .key(task.id.clone())
        .w_full()
        .py(14.0)
        .px(16.0)
        .gap(14.0)
        .items_center()
        .child(row().size(34.0, 34.0).center().radius(tokens::RADIUS_CONTROL).fill(p.sunken.c()).child(icon(
            &icons::CLOCK,
            16.0,
            p.ink2.c(),
        )))
        .child(
            col()
                .grow(1.2)
                .flex_basis(0.0)
                .min_w(0.0)
                .child(label(&task.title, sans(14.0, 21.0, 500.0), title_ink).truncate())
                .child(
                    label(
                        format!("{} · {}", cron::describe(&task.cron), task.time_zone.replace('_', " ")),
                        small,
                        p.ink3.c(),
                    )
                    .truncate(),
                ),
        )
        .child(
            col()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(150.0)
                .child(label(next, sans(13.0, 19.5, 400.0), status_ink).truncate())
                .child(label(last, small, last_ink).truncate()),
        )
        .child(actions)
}
