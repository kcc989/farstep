//! Farstep for Mac: a native Rune client for the Farstep Api Worker.
//!
//! The web app (packages/web) is the reference design. This app reads the same
//! design tokens and speaks the same Effect RPC contract, both generated into
//! `src/generated` from the TypeScript sources by `scripts/native-gen.ts`.

mod account;
mod ages;
mod app;
mod attempts;
mod audio;
mod auto_notice;
mod backups;
mod beside;
mod browser;
mod cache;
mod card;
mod changes;
mod code;
mod config;
mod connect;
mod context;
mod cost;
mod cron;
mod customize;
mod deployments;
mod doc_text;
mod dock;
mod document;
mod drafts;
mod edits;
mod entries;
mod environment;
mod explain;
mod export;
mod files;
mod find;
mod first;
mod folder_sandbox;
mod folder_tools;
mod folders;
mod forms;
mod generated;
mod in_force;
mod inbox;
mod inspector;
mod integrations;
mod issues;
mod keys;
mod layer;
mod mcp_app;
mod mcp_input;
mod memory;
mod menu;
mod merging;
mod model_menu;
mod models;
mod notices;
mod once;
mod page;
mod pictures;
mod place;
mod plugins;
mod preview;
mod principles;
mod projects;
mod pulls;
mod replies;
mod repos;
mod reveal;
mod review;
mod reviews;
mod rpc;
mod screen;
mod secrets;
mod select;
mod sending;
mod side_chat;
mod sizes;
mod slash;
mod tasks;
mod theme;
mod thread_menu;
mod thread_window;
mod trail;
mod transcripts;
mod ui;
mod update;
mod version;
mod web;
mod web_view;
mod window;
mod workflows;
mod workspace_browser;

use app::{Link, Route, State};
use generated::contract::DiffScope;
use generated::tokens;
use plugins::Part;
use rune::{App, AppSpec, MenuItem, Tx};

/// Figtree and Geist Mono, as the web app loads them (sans serif only).
const FONTS: &[&[u8]] = &[
    include_bytes!("../assets/fonts/Figtree-Regular.ttf"),
    include_bytes!("../assets/fonts/Figtree-Medium.ttf"),
    include_bytes!("../assets/fonts/Figtree-SemiBold.ttf"),
    include_bytes!("../assets/fonts/Figtree-Italic.ttf"),
    include_bytes!("../assets/fonts/Figtree-SemiBoldItalic.ttf"),
    include_bytes!("../assets/fonts/GeistMono-Regular.ttf"),
    include_bytes!("../assets/fonts/GeistMono-Medium.ttf"),
];

/// Opens `route` with its data, fetched from the Api before the first frame.
fn open(s: &mut State, route: Route) {
    app::open_now(s, route);
    edits::load_now(s, &app::client());
}

/// Opens a section of the project's settings over the project chat.
fn open_window(s: &mut State, route: Route) {
    open(s, Route::Project("proj_farstep".into()));
    window::make_way(s, &route);
    open(s, route);
}

/// Opens a page of the account's settings over Home.
fn open_settings(s: &mut State, route: Route) {
    open(s, Route::Home);
    window::make_way(s, &route);
    open(s, route);
}

/// A named state the headless renderer can open (`--scene`).
type Scene = (&'static str, fn(&mut State));

/// Headless scenes, one per main screen, for `--snap` and the parity check
/// (`native/mac/parity/run.sh`). Each loads the dev Api's sample project.
const SCENES: &[Scene] = &[
    ("home", |s| open(s, Route::Home)),
    // No deployment is signed in on this Mac.
    ("signed-out", |s| {
        s.data = app::load(&rpc::Client::new(config::api_url(), None), &Route::Home, false);
        s.route = Route::Home;
        s.device_notice = Some("Signed out. Sign in with your browser, or paste a token.".into());
    }),
    ("chat", |s| open(s, Route::Project("proj_farstep".into()))),
    ("sidebar-hidden", |s| {
        open(s, Route::Project("proj_farstep".into()));
        s.sidebar_hidden = true;
    }),
    // What needs the person, of all projects.
    ("inbox", |s| open(s, Route::Inbox)),
    // The project chat with the question of one of its threads.
    ("chat-asked", |s| open(s, Route::Project("proj_notes".into()))),
    ("projects", |s| open(s, Route::Projects)),
    ("new-project", |s| {
        open(s, Route::Projects);
        projects::fresh(s);
    }),
    // The same dialog with new code in Farstep.
    ("new-project-code", |s| {
        open(s, Route::Projects);
        projects::fresh(s);
        if let Some(form) = projects::form(s) {
            form.name = rune::TextEdit::new("Harbor site");
            form.toggle_code();
        }
    }),
    // The dialog behind "Icon and color" in a project's menu.
    ("look", |s| {
        open(s, Route::Home);
        s.layer = Some(layer::Layer::Look("proj_farstep".into()));
    }),
    ("memory", |s| open_settings(s, Route::Memory)),
    ("app-general", |s| open_settings(s, Route::General)),
    // A change that Farstep stores, a reviewer's own thread, and a finding that is open.
    ("change", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_csv".into()));
        pulls::show_now(s, &app::client());
    }),
    // One pull request with an earlier one, and one thread with changes to two repositories.
    ("pull-request", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        pulls::show_now(s, &app::client());
    }),
    ("pull-requests", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_two".into()));
        pulls::show_now(s, &app::client());
    }),
    // Three attempts at one task, of which the owner keeps one.
    ("attempts", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_search_1".into()));
        s.attempts.on = true;
    }),
    // What a session told its model, what fills its context, and its model calls.
    ("inspector", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        inspector::show_now(s, &app::client());
    }),
    ("inspector-chat", |s| {
        open(s, Route::Project("chat_safari".into()));
        inspector::show_now(s, &app::client());
    }),
    // The diff of that change, and what changed since the last message.
    ("review", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_csv".into()));
        review::show_now(s, &app::client(), DiffScope::All);
    }),
    ("review-turn", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_csv".into()));
        review::show_now(s, &app::client(), DiffScope::Turn);
    }),
    // The browser of a thread's workspace, with the sample page.
    ("browser", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_csv".into()));
        workspace_browser::show_now(s, &app::client());
    }),
    ("side-chat", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        side_chat::show_now(s, &app::client(), "Why did it change Export.ts?");
    }),
    ("verifier", |s| open(s, Route::Thread("proj_farstep".into(), "thr_verifier".into()))),
    ("reviewer", |s| open(s, Route::Thread("proj_farstep".into(), "thr_reviewer".into()))),
    // The page that explains a change, beside the chat of the thread that made both.
    ("explanation", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        page::show_now(s, &app::client(), "explain-safari-export", None);
    }),
    ("finding-open", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        pulls::show_now(s, &app::client());
        s.reviews.expanded =
            s.data.reviews.first().and_then(|review| Some((review.id.clone(), review.findings.first()?.id.clone())));
        s.reviews.unfolded = s.data.reviews.iter().map(|review| review.id.clone()).collect();
    }),
    // A change that failed a scenario, with that scenario open.
    ("proof-open", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_csv".into()));
        pulls::show_now(s, &app::client());
        s.reviews.expanded = s
            .data
            .reviews
            .iter()
            .find_map(|review| Some((review.id.clone(), reviews::proof_of(review).first()?.id.clone())));
    }),
    ("general", |s| open_window(s, Route::ProjectSettings("proj_farstep".into()))),
    ("project-memory", |s| open_window(s, Route::ProjectMemory("proj_farstep".into()))),
    ("environment", |s| open_window(s, Route::Environment("proj_farstep".into()))),
    ("plugins", |s| open(s, Route::Plugins(None, Part::Connections))),
    ("plugins-skills", |s| open(s, Route::Plugins(None, Part::Skills))),
    ("plugins-hooks", |s| open(s, Route::Plugins(None, Part::Plugins))),
    ("project-plugins", |s| open_window(s, Route::Plugins(Some("proj_farstep".into()), Part::Connections))),
    ("project-skills", |s| open_window(s, Route::Plugins(Some("proj_farstep".into()), Part::Skills))),
    ("project-changes", |s| {
        open_window(s, Route::Plugins(Some("proj_farstep".into()), Part::Changes));
        edits::toggle_lines(s, "edt_rule");
    }),
    ("approval", |s| open(s, Route::Thread("proj_farstep".into(), "thr_perm".into()))),
    // A message to another project waits for a yes, and the switch for such messages.
    ("project-ask", |s| open(s, Route::Project("proj_server".into()))),
    ("project-messages", |s| open(s, Route::ProjectSettings("proj_server".into()))),
    // The model's account is signed out.
    ("signed-out-model", |s| open(s, Route::Thread("proj_farstep".into(), "thr_auth".into()))),
    ("question", |s| open(s, Route::Thread("proj_farstep".into(), "thr_ask".into()))),
    ("key-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_key".into()))),
    ("plan", |s| open(s, Route::Thread("proj_farstep".into(), "thr_plan".into()))),
    ("merge-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_land".into()))),
    ("network-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_network".into()))),
    // The dev Api has these two with FARSTEP_DEV_EXTENSION=1.
    ("page-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_page".into()))),
    ("extension-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_extension".into()))),
    ("tool-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_tool".into()))),
    ("setup-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_setup".into()))),
    ("comment-ask", |s| open(s, Route::Thread("proj_farstep".into(), "thr_comment".into()))),
    ("models", |s| open_settings(s, Route::Models)),
    ("usage", |s| open_settings(s, Route::Usage)),
    ("shortcuts", |s| open_settings(s, Route::Shortcuts)),
    // A connect link that waits for a yes.
    ("connect-link", |s| {
        open(s, Route::Home);
        app::ask_connect(s, "farstep://connect?api=http://127.0.0.1:8788&web=http://localhost:5174&token=two");
    }),
    ("preferences", |s| open_settings(s, Route::Preferences)),
    ("tools", |s| open_settings(s, Route::Tools)),
    ("account", |s| open_settings(s, Route::Account)),
    ("team", |s| open_settings(s, Route::Team)),
    // The project chat with its Context tab, and with a file open in it.
    ("context", |s| {
        open(s, Route::Project("proj_farstep".into()));
        context::show_now(s, &app::client(), None);
    }),
    // The project chat with its Issues tab, and with an issue open in it.
    ("issues", |s| {
        open(s, Route::Project("proj_farstep".into()));
        issues::show_now(s, &app::client(), None);
    }),
    ("issue-open", |s| {
        open(s, Route::Project("proj_farstep".into()));
        issues::show_now(s, &app::client(), Some("iss_dark"));
    }),
    // The project chat with its Workflows tab: a run that works, and one that is done.
    ("workflows", |s| {
        open(s, Route::Project("proj_farstep".into()));
        workflows::show_now(s, &app::client(), None);
    }),
    ("workflow-done", |s| {
        open(s, Route::Project("proj_farstep".into()));
        workflows::show_now(s, &app::client(), Some(("wfr_before", "release-notes")));
    }),
    // The project chat with a page of an agent in the side panel.
    ("page", |s| {
        open(s, Route::Project("proj_farstep".into()));
        page::show_now(s, &app::client(), "release", None);
    }),
    // The same page after its own code failed.
    ("page-fault", |s| {
        open(s, Route::Project("proj_farstep".into()));
        page::show_now(s, &app::client(), "release", Some("Uncaught ReferenceError: rows is not defined (line 42)"));
    }),
    // Words that Find looks for in a chat.
    ("find", |s| {
        open(s, Route::Project("proj_farstep".into()));
        find::show_now(s, "retry");
    }),
    // A document beside the thread that wrote it: its text, and the field that edits it.
    ("document", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        page::show_now(s, &app::client(), "sync-plan", None);
    }),
    // The same document in full screen.
    ("document-full", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        page::show_now(s, &app::client(), "sync-plan", None);
        s.page.full = true;
    }),
    ("document-tab", |s| {
        open(s, Route::Project("proj_farstep".into()));
        page::show_now(s, &app::client(), "sync-plan", None);
    }),
    // A screen of an extension as a tab, for a file of the project and for a file of a message. The dev
    // Api has it with FARSTEP_DEV_EXTENSION=1. No web view runs headless, so its place is empty.
    ("screen", |s| {
        open(s, Route::Project("proj_farstep".into()));
        let first = screen::tabs(s).next().map(screen::tab_id);
        if let Some(id) = first {
            page::show(s, id);
        }
        screen::show_now(s, &app::client());
    }),
    ("screen-file", |s| {
        open(s, Route::Project("proj_farstep".into()));
        context::show_now(s, &app::client(), Some("assets/models/crate.glb"));
        screen::show_now(s, &app::client());
    }),
    ("screen-preview", |s| {
        open(s, Route::Project("proj_farstep".into()));
        let file = generated::contract::Attachment {
            path: "assets/models/crate.glb".into(),
            name: "crate.glb".into(),
            content_type: "application/octet-stream".into(),
            size: generated::num::Num(3000.0),
        };
        preview::open(s, file, None);
        screen::show_now(s, &app::client());
    }),
    ("context-file", |s| {
        open(s, Route::Project("proj_farstep".into()));
        context::show_now(s, &app::client(), Some("design/farstep-design-v2.md"));
    }),
    ("thread", |s| open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()))),
    ("held", |s| open(s, Route::Thread("proj_farstep".into(), "thr_place_wait".into()))),
    // A thread in the middle of a long turn, with a task list and an open pull request.
    ("working", |s| open(s, Route::Thread("proj_farstep".into(), "thr_kill".into()))),
    // Two subagents, with their steps open, and the list of what runs in the background.
    ("subagents", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_subagents".into()));
        s.open_steps.extend(["h2", "step-h2", "step-h6"].map(str::to_owned));
        s.background_open = true;
    }),
    // A thread that restarted and then failed, with the technical text open.
    ("fault", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_fault".into()));
        s.open_steps.insert("fault-f10".into());
    }),
    // A thread and a project that somebody deleted.
    ("gone", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_none".into()));
        s.link = Link::Gone;
    }),
    ("gone-project", |s| open(s, Route::Project("proj_none".into()))),
    // A thread that a usage limit stopped: it goes on by itself.
    ("deploy-wait", |s| open(s, Route::Thread("proj_farstep".into(), "thr_deploy_wait".into()))),
    ("limit", |s| open(s, Route::Thread("proj_farstep".into(), "thr_limit".into()))),
    // A standalone chat that searched the web, closed and with its steps open.
    ("conversation", |s| open(s, Route::Project("chat_safari".into()))),
    // The project chat with its usage panel open.
    ("usage-panel", |s| {
        open(s, Route::Project("proj_farstep".into()));
        s.usage_open = true;
    }),
    // The project chat while the microphone records, with a meter of sample levels.
    ("voice", |s| {
        open(s, Route::Project("proj_farstep".into()));
        let levels = (0..60).map(|bar| 0.12 + 0.5 * ((bar as f32 * 0.7).sin().abs() * (bar as f32 * 0.13).cos().abs()));
        s.voice = app::Voice::Recording(audio::Recording::silent(), levels.collect(), f64::MAX);
    }),
    // The sidebar and General while a new build of the app is ready.
    ("update", |s| {
        version::show_now(&app::client());
        open(s, Route::General);
        update::pretend(s);
    }),
    // The sidebar and General while the deployment can be updated.
    ("deployment-update", |s| {
        version::show_now(&app::client());
        open(s, Route::General);
    }),
    // General with backups. The dev Api has some.
    ("backups", |s| {
        backups::show_now();
        open_settings(s, Route::General);
    }),
    ("conversation-steps", |s| {
        open(s, Route::Project("chat_safari".into()));
        s.open_steps.extend(["cs2", "step-cs2"].map(String::from));
        app::ask_favicons(s, true);
    }),
    // A chat whose answer carries a card: a forecast, a scoreboard, a map.
    ("card-weather", |s| open(s, Route::Project("chat_weather".into()))),
    ("card-scores", |s| open(s, Route::Project("chat_scores".into()))),
    ("card-map", |s| open(s, Route::Project("chat_map".into()))),
    // A thread with an MCP App. No web view runs headless, so the place of its page is empty.
    ("mcp-app", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_mcp".into()));
        mcp_app::load_now(s);
    }),
    // The same App wants to send a message to the agent.
    ("mcp-app-message", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_mcp".into()));
        mcp_app::ask_now(s, "Plan the week for WEB-12, WEB-13 and WEB-14.");
    }),
    // A chat that asks for a folder on this Mac, one that has it in its message box, and a thread in it.
    ("folder-ask", |s| {
        open(s, Route::Home);
        s.layer = Some(layer::Layer::Folder(Box::new(folders::sample())));
    }),
    ("folder-home", |s| {
        open(s, Route::Home);
        s.set_draft("Put these photos in a folder for each year".into());
        s.folder = Some((Route::Home, folders::sample()));
    }),
    ("folder-thread", |s| {
        folders::start_sample();
        open(s, Route::Thread("proj_farstep".into(), "thr_folder".into()));
    }),
    // The thread with its steps block open, and one row of each kind open in it.
    ("steps", |s| {
        open(s, Route::Thread("proj_farstep".into(), "thr_safari".into()));
        s.open_steps.extend(["s2", "group-s3", "step-s3", "step-s4w", "step-s4y", "step-s5"].map(String::from));
        app::ask_favicons(s, true);
    }),
];

/// `farstep-mac --probe <api-url> [token]` lists the projects over RPC and exits: a check of
/// the Rust side of the contract against a running Api (`bun scripts/dev-api.ts`).
fn probe(url: &str, token: Option<String>) -> std::process::ExitCode {
    let client = rpc::Client::new(url, token);
    match client.call::<generated::contract::ListProjects>(&()) {
        Ok(projects) => {
            for project in projects {
                println!("{}\t{}", project.id, project.name);
            }
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("probe failed: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}

/// The fonts, the frame, the keys and the menus that all windows of the app have.
fn with_look(spec: AppSpec<State>) -> App<State> {
    App::new(AppSpec {
        fonts: FONTS,
        families: (tokens::FONT_SANS, tokens::FONT_MONO),
        on_key: Some(keys::rest),
        ..spec
    })
    // The window's buttons stand in the middle of the sidebar's top row (`TOP_ROW`).
    .chrome(rune::Chrome { traffic_lights: Some((18.0, 15.0)), ..rune::Chrome::DEFAULT })
    // The weight the web app draws: macOS smoothing makes light text on dark look bold.
    .font_smoothing(rune::FontSmoothing::Off)
    .on_key_capture(keys::first)
    // No menu of the system: the app draws each one, also those that Rune opens on a text.
    .in_window_popup_menus(true)
    .on_popup_menu(menu::opened)
    .on_focus(app::focused)
    .on_file_drag(|s: &mut State, near, _| beside::files_near(s, near))
}

/// A row of the Edit menu, for the side that has the keys. The key goes to `keys.rs` first.
fn in_edit_menu(name: &str, key: &str, act: fn(&mut State, &mut Tx)) -> MenuItem<State> {
    let item = MenuItem::with_action(name, move |s: &mut State, tx: &mut Tx| {
        let right = beside::keys_side(s);
        beside::on_side(s, right, |s| act(s, tx));
    });
    item.menu("Edit").key_equivalent(key.parse().expect("a key")).keys_first()
}

fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if let Some(index) = args.iter().position(|arg| arg == "--probe") {
        let url = args.get(index + 1).map(String::as_str).unwrap_or("http://localhost:8787");
        return probe(url, args.get(index + 2).cloned());
    }
    if args.get(1).is_some_and(|flag| flag == "--try-install") {
        return if update::try_install() { std::process::ExitCode::SUCCESS } else { std::process::ExitCode::FAILURE };
    }
    // The app itself starts this, behind the wall of a folder.
    if args.get(1).is_some_and(|flag| flag == "--in-folder") {
        folder_tools::main();
        return std::process::ExitCode::SUCCESS;
    }
    #[cfg(target_os = "macos")]
    if args.get(1).is_some_and(|flag| flag == "--try-app") {
        if !folder_sandbox::try_out() {
            return std::process::ExitCode::FAILURE;
        }
        mcp_app::try_app();
        return std::process::ExitCode::FAILURE;
    }
    #[cfg(target_os = "macos")]
    if args.get(1).is_some_and(|flag| flag == "--try-page") {
        page::try_page();
        return std::process::ExitCode::FAILURE;
    }
    if let [_, flag, zip, build] = args.as_slice()
        && flag == "--try-update"
    {
        return if update::try_update(zip, build) {
            std::process::ExitCode::SUCCESS
        } else {
            std::process::ExitCode::FAILURE
        };
    }
    let app = with_look(AppSpec {
        scenes: SCENES,
        setup: Some(app::setup),
        poll: Some(app::poll),
        ..AppSpec::new("Farstep", (1280.0, 820.0), State::default, ui::view)
    })
    .on_open_url(app::open_url)
    .on_placement(update::moved)
    .menu_item(MenuItem::new("Check for Updates…", |s: &mut State, _| {
        beside::go(s, Route::General);
        version::look(s);
    }))
    .menu_item(in_edit_menu("Find…", "cmd+f", find::open))
    .menu_item(in_edit_menu("Find Next", "cmd+g", |s, tx| find::step(s, tx, false)))
    .menu_item(in_edit_menu("Find Previous", "cmd+shift+g", |s, tx| find::step(s, tx, true)))
    .on_quit(|s: &mut State, _| {
        drafts::save(s);
        cache::save();
        transcripts::keep_all(s);
        folders::end_processes();
        update::on_quit(s);
    });
    // While its windows are closed the app stays in the Dock, so that it can still notify.
    let app = app.keep_running();
    notices::listen(app.handle());
    dock::follow(app.handle());
    match update::first_place() {
        Some(place) => app.window_placement(place),
        None => app,
    }
    .run();
    std::process::ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use crate::generated::contract::{ApiFailure, Project};

    #[test]
    fn decodes_the_wire_shapes_of_the_contract() {
        let project: Project = serde_json::from_str(
            r#"{"id":"proj_1","name":"Farstep","instructions":"","repositories":[],"environmentId":null,
                "model":null,"orchestratorId":"thr_1","mcp":[],"createdAt":1797615797161}"#,
        )
        .unwrap();
        assert_eq!(project.created_at.0, 1797615797161.0);

        let link =
            crate::app::parse_connect("farstep://connect?api=https%3A%2F%2Fapi.example.com%2F&web=http%3A%2F%2Fevil.example&token=t%2B1&accessId=a")
                .unwrap();
        assert_eq!(
            (link.api.as_str(), link.web, link.token.as_deref(), link.access_secret),
            ("https://api.example.com", None, Some("t+1"), None)
        );
        assert!(crate::app::parse_connect("farstep://connect?api=http%3A%2F%2Fevil.example").is_none());

        let failure: ApiFailure = serde_json::from_str(r#"{"_tag":"NotFound","what":"project","id":"x"}"#).unwrap();
        assert!(matches!(failure, ApiFailure::NotFound { .. }));
    }
}
