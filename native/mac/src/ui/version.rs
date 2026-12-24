//! Settings > General > This deployment (`DeploymentUpdate.ts`): an admin updates it here. Others
//! see it only when it is older than the app.

use rune::{El, col, row};

use super::flat::{bad, line, more, note, primary, section, soft_button};
use super::integrations::external;
use super::parts::{icon, label, spinner};
use crate::app::{State, ago, now_ms};
use crate::generated::contract::{DeploymentUpdate, Role, UpdateRun, UpdateState};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};
use crate::version::{Known, Older, cancel, look, start};

/// Which part under the row is open: a key in `State::open_steps`.
const CHANGES: &str = "deployment-changes";
const DETAIL: &str = "deployment-detail";

/// `behindText` in the contract.
fn behind_text(update: &DeploymentUpdate) -> String {
    match (update.changes.len(), update.more) {
        (1, _) => "1 change since your version.".into(),
        (count, true) => format!("More than {count} changes since your version."),
        (count, false) => format!("{count} changes since your version."),
    }
}

/// A line that opens `under`.
fn fold(s: &State, p: &Palette, key: &'static str, text: &str, under: impl FnOnce() -> El) -> El {
    let open = s.open_steps.contains(key);
    let head = more(p, text, open).key(key).on_press(move |s: &mut State| {
        if !s.open_steps.remove(key) {
            s.open_steps.insert(key.to_owned());
        }
    });
    col().w_full().items_start().child(head).children(open.then(under))
}

/// The steps so far. Only the last one can still go on.
fn steps(p: &Palette, run: &UpdateRun) -> El {
    let last = run.steps.len().saturating_sub(1);
    col().w_full().gap(8.0).pb(10.0).children(run.steps.iter().enumerate().map(|(index, step)| {
        let going = run.state == UpdateState::Working && index == last;
        let stopped = run.state == UpdateState::Failed && index == last;
        let glyph = match (going, stopped) {
            (true, _) => spinner(15.0, p, p.ink.c()),
            (_, true) => icon(&icons::FAILED, 15.0, p.ink3.c()),
            _ => icon(&icons::CHECK, 15.0, p.ink3.c()),
        };
        let ink = if going { p.ink.c() } else { p.ink3.c() };
        row().gap(8.0).items_center().child(glyph).child(label(step, sans(tokens::TYPE_META, 18.75, 400.0), ink))
    }))
}

fn running(s: &State, p: &Palette, run: &UpdateRun, busy: bool) -> Vec<El> {
    let faded = |button: El| if busy { button.opacity(0.45) } else { button };
    let problem = run.problem.as_deref().unwrap_or_default();
    match run.state {
        UpdateState::Approve => {
            let sub =
                format!("Compare the code there: {}. Farstep gives this access back when the update ends.", run.code);
            let side = [
                faded(soft_button(p, "Cancel")).key("deployment-cancel").on_press(cancel),
                external(p, "Open Cloudflare", true, run.url.clone()).key("deployment-approve"),
            ];
            vec![line(p, None, "Approve the update on Cloudflare", &sub, side)]
        }
        UpdateState::Working => {
            let sub = "It takes 3 to 15 minutes. You can close the app. Farstep can stop answering for a moment, and agents go on after it.";
            vec![line(p, None, "Farstep is updating", sub, []), steps(p, run)]
        }
        UpdateState::Done => {
            let done = faded(soft_button(p, "Done")).key("deployment-done").on_press(cancel);
            vec![line(p, None, "Farstep is updated", problem, [done])]
        }
        UpdateState::Failed => {
            let side = [
                faded(soft_button(p, "Close")).key("deployment-close").on_press(cancel),
                faded(primary(p, "Try again")).key("deployment-again").on_press(start),
            ];
            let detail = run.detail.as_ref().map(|detail| {
                fold(s, p, DETAIL, "Details", || {
                    let text = label(detail, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink2.c()).wrap();
                    col().w_full().py(10.0).px(12.0).radius(tokens::RADIUS_BUTTON).fill(p.bubble.c()).child(text)
                })
            });
            let steps = (!run.steps.is_empty()).then(|| steps(p, run));
            std::iter::once(line(p, None, "The update did not finish", problem, side))
                .chain(steps)
                .chain(detail)
                .collect()
        }
    }
}

fn idle(s: &State, p: &Palette, update: &DeploymentUpdate, busy: bool) -> Vec<El> {
    if update.version.is_none() {
        let sub = "With GitHub Actions, sync your fork. From your own checkout, get the newest code and run the setup.";
        return vec![line(p, None, "Updated from where it was deployed", sub, [])];
    }
    let checked = update.checked_at.map(|at| match ago(at.0, now_ms()).as_str() {
        "now" => "Checked just now.".to_owned(),
        time => format!("Checked {time} ago."),
    });
    let state = update.problem.clone().or(checked).unwrap_or_default();
    if update.changes.is_empty() {
        let check = soft_button(p, if busy { "Checking" } else { "Check now" }).key("deployment-look").on_press(look);
        return vec![line(p, None, "This is the newest version", &state, [check])];
    }
    let offer = primary(p, if busy { "Starting" } else { "Update" }).key("deployment-update").on_press(start);
    let sub = format!("{} {state}", behind_text(update));
    let changes = fold(s, p, CHANGES, "What is new", || {
        col().w_full().pl(22.0).gap(4.0).children(update.changes.iter().map(|change| note(p, change.title.clone())))
    });
    vec![line(p, None, "A new version is out", sub.trim(), [offer]), changes]
}

/// Nothing when there is nothing to say to this person.
pub fn view(s: &State, p: &Palette, known: &Known) -> Option<El> {
    let admin = s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
    let older = (known.older == Some(Older::Deployment)).then(|| {
        let sub = match (admin, &known.update) {
            (false, _) => "Some things do not work in this app until an admin updates it.",
            (true, Some(_)) => "Some things do not work in this app until you update it.",
            // From before this page: it cannot update itself yet.
            (true, None) => {
                "Some things do not work in this app until you update it. Update it from where it was deployed. A copy from npx farstep can then update itself here."
            }
        };
        line(p, None, "This deployment is older than the app", sub, [])
    });
    let update = known.update.as_ref().filter(|_| admin).map(|update| match &update.run {
        Some(run) => running(s, p, run, known.busy),
        None => idle(s, p, update, known.busy),
    });
    if older.is_none() && update.is_none() {
        return None;
    }
    let error = known.error.as_ref().map(|error| bad(p, error));
    let parts = older.into_iter().chain(update.into_iter().flatten()).chain(error);
    Some(section(p, "This deployment", None, parts))
}
