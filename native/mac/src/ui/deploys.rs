//! The section "Deploys" of a project's settings (`DeploysPage` in `Cloudflare.ts`).

use rune::{El, Tx, col, row};

use super::general::field_box;
use super::parts::{button, icon, label, list_box, quiet_button, segmented, setting_head, window_head, window_page};
use crate::app::{Route, State};
use crate::beside::go;
use crate::deploys::{self, deploys_of, failed_step, is_live, runs_here, standing};
use crate::generated::contract::{DeployPlan, DeployPlanHow, PipelineState, Repository, Role};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::integrations::Service;
use crate::theme::{mono, sans};

#[derive(Clone, Copy, PartialEq)]
enum Stand {
    Done,
    Now,
    Later,
}

fn small(text: impl Into<String>, ink: rune::Color) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), ink)
}

/// `.deploy-step`: its number or a check, what it is, and what to do now.
fn step(p: &Palette, number: &str, title: &str, sub: &str, stand: Stand, rest: impl IntoIterator<Item = El>) -> El {
    let mark = row().size(24.0, 24.0).center().radius(tokens::RADIUS_PILL);
    let count = |ink| label(number, sans(tokens::TYPE_META, 16.0, 600.0), ink);
    let mark = match stand {
        Stand::Done => mark.fill(p.ink.c()).child(icon(&icons::CHECK_W24, 13.0, p.sheet.c())),
        Stand::Now => mark.border(1.5, p.ink.c()).child(count(p.ink.c())),
        Stand::Later => mark.border(1.0, p.line.c()).child(count(p.ink3.c())),
    };
    let body = col().grow(1.0).flex_basis(0.0).min_w(0.0).gap(10.0).child(setting_head(p, title, sub)).children(rest);
    let line = row().w_full().gap(12.0).items_start().child(mark).child(body);
    if stand == Stand::Later { line.opacity(0.55) } else { line }
}

/// A button that waits while something is saved.
fn press(s: &State, element: El, act: impl Fn(&mut State) + 'static) -> El {
    if s.deploys.busy { element.opacity(0.45) } else { element.on_press(act) }
}

pub fn view(s: &State, p: &Palette) -> El {
    let title = "Put this project live on Cloudflare.";
    let (Some(project), Some(cloudflare)) = (&s.data.project, &s.data.cloudflare) else {
        let words = if s.data.loaded { "Could not load the project." } else { "Loading" };
        return window_page(window_head(p, "Deploys", title, None), [small(words, p.ink3.c())]);
    };
    let Ok(status) = cloudflare else {
        let failed = small("Could not load the Cloudflare account.", p.danger.c());
        return window_page(window_head(p, "Deploys", title, None), [failed]);
    };
    let account = status.account.as_ref().map(|account| account.name.as_str());
    let on = deploys::is_on(project);
    let sub = match account {
        Some(name) if on => format!("Put this project live on Cloudflare, in the account {name}."),
        _ => title.to_owned(),
    };
    let notice = s.deploys.notice.as_ref().filter(|(repo, _)| repo.is_none());
    let mut parts = Vec::new();
    if account.is_none() || !on {
        parts.push(steps(s, p, account, on));
    }
    parts.extend(notice.map(|(_, text)| small(text, p.danger.c())));
    if on {
        let switch = segmented(p, &[(false, "Off"), (true, "On")], true, |s: &mut State, on| {
            if !on {
                deploys::turn(s, false);
            }
        });
        let about = "Deploy steps of this project may use the Cloudflare account.";
        parts.push(
            col()
                .w_full()
                .gap(12.0)
                .child(setting_head(p, "Deploys for this project", about))
                .child(row().child(switch)),
        );
        parts.push(repositories(s, p, &project.repositories, account.is_some()));
    }
    window_page(window_head(p, "Deploys", &sub, None), parts)
}

fn steps(s: &State, p: &Palette, account: Option<&str>, on: bool) -> El {
    let admin = s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
    let about = match account {
        Some(name) => format!("{name} is connected. All projects of this Farstep can use it."),
        None if admin => "You connect it once, and all projects can use it.".into(),
        None => "Ask an admin of this Farstep to connect one. All projects can then use it.".into(),
    };
    let connect = (account.is_none() && admin).then(|| {
        row().child(
            button(p, "Connect Cloudflare", true, 36.0)
                .key("deploys-connect")
                .on_press(|s: &mut State| s.integrations.open = Some(Service::Cloudflare)),
        )
    });
    let first = if account.is_none() { Stand::Now } else { Stand::Done };
    let second = match (account, on) {
        (_, true) => Stand::Done,
        (None, false) => Stand::Later,
        (Some(_), false) => Stand::Now,
    };
    let turn_on = account.filter(|_| !on).map(|name| {
        let turn = button(p, &format!("Use {name}"), true, 36.0).key("deploys-on");
        row().child(press(s, turn, |s| deploys::turn(s, true)))
    });
    let use_it = if on {
        "Deploys are on for this project."
    } else {
        "Each open change gets a preview at its own address, and each merge goes live."
    };
    let live = "Deploy a repository, and get its first address.";
    col()
        .key("deploy-steps")
        .w_full()
        .gap(24.0)
        .child(step(p, "1", "Connect a Cloudflare account", &about, first, connect))
        .child(step(p, "2", "Let this project use it", use_it, second, turn_on))
        .child(step(p, "3", "Go live", live, Stand::Later, None))
}

fn repositories(s: &State, p: &Palette, repos: &[Repository], ready: bool) -> El {
    let about = "A deploy is an action. .farstep/ci.ts says what it does and which events start it. Without that \
                 file, each merge runs the deploy script of package.json, or Wrangler when the repository has a \
                 Wrangler file.";
    let list = if repos.is_empty() {
        small("Add a repository to the project first.", p.ink3.c())
    } else {
        list_box(p, repos.iter().map(|repo| repository(s, p, repo, ready)))
    };
    col().w_full().gap(12.0).child(setting_head(p, "Repositories", about)).child(list)
}

/// `.deploy-help`: an agent sets up a deploy that is missing, or corrects one that failed.
fn help(s: &State, p: &Palette, plan: &DeployPlan, missing: bool, ready: bool) -> El {
    let slug = plan.repository.clone();
    let key = format!("deploy-help-{slug}");
    let control = match (&plan.helper_id, &s.route) {
        (Some(id), Route::Deploys(project_id)) => {
            let thread = Route::Thread(project_id.clone(), id.clone());
            button(p, "See the agent's work", false, 32.0).key(key).on_press(move |s: &mut State| go(s, thread.clone()))
        }
        _ => {
            let words = if missing { "Set it up with an agent" } else { "Correct it with an agent" };
            let ask = button(p, words, false, 32.0).key(key);
            if ready { press(s, ask, move |s| deploys::help(s, slug.clone())) } else { ask.opacity(0.45) }
        }
    };
    row().pt(6.0).child(control)
}

/// `.deploy-row`: how the last deploy went, where it is live, and Deploy.
fn repository(s: &State, p: &Palette, repo: &Repository, ready: bool) -> El {
    let slug = repo.slug.clone();
    let read = s.data.pipelines.iter().find(|(name, _)| *name == slug);
    let pipelines = read.and_then(|(_, list)| list.as_deref()).unwrap_or_default();
    let last = deploys_of(pipelines, &repo.default_branch).next();
    let failed = last.filter(|last| last.state == PipelineState::Failure);
    let plan = s.data.deploy_plans.iter().find(|plan| plan.repository == slug);
    let how = plan.map_or(DeployPlanHow::Unknown, |plan| plan.how);
    let missing = how == DeployPlanHow::None;
    let state = match read {
        _ if !runs_here(repo) => "Its Git host runs its actions, so Farstep does not deploy it.".into(),
        None => "Loading".into(),
        Some((_, None)) => "Could not load its deploys.".into(),
        Some(_) => standing(last, how, s.now),
    };
    let addresses = deploys_of(pipelines, &repo.default_branch).find_map(|item| item.addresses.clone());
    let links = addresses.unwrap_or_default().into_iter().map(|address| {
        let shown = address.trim_start_matches("https://").to_owned();
        row()
            .gap(4.0)
            .items_center()
            .child(small(shown, p.signal.c()))
            .child(icon(&icons::EXTERNAL, 12.0, p.signal.c()))
            .key(format!("deploy-address-{address}"))
            .on_press(move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url(&address);
            })
    });
    let refused = s.deploys.notice.as_ref().filter(|(name, _)| name.as_ref() == Some(&slug));
    let text = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .items_start()
        .child(label(&slug, sans(14.0, 21.0, 400.0), p.ink.c()).truncate())
        .child(small(state, if failed.is_some() { p.danger.c() } else { p.ink3.c() }).wrap())
        .children(failed.and_then(|last| last.note.as_ref()).map(|why| small(why, p.ink2.c()).wrap()))
        .children(links)
        .children(refused.map(|(_, why)| small(why, p.danger.c()).wrap()))
        .children(plan.filter(|_| missing || failed.is_some()).map(|plan| help(s, p, plan, missing, ready)));

    let details = failed.and_then(|last| {
        let (at, _) = failed_step(last)?;
        let (name, id) = (slug.clone(), last.id.clone());
        let open = s.deploys.output.as_ref().is_some_and(|(open, _)| *open == slug);
        let toggle = quiet_button(p, if open { "Hide details" } else { "Details" });
        Some(
            toggle
                .key(format!("deploy-output-{slug}"))
                .on_press(move |s: &mut State| deploys::toggle_output(s, name.clone(), id.clone(), at)),
        )
    });
    // With nothing that says how, a deploy can only fail.
    let deploy = (runs_here(repo) && !missing).then(|| {
        let again = button(p, if failed.is_some() { "Try again" } else { "Deploy" }, false, 32.0);
        let again = again.key(format!("deploy-{slug}"));
        let waits = !ready || last.is_some_and(is_live);
        let name = slug.clone();
        if waits { again.opacity(0.45) } else { press(s, again, move |s| deploys::start(s, name.clone())) }
    });
    let head = row()
        .w_full()
        .min_h(60.0)
        .py(10.0)
        .pl(16.0)
        .pr(12.0)
        .gap(8.0)
        .items_center()
        .child(text)
        .children(details)
        .children(deploy);
    let output = s.deploys.output.as_ref().filter(|(open, _)| *open == slug).map(|(_, output)| {
        let words = output.as_deref().unwrap_or("Loading");
        row()
            .w_full()
            .px(16.0)
            .pb(12.0)
            .child(field_box(p, 40.0).child(label(words, mono(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()).wrap()))
    });
    col().w_full().key(format!("deploy-row-{slug}")).child(head).children(output)
}
