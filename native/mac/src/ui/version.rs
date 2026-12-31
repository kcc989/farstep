//! Settings > General > Updates (`DeploymentUpdate.ts`): one place for the deployment, which an admin
//! updates, and for this app. One line says what to do now, and two quiet lines say where each is.

use super::parts::Words as _;
use rune::{El, col, el, row};

use super::controls::switch;
use super::flat::{bad, line, more, note, primary, section, soft_button};
use super::integrations::external;
use super::parts::{icon, label, spinner};
use crate::app::{State, ago, now_ms};
use crate::generated::contract::{
    DeploymentUpdate, Role, UpdateChange, UpdateKind, UpdateRun, UpdateSignIn, UpdateState,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};
use crate::update::{Own, calm, own, restart_now, restarting};
use crate::version::{Known, Older, cancel, keep_sign_in, look, start};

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

/// The changes under their headings (`changeGroups` in the contract). One with no kind comes first,
/// with no heading.
fn groups(p: &Palette, changes: &[UpdateChange]) -> El {
    let kinds = [
        (None, ""),
        (Some(UpdateKind::New), "New"),
        (Some(UpdateKind::Better), "Better"),
        (Some(UpdateKind::Fixed), "Fixed"),
    ];
    let one = |change: &UpdateChange| {
        col()
            .w_full()
            .gap(2.0)
            .child(label(&change.title, sans(tokens::TYPE_META, 18.75, 400.0), p.ink.c()).wraps())
            .children(change.text.iter().flatten().map(|text| note(p, text.clone())))
    };
    let some = kinds.into_iter().filter_map(|(kind, heading)| {
        let mut own = changes.iter().filter(|change| change.kind.flatten() == kind).peekable();
        own.peek()?;
        let heading = (!heading.is_empty()).then(|| note(p, heading));
        Some(col().w_full().gap(6.0).children(heading).child(col().w_full().gap(10.0).children(own.map(one))))
    });
    col().w_full().max_w(520.0).pl(22.0).pt(6.0).pb(10.0).gap(14.0).children(some)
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

/// `signInRow`. Not while an update goes on: it uses the sign-in.
fn sign_in_row(p: &Palette, update: &DeploymentUpdate) -> Option<El> {
    if update.run.as_ref().is_some_and(|run| matches!(run.state, UpdateState::Approve | UpdateState::Working)) {
        return None;
    }
    // `signInText` in the contract.
    let (on, sub) = match update.sign_in.flatten()? {
        UpdateSignIn::Each => (
            false,
            "You approve each update on Cloudflare. Turn this on, and Farstep keeps a sign-in that can change your Cloudflare account.",
        ),
        UpdateSignIn::Next => (true, "You approve the next update on Cloudflare. The ones after it start at once."),
        UpdateSignIn::Kept => (
            true,
            "An update starts at once. Farstep keeps a sign-in that can change your Cloudflare account. Turn this off to remove it.",
        ),
    };
    let toggle = switch(p, on).key("deployment-sign-in").on_press(move |s: &mut State| keep_sign_in(s, !on));
    Some(line(p, None, "Stay signed in to Cloudflare", sub, [toggle]))
}

fn running(s: &State, p: &Palette, update: &DeploymentUpdate, run: &UpdateRun, busy: bool) -> Vec<El> {
    let faded = |button: El| if busy { button.opacity(0.45) } else { button };
    let problem = run.problem.as_deref().unwrap_or_default();
    match run.state {
        UpdateState::Approve => {
            // `approveText` in the contract.
            let after = match update.sign_in.flatten() {
                Some(UpdateSignIn::Next) => "Farstep keeps this sign-in for the next updates.",
                _ => "Farstep gives this access back when the update ends.",
            };
            let sub = format!("Compare the code there: {}. {after}", run.code);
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
        // Without a problem, `idle` shows what is next.
        UpdateState::Done => {
            let done = faded(soft_button(p, "Close")).key("deployment-done").on_press(cancel);
            vec![line(p, None, "Farstep is updated", problem, [done])]
        }
        UpdateState::Failed => {
            let side = [
                faded(soft_button(p, "Close")).key("deployment-close").on_press(cancel),
                faded(primary(p, "Try again")).key("deployment-again").on_press(start),
            ];
            let detail = run.detail.as_ref().map(|detail| {
                fold(s, p, DETAIL, "Details", || {
                    let text = label(detail, mono(tokens::TYPE_CODE, 18.75, 400.0), p.ink2.c()).wraps();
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

/// Where one of the two is: its name, and a few words.
fn part(p: &Palette, name: &str, state: &str) -> El {
    let name = label(name, sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).truncate();
    row()
        .w_full()
        .gap(14.0)
        .child(el().w(150.0).child(name))
        .child(col().grow(1.0).flex_basis(0.0).child(note(p, state)))
}

fn app_state(own: &Own) -> String {
    match own {
        Own::Local => "A local build. It does not update by itself.".into(),
        Own::Ready(build) => format!("Build {build} is ready. It goes in when the app restarts."),
        Own::Away => "Not in Applications, so it cannot update.".into(),
        Own::Checking => "Looking for a newer build.".into(),
        Own::Downloading(build) => format!("Downloading build {build}."),
        Own::Newest(build) => format!("Up to date, build {build}."),
        Own::Failed(why) => why.clone(),
    }
}

fn deployment_state(update: Option<&DeploymentUpdate>, admin: bool, older: bool) -> Option<String> {
    let Some(update) = update.filter(|_| admin) else {
        let who = if admin { "Older than this app." } else { "Older than this app. An admin can update it." };
        return older.then(|| who.into());
    };
    Some(match (&update.version, &update.problem, update.changes.len()) {
        (None, ..) => "Updated from where it was deployed. With GitHub Actions, sync your fork. From your own checkout, get the newest code and run the setup.".into(),
        (_, Some(problem), 0) => problem.clone(),
        (_, _, 0) => "Up to date.".into(),
                _ => "An update is ready.".into(),
    })
}

/// What to do now, for the two together. The deployment goes first: it takes longer, and a restart
/// of the app then ends the update.
fn next(s: &State, p: &Palette, known: &Known, own: &Own, admin: bool) -> El {
    let update = known.update.as_ref().filter(|_| admin);
    let checked = update.and_then(|update| {
        let time = ago(update.checked_at?.0, now_ms());
        Some(if time == "now" { "Checked just now.".to_owned() } else { format!("Checked {time} ago.") })
    });
    let checked = checked.unwrap_or_default();
    let updated = update.and_then(|update| update.run.as_ref()).is_some_and(|run| run.state == UpdateState::Done);
    let going = restarting(s);
    if let Some(update) = update.filter(|update| !update.changes.is_empty()) {
        let offer = primary(p, if known.busy { "Starting" } else { "Update" }).key("deployment-update").on_press(start);
        let sub = format!("{} {checked}", behind_text(update));
        return line(p, None, "A new version is out", sub.trim(), [offer]);
    }
    let restart =
        |text| primary(p, if going { "Restarting" } else { text }).key("update-install").on_press(restart_now);
    let looking = known.busy || matches!(own, Own::Checking);
    let check = || soft_button(p, if looking { "Checking" } else { "Check now" }).key("deployment-look").on_press(look);
    match own {
        // Not when the app restarted for it a moment ago: then this is one more build.
        Own::Ready(_) if updated && !calm() => {
            let sub = "The deployment is updated. Restart the app to finish. It opens on the same chat.";
            line(p, None, "One more step", sub, [restart("Restart")])
        }
        Own::Ready(_) => {
            let sub = "It is for this app only. The app restarts and opens on the same chat.";
            line(p, None, "A new version is out", sub, [restart("Update")])
        }
        Own::Away => {
            let sub = "Install puts Farstep there and opens it. Then it can update.";
            line(p, None, "Farstep is not in Applications", sub, [restart("Install")])
        }
        Own::Downloading(_) => line(p, None, "A new version is out", "It is for this app only, and downloads now.", []),
        _ if known.older == Some(Older::Deployment) => {
            let sub = match (admin, update) {
                (false, _) => "Some things do not work in this app until an admin updates it.",
                (true, Some(_)) => "Some things do not work in this app until you update it.",
                // From before this page: it cannot update itself yet.
                (true, None) => {
                    "Some things do not work in this app until you update it. Update it from where it was deployed. A copy from npx farstep can then update itself here."
                }
            };
            line(p, None, "The deployment is older than this app", sub, [])
        }
        _ if known.older == Some(Older::App) => {
            let sub = "Some things do not show here until the app updates.";
            line(p, None, "This app is older than the deployment", sub, [check()])
        }
        Own::Failed(_) => line(p, None, "The app could not update", &checked, [check()]),
        _ if update.is_some_and(|update| update.problem.is_some()) => {
            line(p, None, "Could not look for a new version", "", [check()])
        }
        Own::Local if update.is_none_or(|update| update.version.is_none()) => {
            line(p, None, "This is a local build", "", [])
        }
        _ => line(p, None, "Farstep is up to date", &checked, [check()]),
    }
}

pub fn view(s: &State, p: &Palette) -> El {
    let known = crate::version::here();
    let admin = s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
    let update = known.update.as_ref().filter(|_| admin);
    let own = own(s);
    let run = update
        .and_then(|update| update.run.as_ref())
        .filter(|run| run.state != UpdateState::Done || run.problem.is_some());
    let first = match update.zip(run) {
        Some((update, run)) => running(s, p, update, run, known.busy),
        None => vec![next(s, p, &known, &own, admin)],
    };
    // Which one, when there are more.
    let here = (s.deployments.len() > 1).then(crate::config::here);
    let deployment = deployment_state(update, admin, known.older == Some(Older::Deployment)).map(|state| match &here {
        Some(here) => format!("{}: {state}", here.label()),
        None => state,
    });
    let parts = col()
        .w_full()
        .pb(10.0)
        .gap(4.0)
        .children(deployment.map(|state| part(p, "Deployment", &state)))
        .child(part(p, "This app", &app_state(&own)));
    let recent = update.and_then(|update| update.recent.iter().flatten().next());
    let changes = update.filter(|_| run.is_none()).and_then(|update| match (update.changes.as_slice(), recent) {
        ([], Some(recent)) if !recent.is_empty() => Some(fold(s, p, CHANGES, "Recent changes", || groups(p, recent))),
        ([], _) => None,
        (changes, _) => Some(fold(s, p, CHANGES, "What is new", || groups(p, changes))),
    });
    let sign_in = update.and_then(|update| sign_in_row(p, update));
    let error = known.error.as_ref().map(|error| bad(p, error));
    section(p, "Updates", None, first.into_iter().chain([parts]).chain(changes).chain(sign_in).chain(error))
}
