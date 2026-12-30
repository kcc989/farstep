//! The parts at the foot of Project settings, General, for what a person said in the chat that
//! still holds (`InForce.ts`). There is nothing to set: each part shows only while it differs from
//! a new project, with one button to end it.

use super::parts::Words as _;
use rune::{El, col, row};

use super::controls::{control_facts, switch};
use super::flat;
use super::merging::waits_while;
use super::parts::{button, label};
use crate::app::State;
use crate::generated::contract::{Automation, AutomationList, ReviewAgent};
use crate::generated::tokens::Palette;
use crate::in_force;
use crate::theme::sans;

/// A part: its name, and a line for each thing that holds.
fn part(p: &Palette, title: &str, lines: impl IntoIterator<Item = El>) -> El {
    col().w_full().gap(12.0).child(label(title, sans(14.0, 21.0, 600.0), p.ink.c())).children(lines)
}

/// What holds, and the way to end it. The part's title stands for a thing with no name.
fn line(p: &Palette, name: Option<&str>, text: String, side: impl IntoIterator<Item = El>) -> El {
    let words = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .children(name.map(|name| label(name, sans(14.0, 21.0, 500.0), p.ink.c()).wraps()))
        .child(flat::note(p, text));
    row().w_full().gap(16.0).items_center().child(words).children(side)
}

fn reviewer_text(agent: &ReviewAgent) -> String {
    let what = if agent.paths.is_empty() {
        "Reviews every change.".to_owned()
    } else {
        format!("Reviews changes in {}.", agent.paths.join(", "))
    };
    match (&agent.file, agent.enabled, &agent.problem) {
        (None, true, _) => what,
        (None, false, _) => "Off. No agent tries out your changes.".to_owned(),
        (Some(file), false, _) => format!("Off. From {file}."),
        (Some(file), true, None) => format!("{what} From {file}."),
        (Some(file), true, Some(problem)) => {
            format!("{file} cannot be used, so changes wait for you. {problem}")
        }
    }
}

fn reviewer(s: &State, p: &Palette, agent: &ReviewAgent) -> El {
    let text = reviewer_text(agent);
    let act = if agent.enabled { "Turn off" } else { "Turn on" };
    let flipped = agent.clone();
    let turn = waits_while(s.in_force.busy, button(p, act, false, 36.0))
        .key(format!("reviewer-{}", agent.id))
        .label(format!("{act} {}", agent.name))
        .on_press(move |s: &mut State| in_force::flip_reviewer(s, &flipped));
    line(p, Some(&agent.name), text, [turn])
}

fn automation(s: &State, p: &Palette, item: &Automation, list: &AutomationList) -> El {
    let (id, on) = (item.id.clone(), item.enabled);
    let address = in_force::address_of(item).map(|address| {
        let copied = s.copied_id() == Some(address.key());
        button(p, if copied { "Copied" } else { "Copy the address" }, false, 36.0)
            .key(address.key())
            .label(address.about())
            .on_press(move |s: &mut State| in_force::copy_address(s, address))
    });
    let turn = waits_while(s.in_force.busy, switch(p, on))
        .key(format!("automation-{id}"))
        .label(item.title.clone())
        .on_press(move |s: &mut State| in_force::switch_automation(s, id.clone(), !on));
    line(p, Some(&item.title), in_force::automation_text(item, list, s.now), address.into_iter().chain([turn]))
}

fn deploys(s: &State, p: &Palette) -> El {
    let account = s.data.cloudflare.as_ref().and_then(|status| status.as_ref().ok()?.account.as_ref());
    let place = match account {
        Some(account) => format!(" in the Cloudflare account {}.", account.name),
        None => ". No Cloudflare account is connected now.".to_owned(),
    };
    let off = waits_while(s.in_force.busy, button(p, "Turn off", false, 36.0))
        .key("deploys-off")
        .label("Turn off deploys")
        .on_press(in_force::end_deploys);
    line(p, None, format!("Each change gets a preview, and each merge goes live{place}"), [off])
}

/// What the project has of its own about tools, in words.
fn tool_facts(s: &State) -> Vec<String> {
    let own = s.data.controls.as_ref().and_then(|view| view.project.as_ref());
    own.map(control_facts).unwrap_or_default()
}

pub fn parts(s: &State, p: &Palette) -> Vec<El> {
    let Some(project) = &s.data.project else { return Vec::new() };
    let mut out = Vec::new();
    let reviewers: Vec<El> = in_force::reviewers(&s.data.review_agents).map(|agent| reviewer(s, p, agent)).collect();
    if !reviewers.is_empty() {
        out.push(part(p, "Reviews", reviewers));
    }
    let list = s.data.automations.as_ref();
    let automations: Vec<El> = list
        .map(|list| in_force::automations(list).map(|item| automation(s, p, item, list)).collect())
        .unwrap_or_default();
    if !automations.is_empty() {
        out.push(part(p, "Automations", automations));
    }
    if let Some(text) = in_force::limit_text(project) {
        let back = waits_while(s.in_force.busy, button(p, &format!("Use {}", in_force::USUAL_LIMIT), false, 36.0))
            .key("usual-limit")
            .on_press(in_force::use_usual_limit);
        out.push(part(p, "Threads at the same time", [line(p, None, text, [back])]));
    }
    if in_force::deploys(project) {
        out.push(part(p, "Deploys", [deploys(s, p)]));
    }
    let facts = tool_facts(s);
    if !facts.is_empty() {
        let back = waits_while(s.in_force.busy, button(p, "Use my settings", false, 36.0))
            .key("use-my-settings")
            .on_press(in_force::use_own_settings);
        let text = format!("Not as in your own settings. {}.", facts.join(". "));
        out.push(part(p, "Tools", [line(p, None, text, [back])]));
    }
    if s.data.loaded && (list.is_none() || s.data.controls.is_none()) {
        out.push(flat::note(p, "Farstep could not load all that holds here."));
    }
    out.extend(s.in_force.notice.as_ref().map(|text| flat::bad(p, text)));
    out
}
