//! Settings > General > Backups (`Backups.ts`), for the person who set the deployment up.

use rune::El;

use super::controls::switch;
use super::flat::{bad, line, primary, section, soft_button};
use super::integrations::external;
use super::merging::clock_of;
use super::parts::spinner;
use crate::app::State;
use crate::backups::{Backups, Job, again, daily, dismiss, make};
use crate::generated::tokens::Palette;

/// `stepText` in the contract.
fn step_text(job: &Job) -> String {
    let text = match job.step.as_str() {
        "read" => "Reading your data",
        "check" => "Checking the backup file",
        "before" => "Making a backup of what is here now",
        "clear" => "Stopping the agents",
        "write" => "Putting the data back",
        _ => "Finishing",
    };
    if job.part > 0.0 { format!("{text}, {}%", (job.part * 100.0).round()) } else { text.into() }
}

fn in_browser(p: &Palette, text: &str, primary: bool) -> Option<El> {
    let web = crate::config::web_url()?;
    let url = format!("{}/settings/general", web.trim_end_matches('/'));
    Some(external(p, text, primary, url).key("backup-browser"))
}

fn now_row(p: &Palette, state: &Backups, busy: bool) -> El {
    let faded = |button: El| if busy { button.opacity(0.45) } else { button };
    let Some(job) = &state.job else {
        let last = match state.backups.first() {
            Some(last) => format!("Last backup: {}", clock_of(last.at)),
            None => "No backup yet".into(),
        };
        let sub = "A backup has all chats, projects, files, stored code, settings and people of this Farstep.";
        return line(p, None, &last, sub, [faded(primary(p, "Back up now")).key("backup-now").on_press(make)]);
    };
    let restore = job.kind == "restore";
    match &job.problem {
        // Only the page of the browser can put things right then: it has both ways out.
        Some(problem) if !job.quiet() => {
            line(p, None, "The restore stopped halfway", problem, in_browser(p, "Open in the browser", true))
        }
        Some(problem) => {
            let name = if restore { "Nothing was restored" } else { "The backup did not finish" };
            let side = [
                faded(soft_button(p, "Close")).key("backup-close").on_press(dismiss),
                faded(primary(p, "Try again")).key("backup-again").on_press(again),
            ];
            line(p, None, name, problem, side)
        }
        None => {
            let name = match (restore, job.quiet()) {
                (false, _) => "Making a backup",
                (true, true) => "Getting ready to restore",
                (true, false) => "Farstep is being restored",
            };
            line(p, None, name, &step_text(job), [spinner(16.0, p, p.ink.c())])
        }
    }
}

pub fn view(p: &Palette) -> Option<El> {
    let known = crate::backups::here();
    let state = known.state?;
    let on = state.daily;
    let every_day = switch(p, on).key("backup-daily").on_press(move |s: &mut State| daily(s, !on));
    let rest = if state.key_saved { "Recovery key, files and restore" } else { "Save your recovery key" };
    let sub = if state.key_saved {
        "Download a backup, or go back to one, in the web app."
    } else {
        "A backup opens only with this key. You find it in the web app, with the files and the restore."
    };
    let rows = [
        now_row(p, &state, known.busy),
        line(p, None, "Back up every day", "The newest 7 are kept.", [every_day]),
        line(p, None, rest, sub, in_browser(p, "Open in the browser", false)),
    ];
    Some(section(p, "Backups", None, rows.into_iter().chain(known.error.map(|error| bad(p, &error)))))
}
