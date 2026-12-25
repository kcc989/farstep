//! The windows of settings: a title, the sections at the left, and the section on show. A project's
//! (`SettingsWindow.ts`), and the account's (`AccountSettings.ts`), which also has a search.

use rune::{El, Icon, col, el, row, text_input};

use super::parts::{elevate, icon, icon_button, label, link, window_head, window_page};
use super::{
    account, app_general, automations, controls, deploys, environment, flat, general, integrations, memory, models,
    plugins, preferences, reviews, shortcuts, sidebar, team, tools, usage,
};
use crate::app::{Route, State};
use crate::generated::contract::{McpConnectionStatus, Role};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::plugins::Part;
use crate::theme::{UI, sans};
use crate::window::close;

/// A section's name, its icon and its route.
type Section = (&'static str, &'static Icon, fn(String) -> Route);

/// The list at the left of a project's settings (`PROJECT_TABS`). Keep it short: what a person can
/// say in the project chat needs no control.
const SECTIONS: [Section; 5] = [
    ("General", &icons::GEAR, Route::ProjectSettings),
    ("Memory", &icons::BOOK, Route::ProjectMemory),
    ("Environment", &icons::CLOUD, Route::Environment),
    ("Plugins", &icons::PLUG, |id| Route::Plugins(Some(id), Part::Connections)),
    ("Advanced", &icons::TUNING, Route::ProjectAdvanced),
];

/// The pages that open from Advanced, and what each one is for (`advancedPage`).
const ADVANCED: [(Section, &str); 4] = [
    (
        ("Agent controls", &icons::SLIDERS, Route::ProjectControls),
        "What agents may do in this project, and when they ask first.",
    ),
    (("Review agents", &icons::SEARCH, Route::ReviewAgents), "The agents that check each change before you see it."),
    (("Deploys", &icons::ROCKET, Route::Deploys), "Where the project goes live, and previews of its changes."),
    (("Automations", &icons::BOLT, Route::Automations), "Work that starts at a time or when something happens."),
];

fn is_advanced(route: &Route) -> bool {
    matches!(route, Route::ProjectControls(_) | Route::ReviewAgents(_) | Route::Deploys(_) | Route::Automations(_))
}

fn advanced(p: &Palette, id: &str) -> El {
    let rows = ADVANCED.map(|((name, glyph, route), about)| {
        let next = icon(&icons::CHEVRON_RIGHT, 16.0, p.ink3.c());
        let line = flat::line(p, Some(icon(glyph, 18.0, p.ink3.c())), name, about, [next]);
        link(line, route(id.to_owned())).key(format!("settings-{name}"))
    });
    let sub = "Most projects need nothing here. You can also ask for a change in the project chat, such as “turn on the \
               security review”.";
    window_page(window_head(p, "Advanced", sub, None), [flat::rows(p, rows)])
}

/// `.ps-tab`.
fn tab(p: &Palette, name: &str, glyph: &'static Icon, route: Route, on: bool, dot: bool) -> El {
    let style = if on { sans(14.0, 21.0, 500.0) } else { UI };
    let base = row().w_full().h(34.0).px(10.0).gap(10.0).items_center().radius(tokens::RADIUS_BUTTON);
    let base = if on { base.fill(p.bubble.c()) } else { base.hover_fill(p.sunken.c()) };
    let line = base
        .child(icon(glyph, 17.0, p.side_ink2.c()))
        .child(label(name, style, p.ink.c()).grow(1.0))
        .children(dot.then(|| el().size(7.0, 7.0).radius(tokens::RADIUS_PILL).fill(p.signal.c())));
    link(line, route).key(format!("settings-{name}"))
}

fn project_tab(s: &State, p: &Palette, id: &str, (name, glyph, route): Section) -> El {
    let route = route(id.to_owned());
    let plugins = matches!(route, Route::Plugins(..));
    let expired = plugins
        && s.data.project.as_ref().is_some_and(|project| {
            project.mcp.iter().any(|connection| connection.status == McpConnectionStatus::Expired)
        });
    // Each part of Plugins has a route of its own, and so has each page of Advanced.
    let on = s.route == route
        || (plugins && matches!(s.route, Route::Plugins(..)))
        || (matches!(route, Route::ProjectAdvanced(_)) && is_advanced(&s.route));
    tab(p, name, glyph, route, on, expired)
}

/// The scrim, and the window on it: its title, the list at the left and the page.
fn sheet(p: &Palette, width: f32, height: f32, title: &str, name: &str, nav: El, page: El) -> El {
    let head = row()
        .w_full()
        .py(12.0)
        .pl(22.0)
        .pr(12.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(label(title, sans(tokens::TYPE_PROSE, 23.25, 600.0), p.ink.c()))
        .child(label(name, sans(14.0, 21.0, 400.0), p.ink3.c()).grow(1.0).shrink().min_w(0.0).truncate())
        .child(icon_button(p, &icons::CLOSE).help("Close").key("settings-close").on_press(close));
    let body = row()
        .w_full()
        .grow(1.0)
        .flex_basis(0.0)
        .min_h(0.0)
        .child(nav)
        .child(col().grow(1.0).flex_basis(0.0).min_w(0.0).h_full().child(page));
    let sheet = elevate(
        col()
            .w((width - 48.0).min(1040.0))
            .h((height - 48.0).min(760.0))
            .radius(tokens::RADIUS_WINDOW)
            .fill(p.sheet.c())
            .clip_rounded(20.0),
        p.e2,
    )
    .child(head)
    .child(body)
    .key("settings-window")
    .modal(true, close);
    let scrim = col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).fill(p.scrim.c());
    scrim.center().child(sheet)
}

/// The list at the left of a window.
fn nav(p: &Palette, tabs: impl IntoIterator<Item = El>) -> El {
    col()
        .w(224.0)
        .h_full()
        .padding(12.0)
        .gap(1.0)
        .border_sides([0.0, 1.0, 0.0, 0.0], p.line.c())
        .border_layout()
        .children(tabs)
}

/* ---------- the account's settings ---------- */

/// What Search finds: a setting's name, other words that people type for it, and its page.
type Entry = (&'static str, &'static str, Route);

/// Each setting by its name, and by the names it had before.
const INDEX: [Entry; 33] = [
    ("Appearance", "theme dark light system mode color", Route::General),
    ("How much of the work shows", "detail thinking steps verbose chats", Route::General),
    ("Suggest the next message", "suggestions chats", Route::General),
    ("Updates", "version mac app this device restart", Route::General),
    ("This deployment", "version server update upgrade cloudflare new", Route::General),
    ("About you", "instructions rules role custom", Route::Preferences),
    ("How agents answer", "response style tone concise formal", Route::Preferences),
    ("Memory", "remember forget facts topics", Route::Memory),
    ("Model accounts", "credentials claude chatgpt openrouter antigravity api key subscription", Route::Models),
    ("Model list", "default order picker", Route::Models),
    ("Fast decisions", "system one small model routing report", Route::Models),
    ("How long agents think", "effort thinking reasoning", Route::Models),
    ("GitHub", "integrations repositories pull requests", Route::Tools),
    ("Linear", "integrations issues", Route::Tools),
    ("Cloudflare", "integrations deploys", Route::Tools),
    ("Run commands", "agent controls permissions bash allow ask", Route::Tools),
    ("Change files", "agent controls permissions edit", Route::Tools),
    ("Search the web and read pages", "agent controls permissions browse", Route::Tools),
    ("Keyboard shortcuts", "keys hotkeys commands", Route::Shortcuts),
    ("Name and email", "profile", Route::Account),
    ("Deployments", "switch server account add another sign in", Route::Account),
    ("Signed in on", "devices sign out token cli sessions", Route::Account),
    ("Passkeys", "touch id face id sign-in security", Route::Account),
    ("Connection details", "server address url token cloudflare access this device", Route::Account),
    ("What is left on each plan", "limits subscription balance credits", Route::Usage),
    ("Tokens and cost", "spend price money days projects models", Route::Usage),
    ("Cloudflare cost", "bill spend", Route::Usage),
    ("People", "members invite admin", Route::Team),
    ("Organization keys", "shared projects api key", Route::Team),
    ("Monthly limit", "budget cost spend shared projects", Route::Team),
    ("Cost this month", "spend usage shared projects", Route::Team),
    ("Sign-in methods", "google github oauth email links addresses", Route::Team),
    ("Sign in with browser", "log in server", Route::Account),
];

/// The page in the list that `route` belongs to.
fn page_name(route: &Route) -> &'static str {
    match route {
        Route::Preferences | Route::Memory => "Preferences",
        Route::Models => "Models",
        Route::Tools => "Tools",
        Route::Shortcuts => "Keyboard shortcuts",
        Route::Account => "Account",
        Route::Usage => "Usage",
        Route::Team => "Team",
        _ => "General",
    }
}

/// Every word typed must be in the name, the other words or the page's name.
fn search(text: &str, admin: bool) -> Vec<&'static Entry> {
    static ENTRIES: [Entry; INDEX.len()] = INDEX;
    let typed = text.to_lowercase();
    ENTRIES
        .iter()
        .filter(|(name, words, route)| {
            let all = format!("{name} {words} {}", page_name(route)).to_lowercase();
            (admin || *route != Route::Team) && typed.split_whitespace().all(|word| all.contains(word))
        })
        .collect()
}

fn admin(s: &State) -> bool {
    s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin)
}

fn open_result(s: &mut State, route: Route) {
    s.settings_query = rune::TextEdit::default();
    crate::app::navigate(s, route);
}

fn search_field(s: &State, p: &Palette) -> El {
    let field = text_input(&s.settings_query, sans(14.0, 21.0, 400.0))
        .key("settings-search")
        .label("Search settings")
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .placeholder("Search", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.settings_query)
        // Enter opens the first result.
        .on_submit(|s: &mut State, _| {
            if s.settings_query.text.trim().is_empty() {
                return;
            }
            if let Some((_, _, route)) = search(&s.settings_query.text, admin(s)).first() {
                open_result(s, route.clone());
            }
        });
    row()
        .w_full()
        .h(34.0)
        .mb(8.0)
        .px(10.0)
        .gap(8.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(icon(&icons::SEARCH, 16.0, p.ink3.c()))
        .child(field)
}

fn results(s: &State, p: &Palette) -> Vec<El> {
    let found = search(&s.settings_query.text, admin(s));
    if found.is_empty() {
        return vec![label("No setting has that name.", sans(13.0, 19.5, 400.0), p.ink3.c()).wrap().padding(10.0)];
    }
    found
        .into_iter()
        .map(|(name, _, route)| {
            col()
                .w_full()
                .py(6.0)
                .px(10.0)
                .radius(tokens::RADIUS_BUTTON)
                .hover_fill(p.sunken.c())
                .child(label(*name, UI, p.ink.c()).truncate())
                .child(label(page_name(route), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
                .key(format!("found-{name}"))
                .on_press(move |s: &mut State| open_result(s, route.clone()))
        })
        .collect()
}

fn account_nav(s: &State, p: &Palette) -> El {
    if !s.settings_query.text.trim().is_empty() {
        let list = col()
            .key("settings-results")
            .w_full()
            .grow(1.0)
            .flex_basis(0.0)
            .min_h(0.0)
            .scroll(rune::ScrollSpec { stick_bottom: false })
            .child(col().w_full().gap(1.0).children(results(s, p)));
        return nav(p, [search_field(s, p), list]);
    }
    let here = page_name(&s.route);
    let tab = |name: &'static str, glyph: &'static Icon, route: Route, dot: bool| {
        tab(p, name, glyph, route, name == here, dot)
    };
    let rule = el().w_full().h(1.0).my(8.0).fill(p.line.c());
    let mut tabs = vec![
        search_field(s, p),
        tab("General", &icons::TUNING, Route::General, false),
        tab("Preferences", &icons::THREADS, Route::Preferences, s.data.pending_memory > 0),
        tab("Models", &icons::LAYERS, Route::Models, sidebar::renewals(s) > 0),
        tab("Tools", &icons::BLOCKS, Route::Tools, false),
        tab("Keyboard shortcuts", &icons::KEYBOARD, Route::Shortcuts, false),
        rule,
        tab("Account", &icons::PERSON, Route::Account, false),
        tab("Usage", &icons::CHART, Route::Usage, false),
    ];
    if admin(s) {
        tabs.push(tab("Team", &icons::PEOPLE, Route::Team, false));
    }
    nav(p, tabs)
}

/// `.st-back`: a page of a page, with the way back above it.
fn below(p: &Palette, name: &str, route: Route, page: El) -> El {
    let back = row().gap(6.0).items_center().child(icon(&icons::BACK, 15.0, p.ink3.c())).child(label(
        name,
        sans(13.0, 19.5, 500.0),
        p.ink3.c(),
    ));
    col()
        .w_full()
        .h_full()
        .child(row().w_full().pt(16.0).px(28.0).child(link(back, route).key("settings-back")))
        .child(col().w_full().grow(1.0).flex_basis(0.0).min_h(0.0).child(page))
}

fn account_view(s: &State, p: &Palette, width: f32, height: f32) -> El {
    let page = match &s.route {
        Route::Preferences => preferences::view(s, p),
        Route::Memory => below(p, "Preferences", Route::Preferences, memory::view(s, p)),
        Route::Models => models::view(s, p),
        Route::Tools => tools::view(s, p),
        Route::Shortcuts => shortcuts::view(p),
        Route::Account => account::view(s, p),
        Route::Usage => usage::view(s, p),
        Route::Team => team::view(s, p),
        _ => app_general::view(s, p),
    };
    let window = sheet(p, width, height, "Settings", "", account_nav(s, p), page);
    with_service(s, p, height, window)
}

/// A window, and over it the dialog of the service that is being connected.
fn with_service(s: &State, p: &Palette, height: f32, window: El) -> El {
    match integrations::view(s, p, height) {
        Some(dialog) => col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).child(window).child(dialog),
        None => window,
    }
}

/// `width` and `height` are the app window's.
pub fn view(s: &State, p: &Palette, width: f32, height: f32) -> Option<El> {
    if s.route.is_account() {
        return Some(account_view(s, p, width, height));
    }
    let id = s.route.project_id().filter(|_| s.route.is_window())?;
    let section = match &s.route {
        Route::ProjectMemory(_) => memory::project_view(s, p),
        Route::Environment(_) => environment::view(s, p),
        Route::ProjectControls(_) => controls::view(s, p),
        Route::ReviewAgents(_) => reviews::view(s, p),
        Route::Deploys(_) => deploys::view(s, p),
        Route::Automations(id) => automations::view(s, p, id),
        Route::Plugins(id, part) => plugins::view(s, p, id.as_deref(), *part),
        Route::ProjectAdvanced(id) => advanced(p, id),
        _ => general::view(s, p),
    };
    let section = if is_advanced(&s.route) {
        below(p, "Advanced", Route::ProjectAdvanced(id.to_owned()), section)
    } else {
        section
    };
    let name = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or_default();
    let tabs = SECTIONS.map(|section| project_tab(s, p, id, section));
    let window = sheet(p, width, height, "Project settings", name, nav(p, tabs), section);
    Some(with_service(s, p, height, window))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_knows_old_names_and_hides_the_team_page() {
        let names = |text: &str, admin: bool| search(text, admin).iter().map(|entry| entry.0).collect::<Vec<_>>();
        assert_eq!(names("credentials", false), ["Model accounts"]);
        assert_eq!(names("touch id", false), ["Passkeys"]);
        assert_eq!(names("invite", true), ["People"]);
        assert!(names("invite", false).is_empty());
    }
}
