//! The Workflows tab of the project chat (`Workflows.ts`), beside the chat in place of the threads.

use super::parts::Words as _;
use rune::{El, ScrollSpec, col, el, row, text_input};

use super::parts::{button, icon, label, quiet_button, spinner};
use super::prose::prose_sized;
use crate::app::{State, ago};
use crate::beside;
use crate::generated::contract::{
    SavedWorkflow, WorkflowAgent, WorkflowAgentState, WorkflowRun, WorkflowRunState, WorkflowStart,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;
use crate::workflows;

const PAD: f32 = 20.0;
/// A row reaches this far past the text on each side (`.issues-list`).
const INSET: f32 = 10.0;

pub fn panel(s: &State, p: &Palette, width: f32) -> El {
    let now = &s.workflows;
    let open = workflows::open_run(now);
    let (runs, saved) = now.list.as_ref().map_or((&[][..], &[][..]), |list| (&list.runs[..], &list.saved[..]));
    let notice = now
        .notice
        .as_ref()
        .map(|text| label(text, sans(13.0, 19.5, 400.0), p.danger.c()).wraps().px(INSET).key("workflows-notice"));
    let runs_part = (!runs.is_empty()).then(|| {
        section(p, "Runs", runs.iter().map(|run| run_row(s, p, run, open == Some(run.id.as_str()))))
            .key("workflows-runs")
    });
    let saved_part = (!saved.is_empty()).then(|| {
        section(
            p,
            "Saved workflows",
            saved.iter().map(|flow| saved_row(s, p, flow, now.saved.as_ref() == Some(&flow.name))),
        )
        .key("workflows-saved")
    });

    col().w(width).h_full().border_sides([0.0, 0.0, 0.0, 1.0], p.line.c()).border_layout().child(
        col()
            .key("workflows-scroll")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .py(PAD)
            .px(PAD - INSET)
            .gap(22.0)
            .scroll(ScrollSpec { stick_bottom: false })
            .children(notice)
            .children(runs_part)
            .children(saved_part),
    )
}

fn section(p: &Palette, name: &str, rows: impl Iterator<Item = El>) -> El {
    let head = row().w_full().min_h(32.0).items_center().child(meta(p, name).px(INSET));
    col().w_full().gap(6.0).child(head).child(col().w_full().children(rows))
}

fn meta(p: &Palette, text: impl Into<String>) -> El {
    label(text, sans(tokens::TYPE_META, tokens::TYPE_META * 1.5, 400.0), p.ink3.c())
}

fn text(p: &Palette, words: &str) -> El {
    label(words, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink.c())
}

fn title(p: &Palette, words: &str) -> El {
    text(p, words).w_full().min_w(0.0).truncate()
}

/// A row that opens what is under it (`row`).
fn line(p: &Palette, key: String, glyph: El, name: &str, words: Vec<El>, under: Option<El>) -> (El, Option<El>) {
    let head = row()
        .key(key)
        .w_full()
        .min_h(36.0)
        .py(6.0)
        .px(INSET)
        .gap(9.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .child(el().w(15.0).center().child(glyph))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).child(title(p, name)))
        .children(words);
    (if under.is_none() { head.hover_fill(p.sunken.c()) } else { head }, under)
}

fn stack(p: &Palette, head: El, under: Option<El>) -> El {
    let out = col().w_full().radius(tokens::RADIUS_CONTROL).child(head);
    match under {
        Some(under) => out.fill(p.sunken.c()).child(under),
        None => out,
    }
}

/// A button that waits while a change runs.
fn act(s: &State, element: El, key: String, press: impl Fn(&mut State) + 'static) -> El {
    let element = element.key(key);
    if s.workflows.busy { element.opacity(0.45) } else { element.on_press(press) }
}

fn run_row(s: &State, p: &Palette, run: &WorkflowRun, open: bool) -> El {
    let glyph = match run.state {
        WorkflowRunState::Running => spinner(15.0, p, p.ink.c()),
        WorkflowRunState::Done => icon(&icons::CHECK_W2, 15.0, p.ink2.c()),
        WorkflowRunState::Failed => icon(&icons::FAILED_W2, 15.0, p.ink2.c()),
        WorkflowRunState::Stopped => icon(&icons::CLOSE_W2, 15.0, p.ink2.c()),
    };
    let words = vec![meta(p, workflows::run_words(run)), meta(p, ago(run.ended_at.unwrap_or(run.started_at).0, s.now))];
    let under = open.then(|| run_detail(s, p, run));
    let (head, under) = line(p, format!("workflow-run-{}", run.id), glyph, &run.name, words, under);
    let id = run.id.clone();
    stack(p, head.on_press(move |s: &mut State| workflows::toggle_run(s, &id)), under)
}

/// `.workflow-agent`: how an agent stands, what it was asked for and the start of its result.
fn agent_row(s: &State, p: &Palette, run: &WorkflowRun, agent: &WorkflowAgent) -> El {
    let glyph = match agent.state {
        WorkflowAgentState::Running => spinner(15.0, p, p.ink.c()),
        WorkflowAgentState::Queued => el().size(9.0, 9.0).radius(tokens::RADIUS_PILL).border(1.5, p.ink3.c()),
        WorkflowAgentState::Waiting => icon(&icons::WAITING_W2, 15.0, p.signal.c()),
        WorkflowAgentState::Done => icon(&icons::CHECK_W2, 15.0, p.ink2.c()),
        WorkflowAgentState::Failed => icon(&icons::FAILED_W2, 15.0, p.ink2.c()),
    };
    let words = match agent.state {
        _ if agent.reused => Some(meta(p, "From the run before")),
        WorkflowAgentState::Waiting => {
            Some(label("Waiting on you", sans(tokens::TYPE_META, tokens::TYPE_META * 1.5, 400.0), p.signal.c()))
        }
        WorkflowAgentState::Queued => Some(meta(p, "Not started")),
        _ => None,
    };
    let said = (!agent.text.is_empty()).then(|| meta(p, &agent.text).w_full().min_w(0.0).truncate());
    let out = row()
        .key(format!("workflow-agent-{}-{}", run.id, agent.id))
        .w_full()
        .min_h(32.0)
        .py(4.0)
        .gap(9.0)
        .items_start()
        .radius(tokens::RADIUS_CONTROL)
        .child(el().w(15.0).h(21.0).center().child(glyph))
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(1.0).child(title(p, &agent.label)).children(said))
        .children(words);
    let Some((project_id, thread_id)) = s.route.project_id().map(str::to_owned).zip(agent.thread_id.clone()) else {
        return out;
    };
    out.help("Open the chat of this agent")
        .on_press(move |s: &mut State| beside::open(s, project_id.clone(), thread_id.clone()))
}

fn run_detail(s: &State, p: &Palette, run: &WorkflowRun) -> El {
    let step = |phase: Option<&str>| {
        let agents: Vec<_> = run.agents.iter().filter(|agent| agent.phase.as_deref() == phase).collect();
        (phase.is_some() || !agents.is_empty()).then(|| {
            col()
                .w_full()
                .children(phase.map(|name| meta(p, name).py(4.0)))
                .children(agents.into_iter().map(|agent| agent_row(s, p, run, agent)))
        })
    };
    let steps = std::iter::once(None).chain(run.phases.iter().map(|name| Some(name.as_str()))).filter_map(step);
    let result = (!run.result.is_empty()).then(|| {
        if run.state == WorkflowRunState::Failed {
            label(&run.result, sans(tokens::TYPE_UI, 21.0, 400.0), p.danger.c()).wraps()
        } else {
            prose_sized(&run.result, p, tokens::TYPE_UI)
        }
    });
    let log =
        (!run.log.is_empty()).then(|| col().w_full().children(run.log.iter().map(|words| meta(p, words).wraps())));

    let works = run.state == WorkflowRunState::Running;
    let kept = run.agents.iter().any(|agent| agent.state == WorkflowAgentState::Done);
    let again = |keep| {
        let id = run.id.clone();
        move |s: &mut State| workflows::start(s, WorkflowStart::Again { run_id: id.clone(), keep })
    };
    let stop = works.then(|| {
        let id = run.id.clone();
        let look = button(p, "Stop", false, 32.0);
        act(s, look, format!("workflow-stop-{}", run.id), move |s| workflows::stop(s, id.clone()))
    });
    let go_on = (!works && run.state != WorkflowRunState::Done && kept).then(|| {
        let look =
            button(p, "Continue", true, 32.0).help("Run it again, but keep the results of the agents that are done");
        act(s, look, format!("workflow-continue-{}", run.id), again(true))
    });
    let once_more = (!works)
        .then(|| act(s, button(p, "Run again", false, 32.0), format!("workflow-again-{}", run.id), again(false)));
    let save = (!run.saved).then(|| {
        let id = run.id.clone();
        let look = quiet_button(p, "Save").help("Keep this workflow under its name, to run it again later");
        act(s, look, format!("workflow-save-{}", run.id), move |s| workflows::save(s, id.clone()))
    });

    col()
        .w_full()
        .pt(2.0)
        .px(INSET)
        .pb(12.0)
        .gap(10.0)
        .children((!run.description.is_empty()).then(|| about(p, &run.description)))
        .children(steps)
        .children(log)
        .children(result)
        .child(row().pt(4.0).gap(8.0).flex_wrap().children(stop).children(go_on).children(once_more).children(save))
}

fn about(p: &Palette, words: &str) -> El {
    label(words, sans(tokens::TYPE_UI, 21.0, 400.0), p.ink3.c()).wraps()
}

fn saved_row(s: &State, p: &Palette, flow: &SavedWorkflow, open: bool) -> El {
    let under = open.then(|| saved_detail(s, p, flow));
    let glyph = icon(&icons::NUMBER_LIST, 15.0, p.ink.c());
    let (head, under) = line(p, format!("workflow-{}", flow.name), glyph, &flow.name, Vec::new(), under);
    let name = flow.name.clone();
    stack(p, head.on_press(move |s: &mut State| workflows::toggle_saved(s, &name)), under)
}

fn saved_detail(s: &State, p: &Palette, flow: &SavedWorkflow) -> El {
    let input = text_input(&s.workflows.args, sans(tokens::TYPE_UI, 21.0, 400.0))
        .key("workflow-args")
        .label("Input of the workflow")
        .w_full()
        .min_h(36.0)
        .py(8.0)
        .px(10.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sheet.c())
        .border(1.0, p.line.c())
        .placeholder("Optional. Text, or JSON.", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.workflows.args);
    let name = flow.name.clone();
    let run = act(s, button(p, "Run", true, 32.0), format!("workflow-run-saved-{name}"), move |s| {
        let args = s.workflows.args.text.clone();
        workflows::start(s, WorkflowStart::Saved { name: name.clone(), args });
    });
    let delete = flow.file.is_none().then(|| {
        let name = flow.name.clone();
        act(s, quiet_button(p, "Delete"), format!("workflow-delete-{name}"), move |s| {
            workflows::delete(s, name.clone());
        })
    });
    col()
        .w_full()
        .pt(2.0)
        .pr(INSET)
        .pb(12.0)
        .pl(34.0)
        .gap(10.0)
        .children((!flow.description.is_empty()).then(|| about(p, &flow.description)))
        .children(flow.file.as_ref().map(|file| meta(p, file).wraps()))
        .child(col().w_full().gap(6.0).child(label("Input", sans(14.0, 21.0, 600.0), p.ink.c())).child(input))
        .child(row().pt(4.0).gap(8.0).child(run).children(delete))
}
