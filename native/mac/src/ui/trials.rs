//! Settings > Models > Fast decisions (`Trials.ts`): the parts that a small model may decide, and the
//! cases of a trial where it and the agent disagree.

use rune::{El, col, row};

use super::flat::{bad, line, note, rows, segments, soft_button};
use super::parts::label;
use crate::app::State;
use crate::generated::contract::{Trial, TrialMode, TrialPart, TrialRight};
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;
use crate::trials;

const fn title(part: TrialPart) -> &'static str {
    match part {
        TrialPart::Routes => "Send clear messages straight to their thread",
        TrialPart::Results => "Read the result when an agent gives no report",
    }
}

fn sub(trial: &Trial) -> &str {
    match (trial.mode, trial.part) {
        (TrialMode::Trial, _) => &trial.says,
        (TrialMode::Off, TrialPart::Routes) => {
            "In a project chat, a small model decides in less than a second where a clear message goes. The trial compares it with your agent first and changes nothing."
        }
        (TrialMode::Off, TrialPart::Results) => {
            "A small model reads the agent's last message, so the thread does not stop to ask you. The trial compares it with real reports first and changes nothing."
        }
        (TrialMode::On, TrialPart::Routes) => "The project chat answers only what is not clear.",
        (TrialMode::On, TrialPart::Results) => "When the last message is not clear, the thread still asks you.",
    }
}

/// The first case that waits. Its two answers are the buttons, so one press settles it.
fn case(p: &Palette, trial: &Trial) -> Option<El> {
    let first = trial.open.first().filter(|_| trial.mode == TrialMode::Trial)?;
    let wrote = if trial.part == TrialPart::Routes { "You wrote" } else { "The agent wrote" };
    let count = trial.open.len();
    let head = if count == 1 { wrote.to_owned() } else { format!("{wrote} (1 of {count})") };
    let answers = [
        (TrialRight::Now, first.now.as_str(), "now"),
        (TrialRight::Small, first.small.as_str(), "small"),
        (TrialRight::Neither, "Neither", "neither"),
    ]
    .map(|(right, text, id)| {
        let key = first.key.clone();
        soft_button(p, text)
            .key(format!("trial-{id}"))
            .on_press(move |s: &mut State| trials::judge(s, key.clone(), right))
    });
    let text = col()
        .key("trial-text")
        .w_full()
        .max_h(180.0)
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(label(first.text.clone(), sans(14.0, 21.0, 400.0), p.ink.c()).wrap());
    Some(
        col()
            .w_full()
            .py(14.0)
            .px(16.0)
            .mb(12.0)
            .gap(10.0)
            .radius(tokens::RADIUS_BUTTON)
            .fill(p.sunken.c())
            .child(note(p, head))
            .child(text)
            .child(note(p, "Which was right?"))
            .child(row().w_full().gap(8.0).flex_wrap().children(answers)),
    )
}

fn part(p: &Palette, trial: &Trial) -> El {
    let which = trial.part;
    let mut choices = vec![(TrialMode::Off, "Off"), (TrialMode::Trial, "Trial")];
    if trial.passed || trial.mode == TrialMode::On {
        choices.push((TrialMode::On, "On"));
    }
    let id = if which == TrialPart::Routes { "trial-routes" } else { "trial-results" };
    let pick = segments(p, &choices, Some(trial.mode), move |s, mode| trials::pick(s, which, mode)).key(id);
    col().w_full().child(line(p, None, title(which), sub(trial), [pick])).children(case(p, trial))
}

/// Nothing with an older deployment, which has no trials.
pub fn section(s: &State, p: &Palette) -> Option<El> {
    let failed = s.trials_failed.then(|| bad(p, "Not saved. Try again."));
    (!s.data.trials.is_empty()).then(|| {
        let parts = rows(p, s.data.trials.iter().map(|trial| part(p, trial)));
        super::flat::section(p, "Fast decisions", None, [parts].into_iter().chain(failed))
    })
}
