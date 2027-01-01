//! The app's state: where the owner is, and what the Api last said.
//!
//! Like the web app, the client holds no source of truth. `Data` is a cache of
//! RPC answers for the screen on show, refreshed from the Api.

use crate::generated::contract::{CredentialStatus, RefreshCard, TranscribeSpeech, TranscribeSpeechPayload};
use crate::models::{Offer, offer_for};
use crate::plugins::Part;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use rune::Waker;

use crate::beside::on_side;
use crate::files::Staged;

use crate::generated::contract::{
    AnswerApproval, AnswerApprovalPayload, EntryApprovalDoneDecision, EntryMessageDirection,
};
use crate::generated::contract::{ApiFailure, GetMe, NoteTimeZone, NoteTimeZonePayload, Repository, ThreadKind};
use crate::generated::contract::{
    Attachment, ResolveThread, ResolveThreadPayload, ResumeThread, ResumeThreadPayload, ThreadState,
};
use crate::generated::contract::{
    CheckSummary, Credential, Entry, GetProject, GetProjectPayload, ListCredentials, ListMemory, ListMemoryPayload,
    ListPendingMemory, ListProjects, ListPullRequestChecks, ListPullRequestChecksPayload, MemoryFile, ModelChoice,
    PendingMemory, Project, ProjectKind, Provider, PullRequestCheck, ResolvePendingMemory, ResolvePendingMemoryPayload,
    SendMessage, SendMessagePayload, ThreadEvent, ThreadEventBeatPart, ThreadEventBeatReplay, ThreadSummary,
    WatchThread, WatchThreadPayload, WatchThreadPayloadPart,
};
use crate::generated::contract::{ControlsPatch, ControlsScope, Effort, SetControls, SetControlsPayload};
use crate::generated::contract::{
    ControlsView, ForkThread, ForkThreadPayload, GetControls, GetControlsPayload, RewindThread, RewindThreadPayload,
    SetThreadModel, SetThreadModelPayload,
};
use crate::generated::contract::{
    DeleteThread, DeleteThreadPayload, RenameThread, RenameThreadPayload, StarThread, StarThreadPayload,
};
use crate::generated::contract::{
    DeploymentSecret, Environment, ListCustomizations, ListDeploymentSecrets, ListEnvironments, ListMcpConnections,
    McpConnection, ProjectCustomization, UpdateProject, UpdateProjectPayload,
};
use crate::generated::contract::{EmptyPayload, ListModelEfforts, ModelEfforts, ModelSettings, ProviderModels};
use crate::generated::contract::{GetPreferences, Preferences, ResponseStyle, SavePreferences, SavePreferencesPayload};
use crate::generated::contract::{
    GetThreadShare, GetThreadSharePayload, ShareThread, ShareThreadPayload, StopThread, StopThreadPayload, ThreadShare,
    UnshareThread, UnshareThreadPayload, WarmThread, WarmThreadPayload,
};
use crate::generated::contract::{GitHubStatus, LinearStatus};
use crate::generated::contract::{ListPlanUsage, ListPlanUsagePayload, ListUsage, PlanUsage, UsageRow};
use crate::generated::contract::{RemoveWaiting, RemoveWaitingPayload, SendNow, SendNowPayload};
use crate::generated::num::Num;
use crate::replies::Answering;
use crate::rpc::{Client, RpcError};
use std::collections::BTreeMap;

/// The screens, after the web app's routes.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// `/`: a new chat with no project.
    Home,
    /// `/projects`: the project list.
    Projects,
    /// `/inbox`: what needs the person, of all projects.
    Inbox,
    /// `/p/:projectId`: the project chat.
    Project(String),
    /// `/p/:projectId/t/:threadId`: one worker thread.
    Thread(String, String),
    /// `/settings/general`: how Farstep looks and works on this Mac.
    General,
    /// `/settings/memory`: general memory and changes waiting for approval.
    Memory,
    /// `/settings/usage`: plan limits, then tokens and cost by day, project and model.
    Usage,
    /// `/settings/shortcuts`: what the keys do.
    Shortcuts,
    /// `/settings/preferences`: what every agent should know about the owner.
    Preferences,
    /// `/p/:projectId/settings`: the project's name, instructions, repositories and model.
    ProjectSettings(String),
    /// `/p/:projectId/memory`: what the project's threads know.
    ProjectMemory(String),
    /// `/p/:projectId/environment`: the secrets of its containers.
    Environment(String),
    /// `/plugins/:tab` and `/p/:projectId/plugins/:tab`: MCP connections, skills, plugins and
    /// hooks, of the person on a page, or as one project uses them in its settings.
    Plugins(Option<String>, Part),
    /// `/settings/models`: the accounts that run agents, and the models the pickers offer.
    Models,
    /// `/settings/tools`: the services agents work in, and what agents may do.
    Tools,
    /// `/settings/account`: who the person is, their devices and how this app connects.
    Account,
    /// `/settings/team`: the people of this Farstep and the keys of shared projects.
    Team,
}

impl Route {
    pub fn project_id(&self) -> Option<&str> {
        match self {
            Route::Project(id)
            | Route::Thread(id, _)
            | Route::ProjectSettings(id)
            | Route::ProjectMemory(id)
            | Route::Environment(id)
            | Route::Plugins(Some(id), _) => Some(id),
            Route::Home
            | Route::Projects
            | Route::Inbox
            | Route::General
            | Route::Memory
            | Route::Plugins(None, _)
            | Route::Models
            | Route::Usage
            | Route::Shortcuts
            | Route::Tools
            | Route::Account
            | Route::Team
            | Route::Preferences => None,
        }
    }

    /// Settings, the account's or a project's: a window over the page (`window.rs`).
    pub fn is_window(&self) -> bool {
        self.is_account()
            || matches!(
                self,
                Route::ProjectSettings(_)
                    | Route::ProjectMemory(_)
                    | Route::Environment(_)
                    | Route::Plugins(Some(_), _)
            )
    }

    /// The account's settings.
    pub fn is_account(&self) -> bool {
        matches!(
            self,
            Route::General
                | Route::Preferences
                | Route::Memory
                | Route::Models
                | Route::Tools
                | Route::Shortcuts
                | Route::Account
                | Route::Usage
                | Route::Team
        )
    }
}

/// What the Api last answered for the screen on show.
#[derive(Debug, Default, Clone)]
pub struct Data {
    /// The Api was asked for all of it. Until then a list with nothing in it may still load.
    pub loaded: bool,
    /// A part of the form on show could not be read: it must not show as empty, and be saved so.
    pub unread: bool,
    pub projects: Vec<Project>,
    /// Whether `projects` could be read: `None` while it loads.
    pub projects_read: Option<bool>,
    /// The server does not take this Mac's sign-in, or there is none.
    pub denied: bool,
    pub project: Option<Project>,
    /// The server says that there is no such project or chat.
    pub project_gone: bool,
    /// The owner's name, for the greeting of a project with no threads yet.
    pub person: Option<String>,
    /// Their id: which reactions of a shared project are theirs.
    pub person_id: Option<String>,
    pub threads: Vec<ThreadSummary>,
    /// The checks of the project's open change requests.
    pub change_checks: Vec<CheckSummary>,
    /// What the review agents found in the project's changes.
    pub change_reviews: Vec<crate::generated::contract::Review>,
    /// The threads of every project, read when search opens. `None`: they still load.
    pub all_threads: Option<Vec<ThreadSummary>>,
    /// The merge rule, a grant, the queue and the last merges. `None`: not read.
    pub merges: Option<crate::generated::contract::Merges>,
    /// The transcript of the thread on show (the project chat on a project screen).
    pub entries: crate::entries::Entries,
    /// Which part of it is here.
    pub part: crate::place::Part,
    /// The title of the page that the agent writes now: the answer shows none of it.
    pub making: Option<String>,
    pub thread: Option<ThreadSummary>,
    pub credentials: Vec<Credential>,
    /// CI checks on the thread's pull request.
    pub checks: Vec<PullRequestCheck>,
    pub pending_memory: usize,
    /// Worker changes to general memory, on the Memory screen.
    pub pending: Vec<PendingMemory>,
    /// The project's memory files, on its General settings.
    pub project_memory: Vec<MemoryFile>,
    /// The project's environment, on its Environment settings.
    pub environment: Option<Environment>,
    pub deployment_secrets: Option<Vec<DeploymentSecret>>,
    /// The project's automations, on its General settings.
    pub automations: Option<crate::generated::contract::AutomationList>,
    /// Whether Farstep offers to draft the principles, and the thread that did.
    pub principles: Option<crate::generated::contract::Principles>,
    /// The tools on Allow since before auto mode checked calls.
    pub auto_notice: Option<crate::generated::contract::AutoNotice>,
    /// What the review agents found in the change of the thread on show.
    pub reviews: Vec<crate::generated::contract::Review>,
    /// The pages that explain the change of the thread on show.
    pub explanations: Vec<crate::generated::contract::Explanation>,
    /// The project's review agents, in its settings.
    pub review_agents: Vec<crate::generated::contract::ReviewAgent>,
    /// General memory files, on the Memory screen.
    pub general_memory: Vec<MemoryFile>,
    /// Every commit of the memory on show (general, or the project's), newest first.
    pub memory_activity: Vec<crate::generated::contract::MemoryVersion>,
    /// Whether the memory on show learns from threads (`None`: not known).
    pub memory_learning: Option<bool>,
    pub memory_files: usize,
    /// Skills, subagents, commands and settings, on Skills and plugins.
    pub customization: Option<ProjectCustomization>,
    /// The person's own MCP connections, on Plugins.
    pub connections: Option<Vec<McpConnection>>,
    /// The owner's changes to the model pickers (Settings > Models).
    pub model_settings: Option<ModelSettings>,
    /// The effort levels of each model; `None` until they are known.
    pub model_efforts: Option<Vec<ModelEfforts>>,
    /// The tool and permission controls that apply to the thread or chat on show.
    pub controls: Option<ControlsView>,
    /// Each plan's limits on the Usage screen; `None` while they load, or when they could not be read.
    pub plan_usage: Option<Vec<PlanUsage>>,
    /// Token and cost rows for the last `USAGE_DAYS` days; `None` like `plan_usage`.
    pub usage: Option<Vec<UsageRow>>,
    /// The owner's saved preferences, on the Preferences screen.
    pub preferences: Option<Preferences>,
    /// The GitHub App and its installations, on Tools: `None` while it loads, `Err` when it could not.
    pub github: Option<Result<GitHubStatus, ()>>,
    /// The Linear app and its workspace, on Tools.
    pub linear: Option<Result<LinearStatus, ()>>,
    /// The Cloudflare account that projects deploy to, on Tools.
    pub cloudflare: Option<Result<crate::generated::contract::CloudflareStatus, ()>>,
    /// The person who uses the app.
    pub me: Option<crate::generated::contract::Member>,
    /// Where they are signed in, and their passkeys, on Account.
    pub devices: Vec<crate::generated::contract::Device>,
    /// Where an outside agent connects. None from an older deployment.
    pub agent_address: Option<String>,
    pub passkeys: Vec<crate::generated::contract::Passkey>,
    /// The Cloudflare Access login as a way to sign in. None when it could not be read.
    pub access_login: Option<crate::rpc::AccessLogin>,
    /// The people of this Farstep, on Team: `None` when they could not be read.
    pub members: Option<Vec<crate::generated::contract::Member>>,
    /// The keys that shared projects run on, and what these projects cost this month.
    pub team_credentials: Vec<Credential>,
    pub team_spend: Option<crate::generated::contract::TeamSpend>,
}

/// Voice input in the message box (`VoiceInput.ts`).
pub enum Voice {
    Idle,
    /// The microphone records. The levels are the meter's bars, oldest first.
    Recording(crate::audio::Recording, Vec<f32>, f64),
    /// The clip is with the transcription model.
    Hearing,
}

/// How often the meter takes a level, in seconds: one bar stands for this much time.
const METER_STEP: f64 = 0.07;

/// The most bars the meter keeps; the message box shows as many as fit.
pub const METER_BARS: usize = 160;

pub struct State {
    /// The other side while two chats stand side by side (`beside.rs`).
    pub beside: Option<Box<State>>,
    /// The page under the window of settings, while that is open (`window.rs`).
    pub under: Option<Box<State>>,
    /// Something saved in the window of settings changes what the page under it shows.
    pub page_is_old: bool,
    /// What the person typed in the search field of the settings window.
    pub settings_query: rune::TextEdit,
    /// The forms on Models, Account and Team.
    pub account: crate::account::Page,
    /// The forms on Plugins.
    pub plugins: crate::plugins::Page,
    /// What agents changed in how agents work.
    pub edits: crate::edits::Page,
    /// This state is the right side.
    pub right: bool,
    /// The pointer is over the right side.
    pub pointer: bool,
    /// Another window or app has the keys, so nobody reads this one now.
    pub behind: bool,
    /// Where the page goes after something the right side did.
    pub goes: Option<Route>,
    pub route: Route,
    pub data: Data,
    /// Milliseconds since the epoch, for "3m ago" text.
    pub now: f64,
    /// Until when the texts on show that depend on it are right (`ages.rs`).
    pub right_until: std::cell::Cell<f64>,
    /// The entries, and what else the site icons on show were last looked for in.
    pub favicons_of: Option<(u64, bool, Option<Vec<crate::generated::contract::BackgroundTask>>)>,
    /// When the screen on show opened: Home's greeting stays the same while it is open.
    pub opened_at: f64,
    pub live: Live,
    /// The answer that is being written, and how much of it shows.
    pub answer: Option<crate::reveal::Answer>,
    pub opening: crate::reveal::Opening,
    /// The composer's text.
    pub draft: rune::TextEdit,
    /// The thread whose workspace was last asked to start ahead of a message, and when.
    pub warmed: Option<(String, std::time::Instant)>,
    /// The drafts of the chats that are not on show.
    pub drafts: crate::drafts::Drafts,
    /// What is typed in the forms of the windows and not saved.
    pub forms: crate::forms::Forms,
    /// The page of a project's settings whose fields show its data.
    pub filled: Option<Route>,
    /// New conversations whose first message the server has not sent back yet (`first.rs`).
    pub first: Vec<crate::first::First>,
    /// Messages that the server has not sent back yet (`sending.rs`).
    pub sending: Vec<crate::sending::Sending>,
    /// Where the results come of those that a closed side or window sent.
    pub left: Vec<Inbox>,
    /// A window of a single thread: the deployment that it was opened for (`Deployment::id`).
    pub deployment: Option<String>,
    /// Home's picked model as `credentialId|model`, kept in config.json between runs.
    pub new_chat_model: Option<String>,
    pub new_chat_effort: Option<Effort>,
    /// Voice input: the microphone records, or a model writes out what was said.
    pub voice: Voice,
    /// Why the last send failed, shown under the composer.
    pub send_error: Option<String>,
    /// Files waiting in the composer.
    pub staged: Vec<Staged>,
    /// The folder on this Mac for the next message, and the page whose message box has it.
    pub folder: Option<(Route, crate::folders::Chosen)>,
    /// The message that the next one answers.
    pub answering: Option<Answering>,
    /// Files from another app are dragged over the window, and over this side of it.
    pub files_near: bool,
    pub files_over: bool,
    /// Decodes site icons; made with the app's waker.
    pub images: Option<rune::ImageCache>,
    /// The small pictures, by attachment path (or `staged:<id>`).
    pub pictures: crate::pictures::Pictures,
    pub copying: Option<crate::pictures::Copying>,
    /// Site icons for the sources of web steps, by host, and the hosts already asked for.
    pub favicons: HashMap<String, rune::Image>,
    pub favicons_asked: HashSet<String>,
    /// Cards read again since the agent's tool read them, by the id of their block, with the
    /// time of the read; and the cards a read runs for now, or failed for.
    pub cards: HashMap<String, (crate::card::Card, f64)>,
    pub cards_busy: HashSet<String>,
    pub cards_failed: HashSet<String>,
    /// What the person did so far on MCP servers' requests for input, by input id.
    pub inputs: HashMap<String, crate::mcp_input::Answering>,
    /// The MCP Apps of the transcript on show, by app id.
    pub apps: HashMap<String, crate::mcp_app::Frame>,
    /// The steps blocks, groups and single steps that are open, by key (`ui/steps.rs`).
    pub open_steps: HashSet<String>,
    /// The Threads panel's search box and filter.
    pub thread_query: rune::TextEdit,
    pub thread_filter: Filter,
    /// The groups of threads that the person folded (false) or opened, by the key of the fold.
    pub thread_folds: HashMap<&'static str, bool>,
    /// Light, dark or the system's choice.
    pub appearance: Appearance,
    /// The owner token is on show (and can be edited) in Connection details.
    pub show_token: bool,
    pub token_edit: rune::TextEdit,
    /// The server field in Connection details.
    pub server: rune::TextEdit,
    /// This Mac's Cloudflare Access service token fields.
    pub access_id: rune::TextEdit,
    pub access_secret: rune::TextEdit,
    /// The web app's address for Sign in with browser.
    pub web_address: rune::TextEdit,
    /// A Sign in with browser waiting for the browser.
    pub browser_sign_in: Option<crate::deployments::SignIn>,
    /// The deployments this Mac is signed in to, by name, and the pages of those not in use.
    pub deployments: Vec<crate::config::Deployment>,
    pub parked: crate::deployments::Parked,
    /// The name and instructions fields on the project's General settings.
    pub project_name: rune::TextEdit,
    pub project_instructions: rune::TextEdit,
    /// The fields on the project's Environment page.
    pub environment: crate::environment::Form,
    pub binding: crate::environment::Binding,
    /// What the last Save of a project settings page did, and why the server refused it.
    pub form_save: FormSave,
    pub form_refused: Option<String>,
    /// What the last save in Connection details did.
    pub device_notice: Option<String>,
    /// The form open on Skills and plugins, its fields, and why its last save failed.
    pub skills_editor: SkillsEditor,
    pub skill_name: rune::TextEdit,
    pub skill_description: rune::TextEdit,
    pub skill_body: rune::TextEdit,
    pub plugin_id: rune::TextEdit,
    pub plugin_source: rune::TextEdit,
    pub settings_text: rune::TextEdit,
    pub skills_notice: Option<String>,
    /// The skill, subagent or command whose Delete was pressed once.
    pub confirm_delete: Option<String>,
    /// What the threads and the project chat run on, on the project's General settings, until
    /// saved. With no effort the page shows the one that runs.
    pub project_model: Option<ModelChoice>,
    pub project_effort: Option<Effort>,
    pub chat_model: Option<ModelChoice>,
    /// The thread title being typed while renaming.
    pub renaming: Option<rune::TextEdit>,
    /// Approval answers sent and not yet in the transcript, by approval id.
    pub approvals_sent: BTreeMap<String, EntryApprovalDoneDecision>,
    /// The words of the answers sent, by the id of their card.
    pub answers_sent: BTreeMap<String, String>,
    /// The approval whose answer did not send, and why.
    pub approval_error: Option<(String, String)>,
    /// Settings > Models: its search, and the saves on their way.
    pub models: crate::models::Page,
    /// The sign-ins on this Mac, by card (`connect_card`), while they run or after they failed.
    /// One a card: a sign-in with one provider leaves the others running.
    pub connect: BTreeMap<String, Connect>,
    /// Usage's "Check now" is reading the plans again.
    pub usage_refreshing: bool,
    /// Preferences' edits: about you, and the response style.
    pub pref_text: rune::TextEdit,
    pub pref_style: ResponseStyle,
    /// The time zone, and who commits are by; empty for this Mac's zone and for Farstep.
    pub pref_zone: rune::TextEdit,
    pub pref_commit_name: rune::TextEdit,
    pub pref_commit_email: rune::TextEdit,
    /// The style whose sample is on show; it saves only when the person uses it.
    pub pref_preview: Option<ResponseStyle>,
    /// "Saved", or why saving failed.
    /// Whether the last save worked, until the next edit.
    pub pref_notice: Option<Result<(), String>>,
    /// What the fields held at the last look, and when an edit that is not saved came.
    pub pref_seen: Option<(Preferences, Option<f64>)>,
    /// A skill archive is being unpacked and stored.
    pub skills_uploading: bool,
    /// A `farstep://connect` link waiting for the owner to confirm it in Connection details.
    pub connect_link: Option<ConnectLink>,
    /// A newer build of the app, unpacked and ready to swap in.
    pub update: crate::update::Slot,
    /// The Share or export sheet, while it is open.
    pub share: Option<ShareSheet>,
    /// The composer's Tools pop-over is open.
    pub tools_open: bool,
    /// The usage panel over the ring below the message box is open.
    pub usage_open: bool,
    /// The open model menu. It belongs to the app: `Menu::right` is the side it is for.
    pub model_menu: Option<crate::model_menu::Menu>,
    /// The newest menu that Rune asked for. It can be closed already (`menu::on_show`).
    pub menu: Option<crate::menu::Menu>,
    /// The open menu of a select field.
    pub select: Option<crate::select::Menu>,
    /// The menu of a thread in the Threads panel.
    pub thread_menu: Option<crate::thread_menu::Menu>,
    /// The thread that gets a new name in the panel, and what is typed.
    pub thread_name: Option<(String, rune::TextEdit)>,
    /// The thread that a window of its own was opened for (`thread_window.rs`).
    pub alone: Option<Route>,
    /// The MCP connection whose tools show under it in the controls editor.
    pub controls_expanded: Option<String>,
    /// Why the last change to the controls did not save.
    pub controls_error: Option<String>,
    /// The open list of GitHub repositories on Project settings (the dialog has its own).
    pub repo_picker: Option<crate::repos::Picker>,
    /// The repositories on the project's General settings, until saved.
    pub project_repos: Vec<Repository>,
    /// What the thread on show had before it was opened has begun to come.
    pub read: bool,
    /// All that the server holds of the thread on show is here. Before that a question can look open,
    /// because its answer is still on its way, so no card that waits shows.
    pub settled: bool,
    /// Whether news of the thread on show can come.
    pub link: Link,
    /// Since when the thread on show loads, or has no connection.
    pub link_since: f64,
    /// A copy of the thread on show is on its way (`go_on_in_copy`).
    pub copying_chat: bool,
    /// What was copied last, by name, and when: its button says so for a moment.
    pub copied: Option<(String, f64)>,
    /// The owner message that is edited in its place, and its text.
    pub editing: Option<(String, rune::TextEdit)>,
    /// The files stay as they are when the edited message is sent; else they go back too.
    pub edit_keeps_files: bool,
    /// The card that the person answers in their own words, and those words.
    pub own_answer: Option<(String, rune::TextEdit)>,
    /// The prompts for keys in the chat on show, by the id of their question.
    pub prompts: HashMap<String, crate::secrets::Prompt>,
    /// What stands over the app: search, a side question, the keys, or a delete to confirm.
    pub layer: Option<crate::layer::Layer>,
    /// The `/` and `@` lists of the message box.
    pub slash: crate::slash::Menu,
    /// The chat that is renamed in the sidebar, and the name typed so far.
    pub chat_name: Option<(String, rune::TextEdit)>,
    /// The entry a suggested message follows, and the message when it came.
    pub suggestion: Option<(String, Option<String>)>,
    pub suggests: bool,
    /// Every step of the agent's work shows, not only what the person opened.
    pub all_steps: bool,
    /// The person hid the sidebar.
    pub sidebar_hidden: bool,
    /// The side panel of a project chat is closed.
    pub panel_hidden: bool,
    /// The side panel has the whole page, in place of the chat.
    pub panel_full: bool,
    /// The view found that the thread beside this page has all of its place: `panel_full`, or a
    /// window with no room for two.
    pub whole: std::cell::Cell<bool>,
    /// Where the person was at the last frame (`beside::arrive`).
    pub spot: Option<crate::beside::Spot>,
    /// Where the person was before, for back and forward.
    pub trail: crate::trail::Trail,
    /// The person opened or closed the panel of a thread; `None`: it shows where it has a place.
    pub details: Option<bool>,
    /// The thread's pull requests have the place of the chat, while no review pane or page is open.
    pub pulls: bool,
    /// The tab with the attempts at its task, in the same place.
    pub attempts: crate::attempts::Tab,
    /// The session inspector, also in place of the chat.
    pub inspector: crate::inspector::Panel,
    /// The run that a reviewer's chat shows; `None`: the newest.
    pub run: Option<crate::reviews::RunAt>,
    /// The widths of the sidebar, the side panel and a thread beside the page.
    pub widths: crate::sizes::Widths,
    /// Takes the keys of a field whose layer closed in the same frame.
    pub unused_edit: rune::TextEdit,
    /// The task list over the message box is open.
    pub tasks_open: bool,
    /// If the list of what runs in the background is open.
    pub background_open: bool,
    /// The newest message is far below what is on show.
    pub far_up: bool,
    /// The newest entry when the reader went up.
    pub seen: u64,
    pub place: crate::place::Place,
    pub find: Option<crate::find::Find>,
    /// The forms on Settings > Tools.
    pub integrations: crate::integrations::Forms,
    /// The Cloudflare cost on the Usage page.
    pub cost: crate::cost::Panel,
    /// The memory browser on Settings, Memory and on a project's settings.
    pub memory: crate::memory::Browser,
    /// The Context tab of the project chat.
    pub context: crate::context::Panel,
    pub principles: crate::principles::Panel,
    pub auto_notice: crate::auto_notice::Panel,
    /// The Issues tab of the project chat.
    pub issues: crate::issues::Panel,
    /// The Workflows tab of the project chat.
    pub workflows: crate::workflows::Panel,
    pub merging: crate::merging::Panel,
    pub inbox: crate::inbox::Page,
    /// The pages that agents put in the side panel.
    pub page: crate::page::Panel,
    /// The screen of an extension in the side panel, and the one that shows an open file (`layer`).
    pub screen: Option<Box<crate::screen::Frame>>,
    pub viewer: Option<Box<crate::screen::Frame>>,
    /// What is open on the card of the thread's change.
    pub reviews: crate::reviews::Card,
    /// The diff of the thread's change, open beside the chat.
    pub review: Option<Box<crate::review::Pane>>,
    /// The browser of the thread's workspace, beside its chat.
    pub browser: Option<Box<crate::workspace_browser::Pane>>,
    /// The side chat of the thread, beside its chat.
    pub side_chat: Option<Box<crate::side_chat::Pane>>,
    /// The thread whose diff opens as soon as the thread is here, and which one.
    pub changes_of: Option<(String, crate::review::Place)>,
    /// What holds in the project, on its General settings.
    pub in_force: crate::in_force::Panel,
    /// The buttons that ask for a page that explains a change.
    pub explain: crate::explain::Card,
    /// What the tab with the thread's changes read (`pulls`).
    pub change_page: crate::pulls::Page,
}

/// What a `farstep://connect?api=…&web=…&token=…&accessId=…&accessSecret=…` link carries: the web
/// app's settings builds it so the Mac app needs no typing on first run.
#[derive(Clone, Debug, PartialEq)]
pub struct ConnectLink {
    pub api: String,
    /// The web app's address.
    pub web: Option<String>,
    pub token: Option<String>,
    pub access_id: Option<String>,
    pub access_secret: Option<String>,
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = |at: usize| bytes.get(at).and_then(|b| (*b as char).to_digit(16));
        match (bytes[index], hex(index + 1), hex(index + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                index += 3;
            }
            (b'+', _, _) => {
                out.push(b' ');
                index += 1;
            }
            (byte, _, _) => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Reads a connect link; `None` unless it names an https server (or a local one).
pub fn parse_connect(url: &str) -> Option<ConnectLink> {
    let query = url.strip_prefix("farstep://connect")?.trim_start_matches('/').strip_prefix('?')?;
    let mut link = ConnectLink { api: String::new(), web: None, token: None, access_id: None, access_secret: None };
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let value = percent_decode(value).trim().to_owned();
        let value_or_none = (!value.is_empty()).then(|| value.clone());
        match name {
            "api" => link.api = value.trim_end_matches('/').to_owned(),
            "web" => {
                link.web = value_or_none.map(|web| web.trim_end_matches('/').to_owned()).filter(|web| is_server(web))
            }
            "token" => link.token = value_or_none,
            "accessId" => link.access_id = value_or_none,
            "accessSecret" => link.access_secret = value_or_none,
            _ => {}
        }
    }
    is_server(&link.api).then_some(link)
}

/// An address the app may send a token to: https, or a local server.
fn is_server(url: &str) -> bool {
    ["https://", "http://localhost", "http://127.0.0.1"].iter().any(|start| url.starts_with(start))
}

/// A link the system opened with the app: a connect link waits on General for a yes.
pub fn open_url(s: &mut State, url: &str, _: &mut rune::Tx) {
    ask_connect(s, url);
}

pub fn ask_connect(s: &mut State, url: &str) {
    if let Some(link) = parse_connect(url) {
        // First the window: it is a state of its own, and the card is on it.
        crate::beside::go(s, Route::General);
        s.connect_link = Some(link);
    }
}

/// The form open on Skills and plugins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SkillsEditor {
    #[default]
    None,
    Skill,
    Plugin,
    Settings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Appearance {
    #[default]
    System,
    Light,
    Dark,
}

/// Which threads the Threads panel lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Filter {
    #[default]
    Open,
    Waiting,
    Resolved,
}

impl State {
    /// Remembers how much there was to read when the reader left the newest message.
    pub fn set_far_up(&mut self, far: bool) {
        if far && !self.far_up {
            self.seen = crate::place::left_foot(self);
        }
        self.far_up = far;
    }

    /// Puts `text` in the message box. The keys stay in it: a new `TextEdit` has no focus.
    pub fn set_draft(&mut self, text: String) {
        let focused = self.draft.focused;
        self.draft = rune::TextEdit::new(text);
        self.draft.focused = focused;
    }
}

impl Default for State {
    fn default() -> Self {
        Self {
            beside: None,
            right: false,
            pointer: false,
            behind: false,
            goes: None,
            under: None,
            page_is_old: false,
            settings_query: rune::TextEdit::default(),
            account: crate::account::Page::default(),
            plugins: crate::plugins::Page::default(),
            route: Route::Home,
            data: Data::default(),
            now: now_ms(),
            right_until: std::cell::Cell::new(f64::INFINITY),
            favicons_of: None,
            opened_at: now_ms(),
            live: Live::default(),
            answer: None,
            opening: crate::reveal::Opening::default(),
            draft: rune::TextEdit::default(),
            warmed: None,
            drafts: crate::drafts::Drafts::default(),
            forms: crate::forms::Forms::default(),
            filled: None,
            voice: Voice::Idle,
            send_error: None,
            staged: Vec::new(),
            folder: None,
            answering: None,
            files_near: false,
            files_over: false,
            images: None,
            pictures: crate::pictures::Pictures::default(),
            copying: None,
            favicons: HashMap::new(),
            favicons_asked: HashSet::new(),
            cards: HashMap::new(),
            cards_busy: HashSet::new(),
            cards_failed: HashSet::new(),
            inputs: HashMap::new(),
            apps: HashMap::new(),
            open_steps: HashSet::new(),
            thread_query: rune::TextEdit::default(),
            thread_filter: Filter::Open,
            thread_folds: HashMap::new(),
            appearance: Appearance::System,
            show_token: false,
            token_edit: rune::TextEdit::default(),
            server: rune::TextEdit::new(crate::config::api_url()),
            access_id: rune::TextEdit::new(crate::config::here().access_client_id.unwrap_or_default()),
            access_secret: rune::TextEdit::default(),
            web_address: rune::TextEdit::new(crate::config::here().web_url.unwrap_or_default()),
            browser_sign_in: None,
            deployments: crate::deployments::list(),
            parked: Default::default(),
            device_notice: None,
            environment: Default::default(),
            binding: Default::default(),
            form_save: FormSave::Idle,
            form_refused: None,
            project_name: rune::TextEdit::default(),
            project_instructions: rune::TextEdit::default(),
            skills_editor: SkillsEditor::None,
            skill_name: rune::TextEdit::default(),
            skill_description: rune::TextEdit::default(),
            skill_body: rune::TextEdit::default(),
            plugin_id: rune::TextEdit::default(),
            plugin_source: rune::TextEdit::default(),
            settings_text: rune::TextEdit::default(),
            skills_notice: None,
            confirm_delete: None,
            copying_chat: false,
            copied: None,
            editing: None,
            edit_keeps_files: false,
            own_answer: None,
            prompts: HashMap::new(),
            layer: None,
            slash: crate::slash::Menu::default(),
            chat_name: None,
            suggestion: None,
            suggests: crate::config::read().no_suggestions != Some(true),
            sidebar_hidden: false,
            panel_hidden: false,
            panel_full: false,
            whole: std::cell::Cell::default(),
            spot: None,
            trail: crate::trail::Trail::default(),
            details: None,
            pulls: false,
            attempts: crate::attempts::Tab::default(),
            inspector: crate::inspector::Panel::default(),
            run: None,
            widths: crate::config::read().widths.unwrap_or_default(),
            all_steps: crate::config::read().all_steps == Some(true),
            unused_edit: rune::TextEdit::default(),
            tasks_open: false,
            background_open: false,
            far_up: false,
            place: crate::place::Place::default(),
            find: None,
            seen: 0,
            integrations: crate::integrations::Forms::default(),
            cost: crate::cost::Panel::default(),
            memory: crate::memory::Browser::default(),
            context: crate::context::Panel::default(),
            principles: crate::principles::Panel::default(),
            auto_notice: crate::auto_notice::Panel::default(),
            issues: crate::issues::Panel::default(),
            workflows: crate::workflows::Panel::default(),
            merging: crate::merging::Panel::default(),
            inbox: crate::inbox::Page::default(),
            page: crate::page::Panel::default(),
            screen: None,
            viewer: None,
            browser: None,
            side_chat: None,
            edits: crate::edits::Page::default(),
            reviews: crate::reviews::Card::default(),
            review: None,
            changes_of: None,
            in_force: crate::in_force::Panel::default(),
            explain: crate::explain::Card::default(),
            change_page: crate::pulls::Page::default(),
            repo_picker: None,
            project_repos: Vec::new(),
            read: false,
            settled: false,
            link: Link::Up,
            link_since: 0.0,
            project_model: None,
            project_effort: None,
            chat_model: None,
            renaming: None,
            tools_open: false,
            usage_open: false,
            model_menu: None,
            menu: None,
            select: None,
            thread_menu: None,
            thread_name: None,
            alone: None,
            first: Vec::new(),
            sending: Vec::new(),
            left: Vec::new(),
            deployment: None,
            new_chat_model: crate::config::here().new_chat_model,
            new_chat_effort: None,
            share: None,
            models: crate::models::Page::default(),
            connect: BTreeMap::new(),
            usage_refreshing: false,
            pref_text: rune::TextEdit::default(),
            pref_style: ResponseStyle::Normal,
            pref_zone: rune::TextEdit::default(),
            pref_commit_name: rune::TextEdit::default(),
            pref_commit_email: rune::TextEdit::default(),
            pref_preview: None,
            pref_notice: None,
            pref_seen: None,
            skills_uploading: false,
            connect_link: None,
            update: crate::update::Slot::default(),
            approvals_sent: BTreeMap::new(),
            answers_sent: BTreeMap::new(),
            approval_error: None,
            controls_expanded: None,
            controls_error: None,
        }
    }
}

/// The card a sign-in on this Mac belongs to: its credential, or the provider's empty card.
pub fn connect_card(provider: Provider, renew: Option<&str>) -> String {
    renew.map_or_else(|| format!("new:{provider:?}"), str::to_owned)
}

/// A sign-in that runs the provider's own CLI on this Mac (`connect.rs`).
pub struct Connect {
    /// Set by Cancel: the CLI stops.
    pub cancel: Arc<std::sync::atomic::AtomicBool>,
    /// Why it failed. None while it runs.
    pub error: Option<String>,
}

/// What a background loader sends the UI thread.
pub enum Update {
    /// The sign-in on this Mac for a card ended.
    Connected(String, Result<(), String>),
    Loaded(Box<Data>),
    Event(Box<ThreadEvent>),
    /// All that a connection sends at its start.
    Replay(Option<ThreadEventBeatPart>, Vec<ThreadEvent>),
    /// Older messages; `None`: they could not be read.
    Older(Option<crate::place::Older>),
    /// The server sent all that the thread on show holds.
    Settled,
    /// The connection of the thread on show works, or not.
    Link(Link),
    /// The sidebar's projects, and the threads of the project on show, read again.
    Rows(Vec<Project>, Option<ThreadRows>),
    /// The threads of every project, for search.
    /// `None`: they could not be read.
    AllThreads(Option<Vec<ThreadSummary>>),
    /// Open this page, or read it again.
    Open(Route),
    /// The copy of a thread is there. The text is the message that it did not get.
    Copied(Route, Option<String>),
    /// What became of a new conversation, by its id.
    First(String, crate::first::News),
    /// What the person said into the microphone, or why it could not be written out.
    Heard(Result<String, String>),
    /// A send failed: why, and the text and files to put back in the composer.
    SendFailed(String, String, Vec<Staged>),
    /// What became of a message that this app sends, by its request id.
    Sending(String, crate::sending::News),
    /// The small picture with this key came, or did not.
    Picture(String, Result<rune::Image, crate::pictures::Lost>),
    /// What a job of the open file of a message brought back, by its path.
    Preview(String, crate::preview::News),
    /// What a job of this project's Context tab brought back.
    Context(String, crate::context::News),
    Principles(String, crate::principles::News),
    /// The Save of a project settings page ended.
    FormSaved(Result<(), RpcError>),
    /// The switch for messages of this project was not saved: what it was before.
    SwitchRefused(String, crate::layer::Switch, bool),
    /// The answer to the notice about Auto came back, or null when it failed.
    AutoNotice(String, Option<crate::generated::contract::AutoNotice>),
    /// What a job of this project's Issues tab brought back.
    Issues(String, crate::issues::News),
    /// The same of its Workflows tab.
    Workflows(String, crate::workflows::News),
    Merges(String, crate::merging::News),
    /// What a job of the document on show brought back, by its id.
    Document(String, crate::document::News),
    Inbox(crate::inbox::News),
    /// The project after a change of the tabs in its side panel, or the change failed.
    Tabs(Result<Box<Project>, ()>),
    /// A page was deleted, or could not be.
    PageDeleted(String, Result<(), ()>),
    /// What a call on the Plugins page brought back.
    Plugins(crate::plugins::News),
    /// What a call on the changes by agents brought back.
    Edits(crate::edits::News),
    /// What a job on reviews brought back.
    Reviews(crate::reviews::News),
    /// What a job on what holds in the project brought back.
    InForce(crate::in_force::News),
    Bindings(Result<Vec<DeploymentSecret>, ()>),
    /// What a job on the pages that explain a change brought back.
    Explain(crate::explain::News),
    /// What the tab with the thread's changes read.
    Pulls(crate::pulls::News),
    /// What a job on several attempts at a task brought back.
    Attempts(crate::attempts::News),
    /// What the session inspector read.
    Inspected(crate::inspector::News),
    /// What a job of the review pane brought back.
    Review(crate::review::News),
    Browser(crate::workspace_browser::News),
    SideChat(crate::side_chat::News),
    /// A site's icon arrived, for this host.
    Favicon(String, Vec<u8>),
    /// A card's facts read again, for the block with this id: the tool output and its time.
    Card(String, Option<(String, f64)>),
    /// A change on Skills and plugins finished: the form closes, or says why it failed.
    SkillsDone(Result<(), String>),
    /// What the person could say after this entry.
    Suggested(String, Option<String>),
    /// The MCP connections' prompts and resources, for `/` and `@`.
    Catalog(Vec<crate::generated::contract::McpCatalog>),
    /// The files that `@` can name.
    Paths(crate::slash::Paths),
    /// The text of an MCP prompt, or none came.
    PromptText(Option<String>),
    /// Values for a field of an MCP prompt, with the text they complete.
    PromptValues(usize, String, Vec<String>),
    /// The project with this id is made, or why it is not.
    ProjectMade(String, Result<Box<crate::projects::Made>, String>),
    /// What the open list of repositories asked for.
    Repos(crate::repos::News),
    /// The credentials and the model settings, for the New project dialog.
    Models(Vec<Credential>, Option<ModelSettings>),
    /// A chat was deleted.
    ChatDeleted(String),
    /// The text of a waiting message that was taken back to edit, and what it answers.
    TakenBack(String, Option<Answering>),
    /// `.claude/settings.json` was read for its editor.
    SettingsText(Result<String, String>),
    /// Settings > Models saved (reload), or why not.
    ModelsSaved(Option<String>),
    /// A provider's own list of models was read, or not.
    ProviderModels(Provider, Option<Box<ProviderModels>>),
    /// An approval answer did not send: the card asks again.
    ApprovalFailed(String),
    /// An answer to an MCP server did not send: its form opens again.
    InputFailed(String),
    /// The key for this question is saved, or why not.
    KeyGiven(String, Option<String>),
    /// The thread's share link as the Api has it now (`None`: no link), or the call failed.
    Shared(Result<Option<ThreadShare>, ()>),
    /// A change to the controls saved (the layers as they are now), or failed.
    ControlsSaved(Option<Box<ControlsView>>),
    /// "Check now" read the plans again (`None`: the call failed).
    PlanUsage(Option<Vec<PlanUsage>>),
    /// The Cloudflare cost, read for the Usage page, or after a press there.
    CostRead(Result<crate::generated::contract::CloudflareCost, ()>),
    CostChanged(Result<crate::generated::contract::CloudflareCost, String>),
    /// Preferences saved (as saved), or why not.
    PreferencesSaved(Result<Preferences, String>),
    /// A change on Models, Account or Team ended, or why it failed.
    Account(Result<crate::account::Done, String>),
    /// What Cloudflare said to a token, or to Disconnect.
    Cloudflare(Result<crate::generated::contract::CloudflareConnected, String>),
    /// GitHub's page that creates the App is ready to open, or why it is not.
    GitHubStarted(Result<String, String>),
    /// The GitHub integration as it is after a change, or why the change failed.
    GitHub(Result<GitHubStatus, String>),
    /// A memory save ended: the files and commits as they are now, or it failed.
    Memory(Result<(Vec<MemoryFile>, Vec<crate::generated::contract::MemoryVersion>), ()>),
    /// One memory file's commits, for its history.
    MemoryVersions(String, Vec<crate::generated::contract::MemoryVersion>),
    /// A memory file's text at one commit (`None`: deleted in it).
    MemoryVersion(String, Option<String>),
    /// An old version was saved as the newest: files, commits and the file's commits.
    #[allow(clippy::type_complexity)]
    MemoryRestored(
        Result<
            (
                Vec<MemoryFile>,
                Vec<crate::generated::contract::MemoryVersion>,
                Vec<crate::generated::contract::MemoryVersion>,
            ),
            (),
        >,
    ),
    /// Linear's consent page is ready to open, or why it is not.
    LinearStarted(Result<String, String>),
    /// The Linear integration after a change (`true`: the app form closes), or why it failed.
    Linear(Result<LinearStatus, String>, bool),
}

/// Where the results of the jobs of one side or window come, each with its generation.
pub type Inbox = Receiver<(u64, Update)>;

/// Loads each screen off the UI thread, then follows its thread's events as they happen.
///
/// Every `navigate` starts a new generation; updates from an older one are dropped, and its
/// stream stops at its next event.
pub struct Live {
    waker: Option<Waker>,
    sender: Sender<(u64, Update)>,
    inbox: Inbox,
    pub generation: Arc<AtomicU64>,
    /// How many times the page found that the server answers again after a cut connection or a sleep
    /// of the Mac. The thread beside the page has the same number.
    back: Arc<AtomicU64>,
}

impl Live {
    /// Wakes the window; none when headless.
    pub fn waker(&self) -> Option<Waker> {
        self.waker.clone()
    }

    /// Sends news that counts on any screen (generation 0), from a job off the UI thread.
    pub fn teller(&self) -> impl Fn(Update) + Send + use<> + 'static {
        let (sender, waker) = (self.sender.clone(), self.waker.clone());
        move |update| {
            if sender.send((0, update)).is_ok()
                && let Some(wake) = &waker
            {
                wake();
            }
        }
    }

    /// Gives the loaders the waker of a new window.
    pub fn wake_with(&mut self, waker: Waker) {
        self.waker = Some(waker);
    }

    #[cfg(test)]
    pub fn tell(&self, update: Update) {
        let _ = self.sender.send((0, update));
    }

    /// Gives away where the results of the jobs come, before its side or window goes.
    pub fn give_inbox(&mut self) -> Inbox {
        let (sender, inbox) = channel();
        self.sender = sender;
        std::mem::replace(&mut self.inbox, inbox)
    }

    /// Wakes the same window as `other`, and hears from it when the server is back.
    pub fn follow(&mut self, other: &Live) {
        self.waker.clone_from(&other.waker);
        self.back = other.back.clone();
    }
}

impl Default for Live {
    fn default() -> Self {
        let (sender, inbox) = channel();
        Self { waker: None, sender, inbox, generation: Arc::default(), back: Arc::default() }
    }
}

/// `AppSpec::setup`: keep the waker, and open the first screen unless a scene already did.
pub fn setup(s: &mut State, waker: Waker) {
    crate::update::watch(s.update.clone(), waker.clone());
    crate::notices::follow();
    if !rune_notify::is_headless() {
        crate::folders::follow();
    }
    crate::drafts::restore(s);
    s.live.waker = Some(waker);
    if s.live.generation.load(Ordering::SeqCst) == 0 {
        crate::beside::go(s, crate::update::first_route());
    }
}

/// How often the sidebar's rows are read again.
const ROWS_EVERY: Duration = Duration::from_secs(15);
/// The same while a new project still gets its icon.
const ICON_EVERY: Duration = Duration::from_secs(2);
/// The limits of the plans are read again after this many reads of the rows: 5 minutes.
const PLANS_EVERY: u32 = 20;
/// So many rounds of the rows between two looks at the workflows, while none runs.
const WORKFLOWS_EVERY: u32 = 2;

/// The Save of a project settings page.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub enum FormSave {
    #[default]
    Idle,
    Saving,
    /// It is saved, and the page reads what the server has now.
    Reading,
    Saved,
    Failed,
}

impl FormSave {
    pub fn runs(self) -> bool {
        matches!(self, Self::Saving | Self::Reading)
    }
}

/// Discard: the fields show what is saved.
pub fn discard_form(s: &mut State) {
    s.form_save = FormSave::Idle;
    s.form_refused = None;
    crate::forms::discard_page(s);
    fill_forms(s);
}

/// Opens `route` with its data fetched before it returns, for headless scenes.
pub fn open_now(s: &mut State, route: Route) {
    s.live.generation.fetch_add(1, Ordering::SeqCst);
    s.data = load(&client(), &route, true);
    s.data.plan_usage = s.data.plan_usage.take().or_else(|| glance_plan_usage(&client()));
    s.inbox.now = crate::inbox::read(&client());
    s.inbox.unread = s.inbox.now.is_none();
    s.route = route;
    s.read = true;
    s.settled = true;
    crate::context::read_pages_now(s, &client());
    if s.route == Route::Usage {
        crate::cost::read_now(s, &client());
    }
    fill_forms(s);
    crate::pictures::ask_now(s);
    ask_favicons(s, true);
    s.now = now_ms();
}

/// Shows `route` at once with what is cached, and loads it in the background.
pub fn navigate(s: &mut State, route: Route) {
    crate::forms::follow(s);
    crate::window::make_way(s, &route);
    if s.route == Route::Preferences {
        save_preferences(s);
    }
    crate::beside::page_goes(s, &route);
    crate::place::leave(s);
    crate::transcripts::keep(s);
    let generation = s.live.generation.fetch_add(1, Ordering::SeqCst) + 1;
    crate::drafts::swap(s, &route);
    if route.project_id() != s.route.project_id() {
        s.data.project = None;
        s.data.threads.clear();
        s.thread_query = rune::TextEdit::default();
        s.thread_filter = Filter::Open;
        s.thread_folds.clear();
    }
    s.layer = None;
    s.slash = crate::slash::Menu::default();
    s.binding = Default::default();
    let opened = route != s.route;
    if opened {
        s.data.deployment_secrets = None;
        // Home has only the general controls. Never show them as the new chat's saved level.
        if s.route == Route::Home {
            s.data.controls = None;
        }
        crate::forms::leaves(s);
        // The words would go to another chat's message box.
        s.voice = Voice::Idle;
        close_skills_editor(s);
        s.chat_name = None;
        s.copying_chat = false;
        s.find = None;
        s.suggestion = None;
        s.confirm_delete = None;
        s.editing = None;
        s.own_answer = None;
        s.prompts.clear();
        s.tasks_open = false;
        s.background_open = false;
        s.details = None;
        s.pulls = false;
        s.attempts = crate::attempts::Tab::default();
        s.inspector = crate::inspector::Panel::default();
        s.run = None;
        s.far_up = false;
        s.open_steps.clear();
        s.integrations = crate::integrations::Forms::default();
        s.cost = crate::cost::Panel::default();
        s.account = crate::account::Page::default();
        s.plugins = crate::plugins::Page::default();
        s.edits = crate::edits::Page::default();
        s.memory = crate::memory::Browser::default();
        s.context = crate::context::Panel::default();
        s.principles = crate::principles::Panel::default();
        s.auto_notice = crate::auto_notice::Panel::default();
        s.issues = crate::issues::Panel::default();
        s.workflows = crate::workflows::Panel::default();
        s.merging = crate::merging::Panel::default();
        crate::document::keep(s);
        s.page = crate::page::Panel::default();
        s.reviews = crate::reviews::Card::default();
        crate::review::close(s);
        s.in_force = crate::in_force::Panel::default();
        s.explain = crate::explain::Card::default();
        s.change_page = crate::pulls::Page::default();
        s.renaming = None;
        s.tools_open = false;
        s.usage_open = false;
        s.model_menu = None;
        s.select = None;
        s.thread_menu = None;
        s.thread_name = None;
        s.share = None;
        s.form_save = FormSave::Idle;
        s.form_refused = None;
        s.models.adding = None;
        s.models.notice = None;
        s.controls_expanded = None;
        s.controls_error = None;
    }
    s.answer = None;
    s.opening = crate::reveal::Opening::default();
    s.read = false;
    s.link = Link::Up;
    if opened {
        s.link_since = now_ms();
        s.opened_at = now_ms();
    }
    // The same screen again has the answers already.
    s.settled = s.settled && !opened;
    s.repo_picker = None;
    s.data.checks.clear();
    // A load of the same screen again has newer rows on show than the kept ones.
    if route != s.route || !s.data.loaded {
        s.data.loaded = false;
        show_kept(&mut s.data, load(&client().kept(), &route, false));
        s.data.plan_usage = s.data.plan_usage.take().or_else(|| glance_plan_usage(&client().kept()));
    }
    // Signed out: the page says how to sign in at once, not after the load.
    if crate::config::token().is_none() {
        s.data.denied = true;
    }
    // Between a thread and its reviewers the card of the change stays on show.
    if !matches!(&route, Route::Thread(_, id) if crate::reviews::are_of(&s.data.reviews, id)) {
        s.data.reviews.clear();
        s.data.explanations.clear();
    }
    s.route = route.clone();
    // A project that was not open before is in the list already, with the id of its chat.
    if s.data.project.is_none()
        && let Some(id) = s.route.project_id()
    {
        s.data.project = s.data.projects.iter().find(|project| project.id == id).cloned();
    }
    // The thread's summary from the list shows its header and rail before the load lands.
    let shown = thread_on_show(s);
    s.data.thread = shown.and_then(|id| s.data.threads.iter().find(|thread| thread.id == id).cloned());
    let kept = crate::transcripts::of_shown(s);
    // The same chat again: the older messages that the reader loaded stay.
    if opened || kept.is_none() {
        let (part, entries) = kept.unwrap_or_default();
        s.data.set_part(part, entries);
        crate::place::reset(s);
    }
    crate::first::show(s);
    crate::sending::settle(s);
    if crate::first::unmade(s) {
        return;
    }
    // Someone opened this chat: its workspace starts while they read. A load of the same
    // screen again does not start a workspace that stopped unused.
    if opened && !s.data.entries.is_empty() {
        warm_thread(s);
    }
    if !opened {
        crate::review::read_again(s);
        crate::pulls::read_again(s);
        crate::inspector::read_again(s);
        crate::workspace_browser::read_again(s);
    }
    if s.route == Route::Usage {
        crate::cost::read(s);
    }
    let (sender, current) = (s.live.sender.clone(), s.live.generation.clone());
    let waker = s.live.waker.clone();
    let current_screen = current.clone();
    let send = move |update: Update| {
        let live = current.load(Ordering::SeqCst) == generation;
        if live
            && sender.send((generation, update)).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
        live
    };
    // Each connection that follows the messages takes the place of the one before.
    let connection = Arc::new(AtomicU64::new(0));
    crate::place::starts_at(s);
    let from = s.place.from.clone();
    let follow = {
        let send = send.clone();
        move |thread_id: String| {
            let current = current_screen.clone();
            let on_page = move || current.load(Ordering::SeqCst) == generation;
            follow_alive(thread_id, from.clone(), connection.clone(), on_page, send.clone());
        }
    };
    // One that the list does not have yet was just made.
    let new = |id: &str| s.data.projects.iter().find(|project| project.id == id).is_none_or(crate::layer::awaits_icon);
    let soon = matches!(&route, Route::Project(id) if new(id));
    follow_rows(&route, s.right, soon, s.live.back.clone(), send.clone(), follow.clone());
    // Only the page has the sidebar, which shows the inbox's number.
    if !s.right {
        s.inbox.failed = None;
        crate::inbox::follow(s.live.generation.clone(), send.clone());
    }
    // The messages do not wait for the rest of the screen.
    let known = thread_on_show(s);
    if let Some(thread_id) = known.clone() {
        follow(thread_id);
    }
    crate::config::spawn(move || {
        let data = load(&client().or_kept(), &route, false);
        crate::cache::save();
        let found = match &route {
            Route::Project(_) => data.project.as_ref().map(|project| project.orchestrator_id.clone()),
            _ => None,
        };
        if send(Update::Loaded(Box::new(data)))
            && known.is_none()
            && let Some(thread_id) = found
        {
            follow(thread_id);
        }
    });
}

/// A connection with no event for this long is dead: the server says every 10 seconds that it is
/// alive (`BEAT_EVERY_MS`), so two of those did not come.
const SILENT_AFTER: Duration = Duration::from_secs(25);

/// When the last event of a connection came. `None`: silence means nothing, because a server from
/// before `Beat` says nothing while a thread is quiet.
type Heard = std::sync::Mutex<Option<std::time::Instant>>;

/// The entry that the part of the thread here starts at, once that is known: a connection that is
/// made again asks for the same part.
type From = Arc<std::sync::Mutex<Option<String>>>;

/// Follows a thread, and connects again when the connection goes silent: a Mac that changes its
/// network can hold a dead connection that never ends by itself.
fn follow_alive(
    thread_id: String,
    from: From,
    connection: Arc<AtomicU64>,
    on_page: impl Fn() -> bool + Clone + Send + 'static,
    send: impl Fn(Update) -> bool + Clone + Send + 'static,
) {
    // Counted here: the connection that was asked for last is the one that stays.
    let mut mine = connection.fetch_add(1, Ordering::SeqCst) + 1;
    crate::config::spawn(move || {
        let mut client = client();
        loop {
            let on_show = {
                let (connection, on_page) = (connection.clone(), on_page.clone());
                move || connection.load(Ordering::SeqCst) == mine && on_page()
            };
            let heard = Arc::new(Heard::new(Some(std::time::Instant::now())));
            {
                let (client, thread_id, send) = (client.clone(), thread_id.clone(), send.clone());
                let (on_show, heard, from) = (on_show.clone(), heard.clone(), from.clone());
                crate::config::spawn(move || {
                    follow_thread(&client, &thread_id, &from, &on_show, &heard, |event| on_show() && send(event));
                });
            }
            let silent = || last(&heard).is_some_and(|at| at.elapsed() >= SILENT_AFTER);
            while on_show() && !silent() {
                std::thread::sleep(SILENT_AFTER / 10);
            }
            if on_show() {
                send(Update::Link(Link::Lost));
            }
            let next = connection.compare_exchange(mine, mine + 1, Ordering::SeqCst, Ordering::SeqCst);
            if next.is_err() || !on_page() {
                return;
            }
            mine += 1;
            client = client.fresh();
        }
    });
}

fn last(heard: &Heard) -> std::sync::MutexGuard<'_, Option<std::time::Instant>> {
    heard.lock().unwrap_or_else(|broken| broken.into_inner())
}

/// The connection that brings the news of a thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Up,
    /// It ended, and is tried again.
    Lost,
    /// The server says no, and is not asked again.
    Refused,
    /// There is no such thread any more.
    Gone,
}

/// Sends the part of the thread that the person reads, then its news, while it is on show. A connection that ends (a
/// deploy restarts the server) is made again, and the server then sends that part once more.
fn follow_thread(
    client: &Client,
    thread_id: &str,
    from: &From,
    on_show: impl Fn() -> bool,
    heard: &Heard,
    send: impl Fn(Update) -> bool,
) {
    const SOONEST: Duration = Duration::from_millis(500);
    const LATEST: Duration = Duration::from_secs(10);
    let mut wait = SOONEST;
    while on_show() {
        let start = from.lock().unwrap_or_else(|broken| broken.into_inner()).clone();
        let part = Some(WatchThreadPayloadPart { from: start, before: None });
        let payload = WatchThreadPayload { thread_id: thread_id.to_owned(), beats: Some(true), part };
        *last(heard) = Some(std::time::Instant::now());
        let mut first = true;
        // What came since the server said that it starts to send what it holds.
        let mut replay = None;
        let ended = client.stream::<WatchThread>(&payload, |event| {
            wait = SOONEST;
            let first = std::mem::take(&mut first);
            let beat = matches!(event, ThreadEvent::Beat { .. });
            if first && !send(Update::Link(Link::Up)) {
                return false;
            }
            // A server that knows `Beat` starts with one.
            let beats = if first { beat } else { last(heard).is_some() };
            *last(heard) = beats.then(std::time::Instant::now);
            // An older server does not say when it has sent all, so what is here counts at once.
            let told = match &event {
                ThreadEvent::Beat { replay, .. } => {
                    *replay == Some(ThreadEventBeatReplay::Ended) || first && replay.is_none()
                }
                _ => first,
            };
            match &event {
                ThreadEvent::Beat { replay: Some(ThreadEventBeatReplay::Started), part } => {
                    replay = Some((part.clone(), Vec::new()));
                }
                ThreadEvent::Beat { replay: Some(ThreadEventBeatReplay::Ended), .. } => {
                    if let Some((part, events)) = replay.take()
                        && !send(Update::Replay(part, events))
                    {
                        return false;
                    }
                }
                _ => {}
            }
            if told && !send(Update::Settled) {
                return false;
            }
            match replay.as_mut() {
                _ if beat => on_show(),
                Some((_, events)) => {
                    events.push(event);
                    on_show()
                }
                None => send(Update::Event(Box::new(event))),
            }
        });
        // The server says no: to ask again gives the same.
        if matches!(ended, Err(RpcError::Api(_) | RpcError::Denied(_))) {
            *last(heard) = None;
            if on_show() {
                let gone = matches!(ended, Err(RpcError::Api(ApiFailure::NotFound { .. })));
                send(Update::Link(if gone { Link::Gone } else { Link::Refused }));
            }
            return;
        }
        if on_show() {
            send(Update::Link(Link::Lost));
        }
        std::thread::sleep(wait);
        wait = (wait * 2).min(LATEST);
    }
}

/// Puts the last answers where there is nothing on show, until the Api answers.
fn show_kept(data: &mut Data, kept: Data) {
    fn fill<T>(now: &mut Vec<T>, kept: Vec<T>) {
        if now.is_empty() {
            *now = kept;
        }
    }
    fill(&mut data.projects, kept.projects);
    fill(&mut data.threads, kept.threads);
    fill(&mut data.credentials, kept.credentials);
    if data.pending_memory == 0 {
        data.pending_memory = kept.pending_memory;
    }
    data.project = data.project.take().or(kept.project);
    data.person = data.person.take().or(kept.person);
    data.me = data.me.take().or(kept.me);
    data.model_settings = data.model_settings.take().or(kept.model_settings);
    data.model_efforts = data.model_efforts.take().or(kept.model_efforts);
    data.plan_usage = data.plan_usage.take().or(kept.plan_usage);
    data.usage = data.usage.take().or(kept.usage);
}

/// The threads of a project, with the checks and the reviews of their changes.
pub type ThreadRows = (Vec<ThreadSummary>, Vec<CheckSummary>, Vec<crate::generated::contract::Review>);

pub fn thread_rows(client: &Client, project_id: &str) -> Option<ThreadRows> {
    let threads = client.threads(project_id).ok()?;
    let checks = crate::issues::change_checks(client, project_id, &threads);
    let reviews = crate::reviews::of_project(client, project_id, &threads);
    Some((threads, checks, reviews))
}

/// Keeps the states in the sidebar and the Threads panel fresh while a screen is on show. `follow`
/// connects to a thread's messages again: a Mac that slept or lost its network can hold a dead
/// connection that never ends by itself. `beside`: the page next to this side has the same project,
/// so it reads the lists for both and counts in `back` when to connect again.
/// `soon`: a new project still gets its icon.
fn follow_rows(
    route: &Route,
    beside: bool,
    mut soon: bool,
    back: Arc<AtomicU64>,
    send: impl Fn(Update) -> bool + Send + 'static,
    follow: impl Fn(String) + Send + 'static,
) {
    let project_id = route.project_id().map(str::to_owned);
    let chat = matches!(route, Route::Project(_)).then(|| project_id.clone()).flatten();
    let shown = match route {
        Route::Thread(project_id, thread_id) => Some((project_id.clone(), thread_id.clone())),
        _ => None,
    };
    crate::config::spawn(move || {
        // Else a call on a dead connection waits for minutes, and nothing says that it is cut.
        let client = client().within(Duration::from_secs(30));
        let mut cut = false;
        let mut known = back.load(Ordering::SeqCst);
        let mut flows = false;
        for round in 0_u32.. {
            // The ring below the message box.
            if (chat.is_some() || shown.is_some()) && round.is_multiple_of(PLANS_EVERY) {
                send(Update::PlanUsage(glance_plan_usage(&client)));
            }
            // The Threads panel shows the page that a thread made.
            if let Some(project_id) = &chat
                && let Some(now) = crate::context::pages(&client, project_id)
            {
                send(Update::Context(project_id.clone(), crate::context::News::Pages(now)));
            }
            // Often only while a run works.
            if let Some(project_id) = &chat
                && (flows || round.is_multiple_of(WORKFLOWS_EVERY))
                && let Some(now) = crate::workflows::list(&client, project_id)
            {
                flows = crate::workflows::works(&now);
                send(Update::Workflows(project_id.clone(), crate::workflows::News::Listed(now)));
            }
            let before = now_ms();
            std::thread::sleep(if soon { ICON_EVERY } else { ROWS_EVERY });
            // Much more time went by than the pause: the Mac slept.
            cut |= now_ms() - before > 2.0 * ROWS_EVERY.as_secs_f64() * 1000.0;
            if beside {
                let now = back.load(Ordering::SeqCst);
                if std::mem::replace(&mut known, now) != now
                    && let Some((_, thread_id)) = &shown
                {
                    follow(thread_id.clone());
                }
                if !read_reviews(&client, shown.as_ref(), &send) {
                    return;
                }
                continue;
            }
            // An Api that can't be reached leaves the rows as they are.
            let Ok(projects) = client.call::<ListProjects>(&()) else {
                cut = true;
                continue;
            };
            soon = projects.iter().any(crate::layer::awaits_icon);
            let thread_id = shown.as_ref().map(|(_, thread_id)| thread_id.clone()).or_else(|| {
                let chat = projects.iter().find(|project| Some(&project.id) == chat.as_ref())?;
                Some(chat.orchestrator_id.clone())
            });
            let threads = project_id.as_ref().and_then(|project_id| thread_rows(&client, project_id));
            crate::cache::save();
            if !send(Update::Rows(projects, threads)) {
                return;
            }
            if std::mem::take(&mut cut) {
                back.fetch_add(1, Ordering::SeqCst);
                if let Some(thread_id) = thread_id {
                    follow(thread_id);
                }
            }
            if let Some(project_id) = &project_id
                && let Some(now) = crate::merging::list(&client, project_id)
            {
                send(Update::Merges(project_id.clone(), crate::merging::News::Listed(now)));
            }
            if !read_reviews(&client, shown.as_ref(), &send) {
                return;
            }
        }
    });
}

/// Reads the reviews of the thread on show and the pages about its change. False once nobody looks.
fn read_reviews(client: &Client, shown: Option<&(String, String)>, send: &impl Fn(Update) -> bool) -> bool {
    let Some((project_id, thread_id)) = shown else { return true };
    let reviews = crate::reviews::list(client, project_id, thread_id);
    // The pages about a change are those of the thread that made it.
    let read = reviews.as_deref().and_then(|all| crate::reviews::read_by(all, thread_id));
    let author = read.map_or(thread_id, |review| &review.thread_id).clone();
    let mut looks = true;
    if let Some(now) = reviews {
        looks &= send(Update::Reviews(crate::reviews::News::Listed(now)));
    }
    if let Some(now) = crate::explain::list(client, project_id, &author) {
        looks &= send(Update::Explain(crate::explain::News::Listed(now)));
    }
    looks
}

/// Sends the composer's text: a reply on a thread, a message in a project chat, or, on
/// Home, a new conversation (`Pages.ts`). The chat shows it at once.
pub fn send(s: &mut State) {
    let text = s.draft.text.trim().to_owned();
    if text.is_empty() && s.staged.is_empty() {
        return;
    }
    if thread_on_show(s).is_none() && s.route != Route::Home {
        s.send_error = Some("The chat is still loading. Try again.".into());
        return;
    }
    s.set_draft(String::new());
    let files = std::mem::take(&mut s.staged);
    let answering = s.answering.take();
    let folder = crate::folders::take(s);
    send_answer(s, text, files, answering, folder);
}

/// Sends `text` and `files` to the chat on show, or starts one from Home. The composer keeps
/// what is typed in it.
pub fn send_text(s: &mut State, text: String, files: Vec<Staged>) {
    send_answer(s, text, files, None, None);
}

fn send_answer(
    s: &mut State,
    text: String,
    files: Vec<Staged>,
    answering: Option<Answering>,
    folder: Option<crate::folders::Chosen>,
) {
    s.send_error = None;
    if s.route == Route::Home {
        crate::first::start(s, text, files, folder);
        return;
    }
    let target = match &s.route {
        Route::Thread(project_id, thread_id) => Some((project_id.clone(), thread_id.clone())),
        Route::Project(project_id) => {
            s.data.project.as_ref().map(|project| (project_id.clone(), project.orchestrator_id.clone()))
        }
        _ => None,
    };
    let Some((project_id, thread_id)) = target else { return };
    if s.data.thread.as_ref().is_some_and(|thread| thread.folder.is_some()) {
        crate::folders::look_soon();
    }
    crate::sending::start(s, project_id, thread_id, text, files, answering, folder);
}

/// Says why a message was not sent, and puts it back in the composer before what is typed there.
pub fn put_back(s: &mut State, reason: String, text: String, files: Vec<Staged>, answering: Option<Answering>) {
    s.answering = s.answering.take().or(answering);
    s.send_error = Some(reason);
    s.staged.splice(0..0, files);
    s.staged.truncate(crate::files::MAX_ATTACHMENTS);
    if !text.is_empty() {
        let typed = s.draft.text.trim();
        // A retry that fails again finds its text here already.
        if typed != text && !typed.starts_with(&format!("{text}\n\n")) {
            s.set_draft(if typed.is_empty() { text } else { format!("{text}\n\n{typed}") });
        }
    }
}

/// Who a model is for: the orchestrator (the project chat), or the threads it starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Orchestrator,
    Thread,
}

/// The model a project gives its orchestrator, or its other threads (`modelOf`).
pub fn project_model(project: &Project, role: Role) -> Option<&ModelChoice> {
    let own = project.orchestrator_model.as_ref().and_then(Option::as_ref);
    own.filter(|_| role == Role::Orchestrator).or(project.model.as_ref())
}

/// The model the thread on show gets from its project.
pub fn inherited_model(s: &State) -> Option<&ModelChoice> {
    let worker = s.data.thread.as_ref().is_some_and(|thread| thread.kind != ThreadKind::Orchestrator);
    project_model(s.data.project.as_ref()?, if worker { Role::Thread } else { Role::Orchestrator })
}

/// Puts what the Api holds into the form fields of the screen on show (and Discard).
pub fn fill_forms(s: &mut State) {
    if let (Route::ProjectSettings(_), Some(project)) = (&s.route, &s.data.project) {
        s.project_model = project.model.clone();
        s.project_effort = project.thread_effort.flatten();
        s.chat_model = project_model(project, Role::Orchestrator).cloned();
        s.project_repos = project.repositories.clone();
    }
    if s.route == Route::Preferences {
        let saved = s.data.preferences.as_ref();
        s.pref_text = rune::TextEdit::new(saved.map(|saved| saved.instructions.clone()).unwrap_or_default());
        s.pref_style = saved.map_or(ResponseStyle::Normal, |saved| saved.style);
        let kept = |value: Option<&String>| rune::TextEdit::new(value.cloned().unwrap_or_default());
        s.pref_zone = kept(saved.and_then(|saved| saved.time_zone.as_ref()));
        s.pref_commit_name = kept(saved.and_then(|saved| saved.commit_name.as_ref()));
        s.pref_commit_email = kept(saved.and_then(|saved| saved.commit_email.as_ref()));
        s.pref_preview = None;
        s.pref_notice = None;
        s.pref_seen = None;
    }
    if let Route::Environment(_) = &s.route {
        s.environment = crate::environment::Form::of(s.data.environment.as_ref());
    }
    crate::forms::fill(s);
}

/// Whether the form has another model than the project, for its threads or its chat.
pub fn models_changed(s: &State, project: &Project) -> bool {
    project.model != s.project_model || project_model(project, Role::Orchestrator) != s.chat_model.as_ref()
}

/// Saves what the person changed of the project's name, instructions, repositories, models and
/// effort. The project chat or another device can change the rest, and a Save must not undo that.
pub fn save_project(s: &mut State) {
    let Route::ProjectSettings(project_id) = s.route.clone() else { return };
    let Some(project) = s.data.project.clone() else { return };
    // Both: a chat with no model of its own would follow that of the threads.
    let other_model = models_changed(s, &project);
    let saved_effort = project.thread_effort.flatten();
    let name = s.project_name.text.trim().to_owned();
    let name = if name.is_empty() { "Untitled".to_owned() } else { name };
    let instructions = s.project_instructions.text.clone();
    let repos = (s.project_repos != project.repositories).then(|| s.project_repos.clone());
    let mut payload = UpdateProjectPayload {
        deploys: None,
        merge_method: None,
        project_messages: None,
        github_comments: None,
        thread_limit: None,
        project_id: project_id.clone(),
        name: (name != project.name).then_some(Some(name)),
        instructions: (instructions != project.instructions).then_some(Some(instructions)),
        repositories: None,
        environment_id: None,
        model: other_model.then(|| s.project_model.clone()),
        orchestrator_model: other_model.then(|| s.chat_model.clone()),
        orchestrator_effort: None,
        thread_effort: (saved_effort != s.project_effort).then_some(s.project_effort),
        pinned: None,
        icon: None,
        hue: None,
    };
    save_form(s, move |client| {
        if let Some(repos) = repos {
            // The list is saved whole, so the changes go on top of the one that the server has now.
            let now = client.call::<GetProject>(&GetProjectPayload { project_id })?;
            let list = crate::forms::on_top_of(&project.repositories, &repos, now.repositories);
            payload.repositories = Some(Some(list));
        }
        client.call::<UpdateProject>(&payload).map(drop)
    });
}

/// Runs the Save of a project settings page. What is typed stays when it fails.
pub fn save_form(s: &mut State, job: impl FnOnce(&Client) -> Result<(), RpcError> + Send + 'static) {
    if s.form_save.runs() {
        return;
    }
    s.form_save = FormSave::Saving;
    s.form_refused = None;
    run_job(s, |client| Update::FormSaved(job(client)));
}

/// Runs `job` against the Api off the UI thread, then loads the screen again.
pub fn run_then_reload(s: &mut State, job: impl FnOnce(&Client) -> bool + Send + 'static) {
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker, route) = (s.live.sender.clone(), s.live.waker.clone(), s.route.clone());
    crate::config::spawn(move || {
        if !job(&client()) {
            eprintln!("Farstep: the Api refused a change");
        }
        if sender.send((generation, Update::Open(route))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Runs `job` against the Api off the UI thread and hands its result to `poll`. A result
/// that lands after the owner left the screen is dropped.
pub fn run_job(s: &mut State, job: impl FnOnce(&Client) -> Update + Send + 'static) {
    run_jobs(s, |client, send| {
        send(job(client));
    });
}

/// `run_job` for work with more than one result. Its `send` says whether the owner is still on
/// the screen.
pub fn run_jobs(s: &mut State, job: impl FnOnce(&Client, &dyn Fn(Update) -> bool) + Send + 'static) {
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker, current) = (s.live.sender.clone(), s.live.waker.clone(), s.live.generation.clone());
    crate::config::spawn(move || {
        job(&client(), &|update| {
            if sender.send((generation, update)).is_ok()
                && let Some(wake) = &waker
            {
                wake();
            }
            current.load(Ordering::SeqCst) == generation
        });
    });
}

/// Saves the Cloudflare Access service token; an empty ID clears it (`SaveAccessToken`).
pub fn save_access(s: &mut State) {
    let id = s.access_id.text.trim().to_owned();
    let secret = s.access_secret.text.trim().to_owned();
    let mut saved = crate::config::read();
    if id.is_empty() {
        saved.here.access_client_id = None;
        saved.here.access_client_secret = None;
    } else {
        saved.here.access_client_id = Some(id);
        if !secret.is_empty() {
            saved.here.access_client_secret = Some(secret);
        }
    }
    s.access_secret = rune::TextEdit::default();
    s.device_notice = Some(match crate::config::write(&saved) {
        Ok(()) => "Saved.".into(),
        Err(e) => format!("Could not save: {e}"),
    });
    navigate(s, s.route.clone());
}

/// Saves a pasted owner token (Return in the token field in Connection details).
pub fn save_token(s: &mut State) {
    let token = s.token_edit.text.trim().to_owned();
    if token.is_empty() {
        return;
    }
    let mut saved = crate::config::read();
    saved.here.token = Some(token);
    s.device_notice = Some(match crate::config::write(&saved) {
        Ok(()) => "Signed in.".into(),
        Err(e) => format!("Could not save: {e}"),
    });
    s.show_token = false;
    navigate(s, s.route.clone());
}

/// Approves or rejects a worker's change to general memory. The card goes at once; if the
/// Api refuses, the screen loads again and the card comes back.
pub fn resolve_pending(s: &mut State, id: String, approve: bool) {
    s.data.pending.retain(|change| change.id != id);
    s.data.pending_memory = s.data.pending.len();
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker, route) = (s.live.sender.clone(), s.live.waker.clone(), s.route.clone());
    crate::config::spawn(move || {
        if client().call::<ResolvePendingMemory>(&ResolvePendingMemoryPayload { id, approve }).is_ok() {
            return;
        }
        if sender.send((generation, Update::Open(route))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Uploads the files into the thread's attachments folder, then sends the message.
pub fn deliver(
    client: &Client,
    project_id: &str,
    thread_id: String,
    request_id: String,
    text: &str,
    files: &[Staged],
    answering: Option<&Answering>,
) -> Result<(), String> {
    let attachments = if files.is_empty() { None } else { Some(crate::files::upload(project_id, &thread_id, files)?) };
    let reply_to = answering.map(|answering| answering.id.clone());
    hand_over(
        client,
        &SendMessagePayload { thread_id, text: text.to_owned(), request_id, attachments, reply_to, aside: None },
    )
}

/// Sends a message, and again on a new connection when it fails: the connection can be dead, or the
/// server restarts for an update. The server takes a message with the same request id once.
pub fn hand_over(client: &Client, message: &SendMessagePayload) -> Result<(), String> {
    const TRIES: u32 = 3;
    const PATIENCE: Duration = Duration::from_secs(20);
    let mut client = client.clone().within(PATIENCE);
    let mut tries = 1;
    loop {
        let error = match client.call::<SendMessage>(message) {
            Ok(()) => return Ok(()),
            Err(error) => error,
        };
        if tries == TRIES || matches!(error, RpcError::Denied(_)) {
            let why = match error {
                RpcError::Api(ApiFailure::Invalid { message }) => message,
                RpcError::Transport(_) => "Farstep did not answer. Check the connection.".to_owned(),
                RpcError::Denied(_) => "Farstep refused your sign-in.".to_owned(),
                other => other.to_string(),
            };
            return Err(format!("The message could not be sent. {why}"));
        }
        std::thread::sleep(Duration::from_millis(500) * tries);
        tries += 1;
        client = client.fresh();
    }
}

/// An id for one message, so that a repeat of the call does not send it twice.
pub fn request_id() -> String {
    format!("mac-{}-{}", now_ms() as u64, NEXT_REQUEST.fetch_add(1, Ordering::Relaxed))
}

/// A message with a request id of its own.
pub fn message(thread_id: String, text: String, attachments: Option<Vec<Attachment>>) -> SendMessagePayload {
    SendMessagePayload { thread_id, text, request_id: request_id(), attachments, reply_to: None, aside: None }
}

/// Sends a message that the person agreed to. Blocking: runs off the UI thread.
pub fn send_as_person(client: &Client, thread_id: String, text: String) -> bool {
    client.call::<SendMessage>(&message(thread_id, text, None)).is_ok()
}

/// Adds files to the composer, within the attachment limits.
pub fn stage_files(s: &mut State, paths: &[std::path::PathBuf]) {
    let (kept, error) = crate::files::stage(paths, s.staged.len(), now_ms());
    s.staged.extend(kept);
    s.send_error = error;
    crate::pictures::ask(s);
}

/// An image can also have a text or URL representation. Take just the picture.
/// False leaves ordinary text paste to the editor.
pub fn stage_pasted(s: &mut State, pasted: &rune::ClipboardContent) -> bool {
    use crate::files::{MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, PASTED_TEXT_LIMIT};
    if s.draft.text.trim_start().starts_with('!') {
        return false;
    }
    // Finder can offer a preview of just the first of several copied images.
    let paths = pasted.files();
    if !paths.is_empty()
        && paths.iter().all(|path| {
            crate::files::IMAGE_TYPES.contains(&crate::files::content_type(path).as_str()) && path.is_file()
        })
    {
        stage_files(s, paths);
        return true;
    }
    let image = pasted.image();
    let bytes = if let Some(image) = image {
        if s.staged.len() >= MAX_ATTACHMENTS {
            s.send_error = Some(format!("Attach at most {MAX_ATTACHMENTS} files."));
            return true;
        }
        if image.png().len() as u64 > MAX_ATTACHMENT_BYTES {
            s.send_error = Some(format!("Pasted image is over {} MB.", MAX_ATTACHMENT_BYTES / 1_000_000));
            return true;
        }
        image.png()
    } else {
        if s.staged.len() >= MAX_ATTACHMENTS || pasted.text().encode_utf16().count() <= PASTED_TEXT_LIMIT {
            return false;
        }
        pasted.text().as_bytes()
    };
    match crate::files::write_pasted(bytes, image.is_some(), &s.staged, &request_id()) {
        Ok(path) => stage_files(s, &[path]),
        Err(_) if image.is_none() => return false,
        Err(e) => s.send_error = Some(format!("Could not paste the image: {e}")),
    }
    true
}

/// Opens the system file dialog for the composer's + button.
pub fn pick_files(s: &mut State, tx: &mut rune::Tx) {
    let right = s.right;
    let options = rune::FileDialogOptions { title: "Add files or images".into(), ..Default::default() };
    tx.open_files(options, move |s: &mut State, result, _| {
        on_side(s, right, |s| match result {
            Ok(Some(paths)) => stage_files(s, &paths),
            Ok(None) => {}
            Err(e) => s.send_error = Some(format!("Could not open the file dialog: {e}")),
        });
    });
}

fn image_cache(s: &mut State) -> &rune::ImageCache {
    let waker = s.live.waker.clone().unwrap_or_else(|| Arc::new(|| {}));
    s.images.get_or_insert_with(|| rune::ImageCache::new(waker))
}

/// Where a site's icon comes from: Google's favicon service, by host name only, as in the
/// web app (`faviconOf`). A site with no icon answers 404, and its first letter stays.
/// A card's picture (a team logo, a map tile) comes from its own address; the map's tile
/// server asks each app to name itself.
fn fetch_favicon(host: &str) -> Option<Vec<u8>> {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(8))).build().into();
    let url = match crate::card::is_card_image(host) {
        true => host.to_owned(),
        false => format!("https://www.google.com/s2/favicons?sz=64&domain={host}"),
    };
    let asked = agent.get(url).header("User-Agent", "Farstep (farstep.dev)");
    asked.call().ok()?.body_mut().with_config().limit(512 * 1024).read_to_vec().ok()
}

/// Reads the facts of the card in block `id` again from their source, with no model turn.
pub fn refresh_card(s: &mut State, id: &str, card: &crate::card::Card, input: &str) {
    let Some(payload) = crate::card::request_of(card, input) else { return };
    if !s.cards_busy.insert(id.to_owned()) {
        return;
    }
    let id = id.to_owned();
    // Sent as generation 0: the answer counts on any screen.
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let read = client().call::<RefreshCard>(&payload).ok().map(|read| (read.output, read.at.0));
        if sender.send((0, Update::Card(id, read))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Cards whose facts still change (a live game, a forecast) read them again by themselves
/// while their chat is on show in a window.
fn track_cards(s: &mut State, tx: &mut rune::Tx) {
    if s.live.waker.is_none() {
        return;
    }
    let mut due = Vec::new();
    for (id, card, at, input) in crate::ui::cards_on_show(s) {
        let (card, at) = s.cards.get(id).map_or((card, *at), |(card, at)| (card, *at));
        let Some(pace) = crate::card::pace_of(card) else { continue };
        tx.wake_after(Duration::from_secs_f64(pace / 1000.0));
        if crate::card::is_due(card, at, now_ms()) && !s.cards_failed.contains(id) {
            due.push((id.clone(), card.clone(), input.clone()));
        }
    }
    for (id, card, input) in due {
        refresh_card(s, &id, &card, &input);
    }
}

/// Fetches the site icons the steps on show need and do not have yet.
pub fn ask_favicons(s: &mut State, wait: bool) {
    if !matches!(s.route, Route::Thread(..) | Route::Project(_)) {
        return;
    }
    let is_host =
        |host: &String| host.contains('.') && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    let wanted: Vec<String> = crate::ui::favicon_hosts(s)
        .into_iter()
        .map(|host| if crate::card::is_card_image(&host) { host } else { host.to_lowercase() })
        .filter(|host| crate::card::is_card_image(host) || is_host(host))
        .filter(|host| !s.favicons_asked.contains(host))
        .collect();
    for host in wanted {
        if !s.favicons_asked.insert(host.clone()) {
            continue;
        }
        if wait {
            // Headless scenes draw once: fetch and decode now.
            if let Some(bytes) = fetch_favicon(&host) {
                let image = image_cache(s).load(bytes);
                let _ = image.wait();
                s.favicons.insert(host, image);
            }
            continue;
        }
        let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
        crate::config::spawn(move || {
            if let Some(bytes) = fetch_favicon(&host)
                && sender.send((0, Update::Favicon(host, bytes))).is_ok()
                && let Some(wake) = &waker
            {
                wake();
            }
        });
    }
}

static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);

/// `AppSpec::poll`: the page under a window goes on like the one on show.
pub fn poll(s: &mut State, clock: f64, tx: &mut rune::Tx) -> bool {
    crate::forms::follow(s);
    let signed_in = crate::deployments::poll(s);
    crate::update::when_idle(s, tx);
    crate::update::when_pressed(s, tx);
    crate::beside::follow(s);
    let under = crate::window::on_page(s, |s| poll_sides(s, clock, tx));
    let version = crate::version::track(s);
    let backups = crate::backups::track(s);
    let sides = poll_sides(s, clock, tx);
    let closed = crate::sending::poll_closed(s, tx);
    let viewer = crate::screen::track_layer(s, tx);
    crate::beside::arrive(s, tx);
    crate::trail::note(s);
    crate::place::note(s, tx);
    let read = note_read(s);
    crate::dock::show(s);
    read || sides || closed || viewer || under || signed_in || version || backups
}

/// `App::on_focus`. The next `poll` marks what is on show as read.
pub fn focused(s: &mut State, focused: bool, tx: &mut rune::Tx) {
    s.behind = !focused;
    crate::notices::focused(focused);
    tx.wake_after(Duration::ZERO);
}

/// The unread answer of a thread that is on show in the front window: the person has seen it.
fn note_read(s: &mut State) -> bool {
    if s.behind {
        return false;
    }
    let mut changed = false;
    for right in [false, true] {
        let side = s.side(right);
        // What is on show can come from the cache, without the answer.
        let shows = matches!(side.route, Route::Thread(..) | Route::Project(_));
        let thread = side.data.thread.as_ref().filter(|_| side.read && shows);
        let Some((thread_id, until)) = thread.and_then(|thread| Some((thread.id.clone(), thread.unread?))) else {
            continue;
        };
        for right in [false, true] {
            let side = s.side(right);
            let known = side.data.threads.iter_mut().chain(&mut side.data.thread);
            known.filter(|thread| thread.id == thread_id).for_each(|thread| thread.unread = None);
        }
        // The sidebar and the inbox are of the page.
        on_side(s, false, |s| crate::inbox::read_answer(s, thread_id, until));
        changed = true;
    }
    changed
}

/// Both sides, then where the right side sends the page.
fn poll_sides(s: &mut State, clock: f64, tx: &mut rune::Tx) -> bool {
    let mut changed = false;
    for right in [false, true] {
        if s.right == right || s.beside.is_some() {
            changed |= on_side(s, right, |s| poll_side(s, clock, tx));
        }
    }
    let goes = s.goes.take().or_else(|| s.beside.as_mut().and_then(|other| other.goes.take()));
    match goes {
        // A fork opens in the place of its thread.
        Some(route @ Route::Thread(..)) => crate::beside::go(s, route),
        // The thread beside was deleted.
        Some(_) => crate::beside::close(s),
        None => {}
    }
    if changed {
        crate::beside::close_own_chat(s);
    }
    changed
}

type Lists = ThreadRows;

fn show_rows(data: &mut Data, projects: Vec<Project>, threads: Option<Lists>) {
    // The page's head shows the same icon as the sidebar.
    if let Some(open) = &mut data.project
        && let Some(now) = projects.iter().find(|project| project.id == open.id)
    {
        open.icon = now.icon;
    }
    data.projects = projects;
    if let Some(rows) = threads {
        crate::merging::show_threads(data, rows);
    }
}

/// Whether a list that is read again and again came as it is on show, on both sides.
fn is_known(s: &State, update: &Update) -> bool {
    let sides = || std::iter::once(s).chain(s.beside.as_deref().filter(|other| other.right));
    match update {
        Update::Rows(projects, threads) => sides().all(|side| {
            let same = |(threads, checks, reviews): &Lists| {
                side.data.threads == *threads
                    && side.data.change_checks == *checks
                    && side.data.change_reviews == *reviews
            };
            side.data.projects == *projects && threads.as_ref().is_none_or(same)
        }),
        Update::Merges(id, crate::merging::News::Listed(now)) => sides()
            .filter(|side| side.route.project_id() == Some(id.as_str()))
            .all(|side| side.data.merges.as_ref() == Some(now)),
        Update::Context(_, crate::context::News::Pages(now)) => s.context.pages == *now,
        Update::Workflows(_, crate::workflows::News::Listed(now)) => s.workflows.list.as_ref() == Some(now),
        Update::Reviews(crate::reviews::News::Listed(now)) => s.data.reviews == *now,
        Update::Explain(crate::explain::News::Listed(now)) => s.data.explanations == *now,
        Update::Inbox(crate::inbox::News::Listed(now)) => s.inbox.now.as_ref() == Some(now),
        _ => false,
    }
}

/// Applies what the loaders of one side sent since the last frame.
fn poll_side(s: &mut State, clock: f64, tx: &mut rune::Tx) -> bool {
    autosave(s, tx);
    let current = s.live.generation.load(Ordering::SeqCst);
    let mut changed = crate::sending::poll_left(s);
    while let Ok((generation, update)) = s.live.inbox.try_recv() {
        if is_known(s, &update) {
            // Nothing to apply, but the times on show go on.
            changed |= crate::ages::is_old(s, now_ms());
            continue;
        }
        if let Update::Picture(key, result) = update {
            crate::pictures::take(s, key, result);
            changed = true;
            continue;
        }
        // An upload can outlast a reload of the chat.
        if let Update::Context(id, news) = update {
            changed = true;
            crate::context::take(s, &id, news);
            continue;
        }
        if let Update::Principles(id, news) = update {
            changed = true;
            crate::principles::take(s, id, news);
            continue;
        }
        if let Update::FormSaved(result) = update {
            changed = true;
            match result {
                Ok(()) => {
                    s.form_save = FormSave::Reading;
                    // Saved, and not in what the server gives back.
                    s.environment.values.clear();
                    s.environment.back.clear();
                    let route = s.route.clone();
                    navigate(s, route);
                }
                Err(error) => {
                    s.form_save = FormSave::Failed;
                    s.form_refused = match error {
                        RpcError::Api(ApiFailure::Invalid { message }) => Some(message),
                        _ => None,
                    };
                }
            }
            continue;
        }
        if let Update::AutoNotice(id, result) = update {
            changed = true;
            crate::auto_notice::take(s, &id, result);
            continue;
        }
        if let Update::Issues(id, news) = update {
            changed = true;
            crate::issues::take(s, &id, news);
            continue;
        }
        if let Update::Workflows(id, news) = update {
            changed = true;
            crate::workflows::take(s, &id, news);
            continue;
        }
        if let Update::Merges(id, news) = update {
            changed = true;
            crate::merging::take(s, &id, news);
            continue;
        }
        // It is of all projects: any screen shows its number.
        if let Update::Inbox(news) = update {
            changed = true;
            crate::inbox::take(s, news);
            continue;
        }
        // The form can be in a chat that is not on show now.
        if let Update::InputFailed(id) = update {
            let answering = s.inputs.entry(id).or_default();
            answering.sent = false;
            answering.error = Some("Could not send the answer.".into());
            changed = true;
            continue;
        }
        // A card can be in a chat that is not on show now.
        if let Update::Card(id, read) = update {
            s.cards_busy.remove(&id);
            match read.and_then(|(output, at)| Some((crate::card::card_of(&output)?, at))) {
                Some(fresh) => {
                    s.cards_failed.remove(&id);
                    s.cards.insert(id, fresh);
                }
                None => {
                    s.cards_failed.insert(id);
                }
            }
            ask_favicons(s, false);
            changed = true;
            continue;
        }
        if let Update::Favicon(host, bytes) = update {
            let image = image_cache(s).load(bytes);
            s.favicons.insert(host, image);
            changed = true;
            continue;
        }
        // A sign-in is not tied to the screen it started on.
        if let Update::Connected(card, result) = update {
            changed = true;
            match result {
                Ok(()) => {
                    s.connect.remove(&card);
                    let route = s.route.clone();
                    navigate(s, route);
                }
                // Cancel leaves no reason.
                Err(reason) if reason.is_empty() => {
                    s.connect.remove(&card);
                }
                Err(reason) => {
                    if let Some(connect) = s.connect.get_mut(&card) {
                        connect.error = Some(reason);
                    }
                }
            }
            continue;
        }
        // Nor does a message on its way: one that was not sent goes back to its own chat.
        if let Update::Sending(id, news) = update {
            changed = true;
            crate::sending::take(s, &id, news);
            continue;
        }
        // The person can go to another page while the server makes the chat.
        if let Update::First(id, news) = update {
            changed = true;
            crate::first::take(s, &id, news);
            continue;
        }
        if generation != current {
            continue;
        }
        match update {
            Update::Connected(..) | Update::Sending(..) | Update::First(..) => {}
            Update::Loaded(data) => {
                let before = std::mem::replace(&mut s.data, *data);
                s.data.plan_usage = s.data.plan_usage.take().or(before.plan_usage);
                // The messages, kept or already from the server, are not part of a load. Without
                // the project, the person may not see them any more.
                if s.data.project.is_some() {
                    s.data.entries = before.entries;
                    s.data.part = before.part;
                    s.data.making = before.making;
                    if s.read {
                        s.data.thread = before.thread.or(s.data.thread.take());
                    }
                }
                crate::merging::mark(&mut s.data);
                crate::window::tell_page(s);
                fill_forms(s);
                crate::review::open_asked(s);
                if s.form_save == FormSave::Reading {
                    s.form_save = FormSave::Saved;
                }
            }
            Update::Settled => s.settled = true,
            Update::Link(link) => {
                if s.settled && s.link == Link::Up {
                    s.link_since = now_ms();
                }
                s.link = link;
            }
            Update::Event(event) => {
                let state = |s: &State| s.data.thread.as_ref().map(|thread| thread.state);
                let before = state(s).filter(|_| s.read);
                s.read = true;
                apply(&mut s.data, *event);
                crate::review::open_asked(s);
                if before.is_some() && before != state(s) {
                    crate::merging::refresh(s);
                }
            }
            Update::Replay(part, events) => {
                s.read = true;
                let again = s.settled;
                crate::place::apply_replay(&mut s.data, part, events, again);
                crate::place::starts_at(s);
                crate::review::open_asked(s);
            }
            Update::Older(page) => crate::place::take(s, tx, page),
            Update::Rows(projects, threads) => {
                // The thread beside the page does not ask for the same lists.
                if let Some(other) = s.beside.as_mut().filter(|other| other.right) {
                    show_rows(&mut other.data, projects.clone(), threads.clone());
                    other.now = now_ms();
                }
                show_rows(&mut s.data, projects, threads);
            }
            Update::AllThreads(threads) => {
                s.data.all_threads = threads.or(s.data.all_threads.take()).or(Some(Vec::new()));
            }
            Update::Document(id, news) => crate::document::take(s, &id, news),
            Update::Tabs(result) => crate::page::take(s, result),
            Update::PageDeleted(id, result) => crate::page::deleted(s, &id, result),
            Update::Plugins(news) => crate::plugins::take(s, news),
            Update::Edits(news) => crate::edits::take(s, news),
            Update::KeyGiven(id, problem) => crate::secrets::given(s, &id, problem),
            Update::Reviews(news) => crate::reviews::take(s, news),
            Update::Bindings(result) => crate::environment::bindings(s, result),
            Update::InForce(news) => crate::in_force::take(s, tx, news),
            Update::Explain(news) => crate::explain::take(s, news),
            Update::Pulls(news) => crate::pulls::take(s, news),
            Update::Attempts(news) => crate::attempts::take(s, news),
            Update::Inspected(news) => crate::inspector::take(s, news),
            Update::Review(news) => crate::review::take(s, news),
            Update::Browser(news) => crate::workspace_browser::take(s, tx, news),
            Update::SideChat(news) => crate::side_chat::take(s, tx, news),
            Update::ProjectMade(id, result) => crate::projects::made(s, &id, result),
            Update::Repos(news) => {
                if let Some(picker) = crate::repos::picker(s) {
                    picker.take(news);
                }
            }
            Update::Models(credentials, settings) => {
                s.data.credentials = credentials;
                s.data.model_settings = settings.or(s.data.model_settings.take());
            }
            Update::Copied(route, unsent) => {
                s.copying_chat = false;
                if let Some(text) = unsent {
                    crate::drafts::keep(s, &route, text, Vec::new(), None);
                }
                if s.right { s.goes = Some(route) } else { navigate(s, route) }
            }
            Update::Open(route) if s.right && route != s.route => s.goes = Some(route),
            Update::Open(route) => navigate(s, route),
            Update::Picture(..)
            | Update::Favicon(..)
            | Update::Card(..)
            | Update::InputFailed(..)
            | Update::Context(..)
            | Update::Principles(..)
            | Update::FormSaved(..)
            | Update::AutoNotice(..)
            | Update::Issues(..)
            | Update::Workflows(..)
            | Update::Merges(..)
            | Update::Inbox(..) => {}
            Update::GitHubStarted(started) => {
                s.integrations.github_busy = None;
                match started {
                    Ok(url) => {
                        // GitHub asks the owner to confirm the App there; the page says to come back.
                        let _ = tx.open_url_redacted(&url);
                        s.integrations.github_start = Some(url);
                    }
                    Err(reason) => s.integrations.github_notice = Some(reason),
                }
            }
            Update::Memory(result) => crate::memory::saved(s, result),
            Update::MemoryVersions(path, versions) => {
                if s.memory.selected.as_deref() == Some(path.as_str()) {
                    s.memory.versions = versions;
                }
            }
            Update::MemoryVersion(commit, content) => {
                if s.memory.picked.as_deref() == Some(commit.as_str()) {
                    s.memory.version = Some((commit, content));
                }
            }
            Update::MemoryRestored(result) => {
                s.memory.busy = false;
                s.memory.picked = None;
                s.memory.version = None;
                match result {
                    Ok((files, activity, versions)) => {
                        crate::memory::store(s, files, activity);
                        s.memory.versions = versions;
                        s.memory.history_notice = Some("Restored as a new version.");
                    }
                    Err(()) => s.memory.history_notice = Some("Could not restore."),
                }
            }
            Update::GitHub(status) => {
                s.integrations.github_busy = None;
                match status {
                    Ok(status) => s.data.github = Some(Ok(status)),
                    Err(reason) => s.integrations.github_notice = Some(reason),
                }
            }
            Update::LinearStarted(started) => {
                s.integrations.linear_busy = None;
                match started {
                    Ok(url) => {
                        let _ = tx.open_url_redacted(&url);
                        s.integrations.linear_start = Some(url);
                    }
                    Err(reason) => s.integrations.linear_notice = Some(reason),
                }
            }
            Update::Linear(status, close) => {
                s.integrations.linear_busy = None;
                match status {
                    Ok(status) => {
                        s.data.linear = Some(Ok(status));
                        if close {
                            crate::integrations::close_linear_form(s);
                        }
                    }
                    Err(reason) => s.integrations.linear_notice = Some(reason),
                }
            }
            Update::TakenBack(text, answering) => {
                s.answering = s.answering.take().or(answering);
                let typed = s.draft.text.trim();
                s.set_draft(if typed.is_empty() { text } else { format!("{text}\n\n{typed}") });
            }
            Update::SkillsDone(Ok(())) => {
                crate::forms::sent(s, true);
                s.page_is_old = true;
                s.skills_uploading = false;
                close_skills_editor(s);
                let route = s.route.clone();
                navigate(s, route);
            }
            Update::SkillsDone(Err(reason)) | Update::SettingsText(Err(reason)) => {
                crate::forms::sent(s, false);
                s.skills_uploading = false;
                s.skills_notice = Some(reason);
            }
            Update::ControlsSaved(Some(view)) => {
                s.data.controls = Some(*view);
                s.controls_error = None;
                s.page_is_old = true;
            }
            Update::ModelsSaved(failed) => crate::models::saved(s, failed),
            Update::ProviderModels(provider, read) => crate::models::lists_read(s, provider, read.map(|read| *read)),
            Update::PreferencesSaved(Ok(saved)) => {
                s.data.preferences = Some(saved);
                s.pref_notice = Some(Ok(()));
            }
            Update::PreferencesSaved(Err(reason)) => s.pref_notice = Some(Err(reason)),
            Update::Account(result) => crate::account::settled(s, result),
            Update::Cloudflare(result) => crate::integrations::cloudflare_answered(s, result),
            Update::CostRead(cost) => s.cost.cost = Some(cost),
            Update::CostChanged(answer) => crate::cost::answered(s, answer),
            Update::PlanUsage(plans) => {
                s.usage_refreshing = false;
                if let Some(plans) = plans {
                    s.data.plan_usage = Some(plans);
                }
            }
            Update::ApprovalFailed(id) => {
                s.approvals_sent.remove(&id);
                s.approval_error = Some((id, "Could not send the answer. Try again.".into()));
            }
            Update::Shared(result) => {
                if let Some(sheet) = s.share.as_mut() {
                    sheet.loading = false;
                    sheet.copied = false;
                    match result {
                        Ok(link) => {
                            sheet.link = link;
                            sheet.notice = None;
                        }
                        Err(()) => sheet.notice = Some("Could not reach the server. Try again.".into()),
                    }
                }
            }
            Update::ControlsSaved(None) => s.controls_error = Some("Could not save. Try again.".into()),
            Update::SettingsText(Ok(text)) => {
                crate::forms::read_settings(s, &text);
                s.settings_text = rune::TextEdit::new(text);
                s.skills_editor = SkillsEditor::Settings;
                crate::forms::fill_skills(s);
                s.skills_notice = None;
            }
            Update::SendFailed(reason, text, files) => {
                s.copying_chat = false;
                put_back(s, reason, text, files, None);
            }
            Update::Preview(path, news) => crate::preview::take(s, tx, &path, news),
            Update::Suggested(after, text) => s.suggestion = Some((after, text)),
            Update::Catalog(catalog) => crate::slash::got_catalog(s, catalog),
            Update::Paths(paths) => crate::slash::got_paths(s, paths),
            Update::PromptText(text) => crate::slash::got_prompt(s, tx, text),
            Update::PromptValues(at, text, values) => crate::slash::got_values(s, at, &text, values),
            Update::ChatDeleted(id) => crate::layer::chat_deleted(s, &id),
            Update::SwitchRefused(id, switch, was) => crate::layer::switch_refused(s, &id, switch, was),
            Update::Heard(result) => {
                // Cancelled while the model was writing: the words are not wanted any more.
                if matches!(s.voice, Voice::Hearing) {
                    s.voice = Voice::Idle;
                    match result {
                        Ok(text) => {
                            s.set_draft(with_heard(&s.draft.text, &text));
                            tx.focus(s.at("composer"), false);
                        }
                        Err(reason) => s.send_error = Some(reason),
                    }
                }
            }
        }
        changed = true;
    }
    crate::first::show(s);
    crate::sending::settle(s);
    crate::layer::suggest(s);
    crate::slash::track(s);
    crate::place::track(s, tx, changed);
    changed |= crate::find::track(s, tx);
    let copied = s.copied.as_ref().is_some_and(|(_, at)| now_ms() - at > COPIED_MS);
    if copied {
        s.copied = None;
    }
    // Asked first: a sooner wake below takes its place, and each poll asks again.
    track_cards(s, tx);
    crate::plugins::track(s, tx);
    changed |= crate::mcp_app::track(s, tx);
    changed |= crate::page::track(s, tx);
    changed |= crate::screen::track_panel(s, tx);
    crate::edits::track(s);
    crate::pulls::track(s, tx);
    crate::inspector::track(s, tx);
    // The working time goes on by itself.
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    // The times in the list of what runs in the background count up, also when the agent rests.
    // So do the times of a review and of a check on the card of their change.
    let reviewed = s.data.reviews.iter().any(|review| crate::reviews::is_running(review, now_ms()));
    let checked = crate::pulls::counts(s);
    let ticks = ((working || reviewed || checked || s.background_open) && thread_on_show(s).is_some())
        || crate::first::waits(s);
    if ticks {
        tx.wake_after(Duration::from_secs(1));
        changed |= now_ms() - s.now >= 1000.0;
    }
    // The line that says that the thread loads comes after a moment.
    if loading_text(s).is_some() {
        let left = s.link_since + SLOW_MS - now_ms();
        if left > 0.0 {
            tx.wake_after(Duration::from_millis(left as u64 + 10));
        } else {
            changed |= !loads_slowly(s);
        }
    }
    changed |= copied;
    if changed {
        s.now = now_ms();
        crate::secrets::meet(s, tx);
        crate::pictures::ask(s);
        // A press that opens a step, and a card that was read again, ask by themselves.
        let background = s.data.thread.as_ref().and_then(|thread| thread.background.clone());
        let now = Some((s.data.entries.stamp(), s.all_steps, background));
        if s.favicons_of != now {
            s.favicons_of = now;
            ask_favicons(s, false);
        }
    }
    crate::pictures::track(s, tx);
    let metered = meter_voice(s, clock, tx);
    let (more_text, text_next) = crate::reveal::track(&mut s.answer, &s.data.entries, clock);
    let (opened, open_next) = s.opening.track(s.read && !crate::first::unsent(s), clock);
    if opened {
        crate::transcripts::keep(s);
    }
    for next in [text_next, open_next] {
        match next {
            // Zero is the next frame of the display.
            crate::reveal::Next::Frame => tx.wake_after(std::time::Duration::ZERO),
            crate::reveal::Next::After(seconds) => tx.wake_after(std::time::Duration::from_secs_f64(seconds)),
            crate::reveal::Next::Nothing => {}
        }
    }
    changed || more_text || opened || metered
}

/// A load that takes longer than this says so. A quick one would only flash.
const SLOW_MS: f64 = 1000.0;

fn loads_slowly(s: &State) -> bool {
    s.now - s.link_since >= SLOW_MS
}

fn loading_text(s: &State) -> Option<&'static str> {
    // A new chat has its own line until its agent starts.
    if s.settled && s.link == Link::Up || crate::first::waits(s) || thread_on_show(s).is_none() {
        return None;
    }
    Some(match s.link {
        Link::Lost => "No connection. Trying again",
        // A box says it (`ui/failed.rs`).
        Link::Refused | Link::Gone => return None,
        Link::Up if s.data.entries.is_empty() => "Loading thread",
        Link::Up => "Loading new messages",
    })
}

/// The last line of a chat that is not all here yet, or gets no news (`loadingLine`).
pub fn loading_line(s: &State) -> Option<&'static str> {
    loading_text(s).filter(|_| loads_slowly(s))
}

/// `text` added to the end of `draft` (`withHeard`).
fn with_heard(draft: &str, text: &str) -> String {
    if draft.trim().is_empty() { text.to_owned() } else { format!("{} {text}", draft.trim_end()) }
}

/// True when the space has the credential a transcription model is reached with (`hearsWith`).
pub fn hears(s: &State) -> bool {
    s.data.credentials.iter().any(|credential| {
        credential.provider == Provider::OpenrouterKey && credential.status != CredentialStatus::Failed
    })
}

/// The microphone button: starts to record.
pub fn start_voice(s: &mut State, tx: &mut rune::Tx) {
    if !matches!(s.voice, Voice::Idle) {
        return;
    }
    s.send_error = None;
    match crate::audio::start() {
        Ok(recording) => {
            s.voice = Voice::Recording(recording, Vec::new(), 0.0);
            tx.wake_after(std::time::Duration::ZERO);
        }
        Err(reason) => s.send_error = Some(reason),
    }
}

/// Drops the recording, or the words a model is still writing out.
pub fn cancel_voice(s: &mut State) {
    s.voice = Voice::Idle;
}

/// Done: stops the microphone and sends the clip to the transcription model.
pub fn finish_voice(s: &mut State) {
    let Voice::Recording(recording, ..) = std::mem::replace(&mut s.voice, Voice::Idle) else { return };
    let clip = match recording.finish() {
        Ok(Some(clip)) => clip,
        Ok(None) => return,
        Err(reason) => {
            s.send_error = Some(reason);
            return;
        }
    };
    s.voice = Voice::Hearing;
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let payload = TranscribeSpeechPayload { audio: crate::audio::base64(&clip), content_type: "audio/wav".into() };
        let heard = match client().call::<TranscribeSpeech>(&payload) {
            Ok(heard) if heard.text.is_empty() => Err("No speech heard.".to_owned()),
            Ok(heard) => Ok(heard.text),
            Err(_) => Err("Your words could not be written out.".to_owned()),
        };
        if sender.send((generation, Update::Heard(heard))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// While the microphone records: one more bar for the meter every `METER_STEP`, and the
/// end of a recording that reached its longest.
fn meter_voice(s: &mut State, clock: f64, tx: &mut rune::Tx) -> bool {
    let Voice::Recording(recording, levels, last) = &mut s.voice else { return false };
    if recording.seconds() >= crate::audio::LONGEST_SECONDS {
        finish_voice(s);
        return true;
    }
    tx.wake_after(std::time::Duration::from_secs_f64(METER_STEP));
    if clock - *last < METER_STEP {
        return false;
    }
    *last = clock;
    levels.push(recording.level());
    if levels.len() > METER_BARS {
        levels.remove(0);
    }
    true
}

/// One `WatchThread` event. A stream starts by replaying the thread, so entries already held
/// keep their place.
pub fn apply(data: &mut Data, event: ThreadEvent) {
    match event {
        ThreadEvent::Summary { thread } => {
            if let Some(known) = data.threads.iter_mut().find(|known| known.id == thread.id) {
                *known = thread.clone();
            }
            data.thread = Some(thread);
            crate::merging::mark(data);
        }
        ThreadEvent::Appended { entry } => {
            // An entry that is here already comes again in a replay, or when its reactions changed.
            // A kept one may have its long texts cut.
            if let Some(known) = data.entries.iter_mut().find(|known| entry_id(known) == entry_id(&entry)) {
                *known = entry;
                return;
            }
            if crate::place::is_older(data, &entry) {
                return;
            }
            if !matches!(entry, Entry::User { .. }) {
                data.making = None;
            }
            // A stored entry ends the answer in progress: it has the complete text.
            data.entries.retain(|known| !entry_id(known).starts_with(DRAFT_ID));
            data.entries.push(entry);
        }
        ThreadEvent::Beat { .. } => {}
        ThreadEvent::Delta { entry_id, text, offset, making } => {
            data.making = making;
            write_draft(data.entries.for_draft(), &entry_id, &text, offset);
        }
        // A rewind drops its entry and every later one.
        ThreadEvent::Rewound { from } => {
            // The message itself can be above the part that is here.
            let start = from.parse::<u64>().ok();
            let later =
                |known: &Entry| entry_id(known) == from || start.is_some() && crate::place::seq_of(known) >= start;
            data.part.above.retain(|known| !later(known));
            if let Some(index) = data.entries.iter().position(later) {
                data.entries.truncate(index);
                // Else as many of the next messages would get no row.
                data.part.skip = data.part.skip.min(index);
            }
        }
    }
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

/// The Api the app talks to: `FARSTEP_API_URL` and `FARSTEP_TOKEN`, else the local dev Api.
pub fn client() -> Client {
    Client::new(crate::config::api_url(), crate::config::token())
}

/// Runs `job` next to the others of `scope`, for the same deployment as this thread.
fn beside<'scope, T: Send + 'scope>(
    scope: &'scope std::thread::Scope<'scope, '_>,
    job: impl FnOnce() -> T + Send + 'scope,
) -> std::thread::ScopedJoinHandle<'scope, T> {
    let here = crate::config::here();
    scope.spawn(move || crate::config::on(here, job))
}

/// What a job of `beside` gave.
fn done<T>(job: std::thread::ScopedJoinHandle<'_, T>) -> T {
    job.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

/// Whose controls `route` shows, if it shows any.
fn controls_payload(route: &Route, project: Option<&Project>) -> Option<GetControlsPayload> {
    let (project_id, thread_id) = match route {
        Route::Project(id) => (Some(id.clone()), project.map(|project| project.orchestrator_id.clone())),
        Route::Thread(id, thread_id) => (Some(id.clone()), Some(thread_id.clone())),
        Route::Plugins(project_id, Part::Skills) => (project_id.clone(), None),
        Route::Home | Route::Tools | Route::Models => (None, None),
        _ => return None,
    };
    Some(GetControlsPayload { project_id, thread_id })
}

/// Fetches everything `route` shows. Blocking: run it off the UI thread, or in a headless scene.
/// With `transcript`, it also reads what the thread on show holds so far; without, the caller
/// follows the thread with `WatchThread`, which starts with the same.
pub fn load(client: &Client, route: &Route, transcript: bool) -> Data {
    // Signed out: there is nothing to ask.
    if !client.signed_in() {
        return Data { projects_read: Some(false), denied: true, loaded: true, ..Data::default() };
    }
    let project_id = route.project_id();
    let of_project = || project_id.map(|id| GetProjectPayload { project_id: id.to_owned() });
    let chat = if let Route::Project(id) = route { Some(id.as_str()) } else { None };
    let thread = if let Route::Thread(project_id, thread_id) = route { Some((project_id, thread_id)) } else { None };
    // All requests that need no other's answer go out together: each takes about 0.1 s, some
    // much longer, and one after the other they held up each screen for seconds.
    let mut data_out = std::thread::scope(|scope| {
        let projects = beside(scope, || client.call::<ListProjects>(&()));
        let pending = beside(scope, || client.call::<ListPendingMemory>(&Default::default()));
        let project = beside(scope, || {
            let project = of_project().map(|payload| client.call::<GetProject>(&payload));
            let gone = matches!(project, Some(Err(RpcError::Api(ApiFailure::NotFound { .. }))));
            let project = project.and_then(Result::ok);
            let controls = controls_payload(route, project.as_ref());
            (project, gone, controls.and_then(|payload| client.call::<GetControls>(&payload).ok()))
        });
        let threads = beside(scope, || {
            let Some(project_id) = project_id else { return Default::default() };
            let threads = client.threads(project_id).unwrap_or_default();
            let shows_changes = chat.or(thread.map(|(id, _)| id.as_str()));
            let change_checks =
                shows_changes.map(|id| crate::issues::change_checks(client, id, &threads)).unwrap_or_default();
            let change_reviews = chat.map(|id| crate::reviews::of_project(client, id, &threads)).unwrap_or_default();
            let checks = thread
                .filter(|(_, id)| threads.iter().any(|known| known.id == **id && known.pr_url.is_some()))
                .and_then(|(_, id)| {
                    client.call::<ListPullRequestChecks>(&ListPullRequestChecksPayload { thread_id: id.clone() }).ok()
                });
            (threads, change_checks, change_reviews, checks.unwrap_or_default())
        });
        let merges = beside(scope, || project_id.and_then(|id| crate::merging::list(client, id)));
        let auto_notice = beside(scope, || chat.and_then(|id| crate::auto_notice::read(client, id)));
        let principles = beside(scope, || match route {
            Route::Project(id) | Route::ProjectSettings(id) => crate::principles::read(client, id),
            _ => None,
        });
        let project_memory = beside(scope, || {
            let project_id = Some(project_id?.to_owned());
            client.call::<ListMemory>(&ListMemoryPayload { project_id }).ok()
        });
        // Every screen: the sidebar shows who is signed in.
        let me = beside(scope, || {
            let me = client.call::<GetMe>(&()).ok()?;
            note_time_zone(client);
            Some(me.member)
        });
        // The controls editor lists the project's skills.
        let customization = beside(scope, || {
            let scope = match route {
                Route::Thread(id, _) | Route::Project(id) => Some(id.as_str()),
                _ => customization_scope(route),
            };
            client.call::<ListCustomizations>(&GetProjectPayload { project_id: scope?.to_owned() }).ok()
        });
        let reviews = beside(scope, || thread.and_then(|(project, id)| crate::reviews::list(client, project, id)));
        // Whether the card of the change can offer a review.
        let review_agents = beside(scope, || thread.map(|(project, _)| crate::reviews::agents(client, project)));
        let explanations = beside(scope, || thread.and_then(|(project, id)| crate::explain::list(client, project, id)));
        // Every screen: the sidebar counts the ones to renew.
        let credentials = beside(scope, || client.call::<ListCredentials>(&()));
        let model_settings = beside(scope, || {
            let shows = matches!(
                route,
                Route::Models | Route::Home | Route::Thread(..) | Route::Project(_) | Route::ProjectSettings(_)
            );
            if shows { crate::models::load(client) } else { None }
        });
        let model_efforts = beside(scope, || {
            let shows =
                matches!(route, Route::Home | Route::Thread(..) | Route::Project(_) | Route::ProjectSettings(_));
            // Without the list, each model has the levels that almost all have.
            shows.then(|| client.call::<ListModelEfforts>(&EmptyPayload {}).unwrap_or_default())
        });

        // An Api that can't be reached leaves the screens empty; say why on stderr.
        let projects = done(projects).inspect_err(|e| eprintln!("Farstep: could not list projects: {e}"));
        // A new Mac with no server to reach has no deployment yet: it signs in first.
        let none_yet = matches!(projects, Err(RpcError::Transport(_))) && crate::config::nothing_saved();
        let (project, project_gone, controls) = done(project);
        let (threads, change_checks, change_reviews, checks) = done(threads);
        let project_memory = done(project_memory).unwrap_or_default();
        let me = done(me);
        Data {
            projects_read: Some(projects.is_ok()),
            denied: matches!(projects, Err(RpcError::Denied(_))) || none_yet,
            projects: projects.unwrap_or_default(),
            pending_memory: done(pending).map(|items| items.len()).unwrap_or(0),
            loaded: true,
            project,
            project_gone,
            controls,
            threads,
            change_checks,
            change_reviews,
            checks,
            merges: done(merges),
            auto_notice: done(auto_notice),
            principles: done(principles),
            memory_files: project_memory.len(),
            project_memory,
            person: me.as_ref().map(|me| me.name.clone()),
            person_id: me.as_ref().map(|me| me.id.clone()),
            me,
            customization: done(customization),
            reviews: done(reviews).unwrap_or_default(),
            review_agents: done(review_agents).unwrap_or_default(),
            explanations: done(explanations).unwrap_or_default(),
            credentials: done(credentials).unwrap_or_default(),
            model_settings: done(model_settings),
            model_efforts: done(model_efforts),
            ..Data::default()
        }
    });

    // A reviewer's thread shows the change of the thread that made it.
    let read = thread.and_then(|(_, id)| crate::reviews::read_by(&data_out.reviews, id));
    if let (Some((project_id, _)), Some(author)) = (thread, read.map(|review| review.thread_id.clone())) {
        data_out.explanations = crate::explain::list(client, project_id, &author).unwrap_or_default();
        if data_out.threads.iter().any(|known| known.id == author && known.pr_url.is_some()) {
            let payload = ListPullRequestChecksPayload { thread_id: author };
            data_out.checks = client.call::<ListPullRequestChecks>(&payload).unwrap_or_default();
        }
    }

    let thread_id = match route {
        Route::Project(_) => data_out.project.as_ref().map(|p| p.orchestrator_id.clone()),
        Route::Thread(_, thread_id) => Some(thread_id.clone()),
        _ => None,
    };
    data_out.thread =
        thread_id.as_ref().and_then(|id| data_out.threads.iter().find(|thread| &thread.id == id).cloned());
    if let Some(thread_id) = thread_id.filter(|_| transcript) {
        let events = client.snapshot::<WatchThread>(
            &WatchThreadPayload { thread_id, beats: None, part: None },
            Duration::from_millis(400),
        );
        for event in events {
            apply(&mut data_out, event);
        }
    }

    if let Route::Environment(id) = route {
        if data_out.project.as_ref().is_some_and(crate::in_force::deploys) {
            data_out.deployment_secrets =
                client.call::<ListDeploymentSecrets>(&GetProjectPayload { project_id: id.clone() }).ok();
        }
        let wanted = data_out.project.as_ref().and_then(|project| project.environment_id.clone());
        let environments = client.call::<ListEnvironments>(&());
        data_out.unread = environments.is_err();
        data_out.environment =
            environments.unwrap_or_default().into_iter().find(|env| Some(&env.id) == wanted.as_ref());
    }

    if let Route::Plugins(_, Part::Connections) = route {
        data_out.connections = client.call::<ListMcpConnections>(&()).ok();
    }

    if let Route::ProjectSettings(project_id) = route {
        crate::in_force::load(client, project_id, &mut data_out);
    }

    if let Route::Memory | Route::Preferences = route {
        data_out.pending = client.call::<ListPendingMemory>(&Default::default()).unwrap_or_default();
        data_out.general_memory =
            client.call::<ListMemory>(&ListMemoryPayload { project_id: None }).unwrap_or_default();
    }

    let memory_scope = match route {
        Route::Memory => Some(None),
        Route::ProjectMemory(id) => Some(Some(id.clone())),
        _ => None,
    };
    if let Some(project_id) = memory_scope {
        data_out.memory_learning = client
            .call::<crate::generated::contract::GetMemoryLearning>(
                &crate::generated::contract::GetMemoryLearningPayload { project_id: project_id.clone() },
            )
            .ok();
        data_out.memory_activity = client
            .call::<crate::generated::contract::MemoryHistory>(&crate::generated::contract::MemoryHistoryPayload {
                project_id,
                path: None,
            })
            .unwrap_or_default();
    }

    match route {
        Route::Tools => crate::integrations::load(client, &mut data_out),
        Route::Account => crate::account::load(client, &mut data_out),
        Route::Team => crate::account::load_team(client, &mut data_out),
        _ => {}
    }
    if *route == Route::Preferences {
        data_out.preferences = client.call::<GetPreferences>(&EmptyPayload {}).ok();
    }
    if *route == Route::Usage {
        let payload = ListPlanUsagePayload { refresh: false, glance: None };
        data_out.plan_usage = client.call::<ListPlanUsage>(&payload).ok();
        data_out.usage = client.call::<ListUsage>(&EmptyPayload {}).ok();
    }
    data_out
}

/// The id prefix of the entry that shows an answer while the model writes it.
pub const DRAFT_ID: &str = "draft:";

/// Show partial answer text (`applyLive` in the web app): one more assistant entry, which the
/// next stored entry replaces. `offset` 0 starts the text again, as after a reconnect.
fn write_draft(entries: &mut Vec<Entry>, id: &str, delta: &str, offset: Num) {
    let draft_id = format!("{DRAFT_ID}{id}");
    if let Some(Entry::Assistant { text, .. }) = entries.iter_mut().find(|known| entry_id(known) == draft_id) {
        if offset.0 == 0.0 {
            text.clear();
        }
        text.push_str(delta);
        return;
    }
    // The agent writes a page, and no words yet.
    if delta.is_empty() {
        return;
    }
    // A repeat for an entry that is already stored says nothing new.
    let number = id.parse::<u64>().unwrap_or(u64::MAX);
    if entries.iter().any(|known| entry_id(known).parse::<u64>().is_ok_and(|known| known >= number)) {
        return;
    }
    entries.retain(|known| !entry_id(known).starts_with(DRAFT_ID));
    entries.push(Entry::Assistant {
        id: draft_id,
        at: Num(now_ms()),
        text: delta.to_string(),
        attachments: None,
        note: None,
        reactions: None,
        shell: None,
    });
}

/// The web app's `ago`: "now", "5m", "3h", "2d".
pub fn ago(at: f64, now: f64) -> String {
    const MINUTE: f64 = 60_000.0;
    let (step, name) = match now - at {
        ..MINUTE => {
            crate::ages::until(at + MINUTE);
            return "now".into();
        }
        past if past < 60.0 * MINUTE => (MINUTE, "m"),
        past if past < 24.0 * 60.0 * MINUTE => (60.0 * MINUTE, "h"),
        _ => (24.0 * 60.0 * MINUTE, "d"),
    };
    let count = ((now - at) / step).floor();
    crate::ages::until(at + (count + 1.0) * step);
    format!("{count}{name}")
}

/// Full provider names, for settings and pickers (`providerName`).
pub fn provider_name(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription => "Claude subscription",
        Provider::CodexSubscription => "ChatGPT subscription",
        Provider::AntigravitySubscription => "Google Antigravity",
        Provider::OpenrouterKey => "OpenRouter",
        Provider::AnthropicKey => "Anthropic API key",
    }
}

/// Sets the thread's own model, or `None` for the project default.
pub fn set_thread_model(s: &mut State, model: Option<ModelChoice>) {
    let Some(thread_id) = thread_on_show(s) else { return };
    if let Some(thread) = s.data.thread.as_mut() {
        thread.model = model.clone();
    }
    run_then_reload(s, move |client| {
        client.call::<SetThreadModel>(&SetThreadModelPayload { thread_id, model }).is_ok()
    });
}

/// A model id as people read it (`modelName`): "claude-opus-5-5" is "Opus 5.5",
/// "gpt-5-codex" is "GPT-5 Codex".
pub fn model_name(model: &str) -> String {
    let id = model.rsplit('/').next().unwrap_or(model);
    let is_number = |word: &str| {
        !word.is_empty() && word.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    };
    let mut parts: Vec<String> = Vec::new();
    for word in id.split('-') {
        let word = match word.to_lowercase().as_str() {
            "gpt" => "GPT".to_owned(),
            "claude" | "openai" | "anthropic" => String::new(),
            _ => word.to_owned(),
        };
        if word.is_empty() {
            continue;
        }
        let starts_digit = word.starts_with(|c: char| c.is_ascii_digit());
        match parts.last_mut() {
            Some(last) if is_number(&word) && last.ends_with(|c: char| c.is_ascii_digit()) => {
                last.push('.');
                last.push_str(&word);
            }
            Some(last) if last == "GPT" && starts_digit => {
                last.push('-');
                last.push_str(&word);
            }
            _ if starts_digit => parts.push(word),
            _ => {
                let mut chars = word.chars();
                let first = chars.next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
                parts.push(first + chars.as_str());
            }
        }
    }
    parts.join(" ")
}

pub fn entry_id(entry: &Entry) -> &str {
    match entry {
        Entry::User { id, .. }
        | Entry::Assistant { id, .. }
        | Entry::Thinking { id, .. }
        | Entry::ToolCall { id, .. }
        | Entry::ToolResult { id, .. }
        | Entry::Routed { id, .. }
        | Entry::Report { id, .. }
        | Entry::Message { id, .. }
        | Entry::StateChanged { id, .. }
        | Entry::Artifact { id, .. }
        | Entry::Notice { id, .. }
        | Entry::McpInput { id, .. }
        | Entry::McpInputDone { id, .. }
        | Entry::McpApp { id, .. }
        | Entry::Approval { id, .. }
        | Entry::ApprovalDone { id, .. } => id,
    }
}

/// When an entry was written (ms).
pub fn entry_at(entry: &Entry) -> f64 {
    match entry {
        Entry::User { at, .. }
        | Entry::Assistant { at, .. }
        | Entry::Thinking { at, .. }
        | Entry::ToolCall { at, .. }
        | Entry::ToolResult { at, .. }
        | Entry::Routed { at, .. }
        | Entry::Report { at, .. }
        | Entry::Message { at, .. }
        | Entry::StateChanged { at, .. }
        | Entry::Artifact { at, .. }
        | Entry::Notice { at, .. }
        | Entry::McpInput { at, .. }
        | Entry::McpInputDone { at, .. }
        | Entry::McpApp { at, .. }
        | Entry::Approval { at, .. }
        | Entry::ApprovalDone { at, .. } => at.0,
    }
}

/// The controls in effect, as `resolveControls` adds the layers up.
#[derive(Debug, Clone, PartialEq)]
pub struct Effective {
    /// `None`: nobody chose, so it is the model's usual level.
    pub effort: Option<Effort>,
    pub go_on: bool,
    pub skills: bool,
    pub skill: BTreeMap<String, bool>,
    pub servers: BTreeMap<String, bool>,
}

pub fn resolve_controls(view: &ControlsView) -> Effective {
    let mut out =
        Effective { effort: None, go_on: true, skills: true, skill: BTreeMap::new(), servers: BTreeMap::new() };
    for layer in [Some(&view.general), view.project.as_ref(), view.chat.as_ref()].into_iter().flatten() {
        out.effort = layer.effort.or(out.effort);
        out.go_on = layer.go_on.unwrap_or(out.go_on);
        out.skills = layer.skills.unwrap_or(out.skills);
        out.skill.extend(layer.skill.clone().unwrap_or_default());
        out.servers.extend(layer.servers.clone().unwrap_or_default());
    }
    out
}

/// The layer the controls editor on show changes, and the ids it needs.
pub fn controls_target(s: &State) -> Option<(ControlsScope, Option<String>, Option<String>)> {
    match &s.route {
        Route::Tools | Route::Models | Route::Plugins(None, _) => Some((ControlsScope::General, None, None)),
        Route::Plugins(Some(id), _) => Some((ControlsScope::Project, Some(id.clone()), None)),
        Route::Thread(id, _) | Route::Project(id) => {
            Some((ControlsScope::Chat, Some(id.clone()), Some(thread_on_show(s)?)))
        }
        _ => None,
    }
}

/// Saves a change to the layer on show; `Update::ControlsSaved` brings back the new layers.
pub fn save_controls(s: &mut State, patch: ControlsPatch) {
    let Some((scope, project_id, thread_id)) = controls_target(s) else { return };
    let payload = SetControlsPayload { scope, project_id, thread_id, patch };
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let saved = client().call::<SetControls>(&payload).ok().map(Box::new);
        if sender.send((generation, Update::ControlsSaved(saved))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Matches `EFFORT_LABELS`.
pub fn effort_label(effort: Effort) -> &'static str {
    match effort {
        Effort::Off => "Off",
        Effort::Low => "Low",
        Effort::Medium => "Medium",
        Effort::High => "High",
        Effort::Xhigh => "Extra high",
        Effort::Max => "Max",
    }
}

/// Pins or unpins the thread on show.
pub fn star_thread(s: &mut State, starred: bool) {
    let Some(thread_id) = crate::reviews::subject_id(s) else { return };
    crate::reviews::change_subject(s, |thread| thread.starred = Some(starred));
    run_then_reload(s, move |client| client.call::<StarThread>(&StarThreadPayload { thread_id, starred }).is_ok());
}

/// Saves the title typed while renaming; an empty title changes nothing.
pub fn rename_thread(s: &mut State) {
    let Some(thread_id) = crate::reviews::subject_id(s) else { return };
    let Some(edit) = s.renaming.take() else { return };
    let title = edit.text.trim().to_owned();
    if title.is_empty() {
        return;
    }
    crate::reviews::change_subject(s, |thread| thread.title = title.clone());
    run_then_reload(s, move |client| client.call::<RenameThread>(&RenameThreadPayload { thread_id, title }).is_ok());
}

/// Deletes the thread on show and opens its project.
pub fn delete_thread(s: &mut State) {
    let Route::Thread(project_id, _) = s.route.clone() else { return };
    let Some(thread_id) = crate::reviews::subject_id(s) else { return };
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let update = match client().call::<DeleteThread>(&DeleteThreadPayload { thread_id: thread_id.clone() }) {
            Ok(()) => {
                crate::transcripts::deleted(&thread_id);
                Update::Open(Route::Project(project_id))
            }
            Err(e) => Update::SendFailed(format!("Could not delete the thread: {e}"), String::new(), Vec::new()),
        };
        if sender.send((generation, update)).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Forks the thread on show (up to an entry, or all of it) and opens the new thread.
pub fn fork(s: &mut State, up_to: Option<String>) {
    let of = if up_to.is_some() { thread_on_show(s) } else { crate::reviews::subject_id(s) };
    let Some(thread_id) = of else { return };
    let here = s.route.project_id().map(str::to_owned);
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let Ok(forked) = client().call::<ForkThread>(&ForkThreadPayload { thread_id, up_to, attempts: None }) else {
            eprintln!("Farstep: the Api refused the fork");
            return;
        };
        // A fork of a chat is a new chat, which opens as its own page.
        let route = if Some(&forked.project_id) == here.as_ref() {
            Route::Thread(forked.project_id, forked.thread_id)
        } else {
            Route::Project(forked.project_id)
        };
        if sender.send((generation, Update::Open(route))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// The text of a message, and its files.
type Said = (String, Option<Vec<Attachment>>);

/// What a copy takes when a turn cannot start: all before the message of that turn, which goes to the
/// copy as a new one. When the message is not from a person, or is the first, the copy takes it too.
fn copy_of(entries: &[Entry]) -> (Option<String>, Option<Said>) {
    let incoming = |entry: &Entry| {
        matches!(entry, Entry::User { .. } | Entry::Message { direction: EntryMessageDirection::In, .. })
    };
    let at = entries.iter().rposition(incoming).filter(|at| *at > 0);
    match at.map(|at| (&entries[at - 1], &entries[at])) {
        Some((before, Entry::User { text, attachments, .. })) => {
            (Some(entry_id(before).to_owned()), Some((text.clone(), attachments.clone())))
        }
        _ => {
            let last = entries.iter().rev().find(|entry| !matches!(entry, Entry::Notice { .. }));
            (last.map(|entry| entry_id(entry).to_owned()), None)
        }
    }
}

/// Goes on in a copy of the thread on show, for a turn that can only fail here.
pub fn go_on_in_copy(s: &mut State) {
    let Some(thread_id) = thread_on_show(s).filter(|_| !s.copying_chat) else { return };
    let (up_to, again) = copy_of(&s.data.entries);
    let here = s.route.project_id().map(str::to_owned);
    s.copying_chat = true;
    report(s, "Could not make the copy. Check the connection.", move |client| {
        let payload = ForkThreadPayload { thread_id, up_to, attempts: None };
        let copy = client.call::<ForkThread>(&payload).map_err(|_| ())?;
        let unsent = again.and_then(|(text, files)| {
            let sent = hand_over(client, &message(copy.thread_id.clone(), text.clone(), files));
            sent.err().map(|_| text)
        });
        // A fork of a chat is a new chat, which opens as its own page.
        let route = if Some(&copy.project_id) == here.as_ref() {
            Route::Thread(copy.project_id, copy.thread_id)
        } else {
            Route::Project(copy.project_id)
        };
        Ok(Some(Update::Copied(route, unsent)))
    });
}

/// Reads all of the screen on show again, after a part of it did not load.
pub fn load_again(s: &mut State) {
    s.data.loaded = false;
    s.inbox.unread = false;
    s.cost.cost = None;
    navigate(s, s.route.clone());
}

/// The thread whose transcript is on show: a worker thread, or a project's own chat.
pub fn thread_on_show(s: &State) -> Option<String> {
    match &s.route {
        Route::Thread(_, thread_id) => Some(thread_id.clone()),
        Route::Project(_) => s.data.project.as_ref().map(|project| project.orchestrator_id.clone()),
        _ => None,
    }
    // A chat that the server has not made yet has none.
    .filter(|id| !id.is_empty())
}

/// The thread that asked the question `id`: another one when its card stands in the project chat.
pub fn asked_by(s: &State, id: &str) -> Option<String> {
    crate::ui::ask::asker(s, id).map(|thread| thread.id.clone()).or_else(|| thread_on_show(s))
}

/// The standalone chat on show (`kind: "conversation"`), not a project with threads. The
/// project list answers before the project itself has loaded.
pub fn conversation_on_show(s: &State) -> Option<&Project> {
    let Route::Project(id) = &s.route else { return None };
    s.data
        .project
        .as_ref()
        .filter(|project| &project.id == id)
        .or_else(|| s.data.projects.iter().find(|project| &project.id == id))
        .filter(|project| project.kind == Some(Some(ProjectKind::Conversation)))
}

/// Asks the server to start the workspace of the thread on show, so it boots while the
/// person types. Called on each edit of the message; once a minute for a thread is enough.
pub fn warm_thread(s: &mut State) {
    let Some(thread_id) = thread_on_show(s) else { return };
    let fresh = |(id, at): &(String, std::time::Instant)| id == &thread_id && at.elapsed().as_secs() < 60;
    if s.warmed.as_ref().is_some_and(fresh) {
        return;
    }
    s.warmed = Some((thread_id.clone(), std::time::Instant::now()));
    crate::config::spawn(move || {
        // A start that fails here is tried again by the message itself.
        let _ = client().call::<WarmThread>(&WarmThreadPayload { thread_id, read: None, read_to: None });
    });
}

/// Whether the state of `thread` is from the server. One that this Mac kept can be old: it can say
/// that the thread waits for the person, who answered it elsewhere.
pub fn state_known(s: &State, thread: &ThreadSummary) -> bool {
    if thread_on_show(s).as_ref() == Some(&thread.id) { s.settled } else { s.data.loaded }
}

/// Stops the agent's turn on the thread on show (`ClickedStop`). The thread's events say when it stopped.
pub fn stop_thread(s: &mut State) {
    let Some(thread_id) = thread_on_show(s) else { return };
    crate::config::spawn(move || {
        if client().call::<StopThread>(&StopThreadPayload { thread_id }).is_err() {
            eprintln!("Farstep: the Api refused the stop");
        }
    });
}

/// Ends the running turn and runs a waiting message next (`ClickedSendNow`).
pub fn send_now(s: &mut State, request_id: String) {
    let Some(thread_id) = thread_on_show(s) else { return };
    report(s, "Could not send it now. Try again.", move |client| {
        client.call::<SendNow>(&SendNowPayload { thread_id, request_id }).map_err(|_| ()).map(|()| None)
    });
}

/// Takes a waiting message back; with `edit`, its text goes in the composer (`ClickedTakeBack`).
pub fn take_back(s: &mut State, request_id: String, text: String, answering: Option<Answering>, edit: bool) {
    let Some(thread_id) = thread_on_show(s) else { return };
    report(s, "Could not take the message back. Try again.", move |client| {
        let done = client.call::<RemoveWaiting>(&RemoveWaitingPayload { thread_id, request_id }).map_err(|_| ())?;
        Ok(match (done.removed, edit) {
            (false, _) => {
                Some(Update::SendFailed("The agent already has this message.".into(), String::new(), Vec::new()))
            }
            (true, true) => Some(Update::TakenBack(text, answering)),
            (true, false) => None,
        })
    });
}

/// Runs a call off the UI thread; what it returns, or `failure`, comes back as an update.
pub fn report(
    s: &State,
    failure: &'static str,
    work: impl FnOnce(&crate::rpc::Client) -> Result<Option<Update>, ()> + Send + 'static,
) {
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let update = match work(&client()) {
            Ok(None) => return,
            Ok(Some(update)) => update,
            Err(()) => Update::SendFailed(failure.into(), String::new(), Vec::new()),
        };
        if sender.send((generation, update)).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// The `.claude` folder that the Plugins page on show edits: a project's, or `general`.
pub fn customization_scope(route: &Route) -> Option<&str> {
    match route {
        Route::Plugins(_, Part::Connections | Part::Changes) => None,
        Route::Plugins(project_id, _) => Some(project_id.as_deref().unwrap_or(GENERAL_SCOPE)),
        _ => None,
    }
}

/// `GENERAL_SCOPE` in `Customization.ts`.
pub const GENERAL_SCOPE: &str = "general";

pub fn close_skills_editor(s: &mut State) {
    s.skills_editor = SkillsEditor::None;
    s.skills_notice = None;
    for field in [
        &mut s.skill_name,
        &mut s.skill_description,
        &mut s.skill_body,
        &mut s.plugin_id,
        &mut s.plugin_source,
        &mut s.settings_text,
    ] {
        *field = rune::TextEdit::default();
    }
}

/// Runs a change to the `.claude` folder off the UI thread; `Update::SkillsDone` reports it.
pub fn skills_job(s: &mut State, job: impl FnOnce(&Client, &str) -> Result<(), String> + Send + 'static) {
    let Some(scope) = customization_scope(&s.route).map(str::to_owned) else { return };
    s.skills_notice = None;
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let result = job(&client(), &scope);
        if sender.send((generation, Update::SkillsDone(result))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Signs in to a provider in this Mac's browser: its own CLI runs here, and what it makes goes
/// to the server. `renew` is the credential to sign in again.
pub fn connect_local(s: &mut State, provider: Provider, renew: Option<String>) {
    let card = connect_card(provider, renew.as_deref());
    if s.connect.get(&card).is_some_and(|connect| connect.error.is_none()) {
        return;
    }
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    if s.data.denied {
        // The server would refuse what the provider's sign-in makes.
        s.connect.insert(card, Connect { cancel, error: Some(crate::deployments::NOT_SIGNED_IN.into()) });
        return;
    }
    s.connect.insert(card.clone(), Connect { cancel: cancel.clone(), error: None });
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let result = crate::connect::sign_in(provider, &cancel)
            .and_then(|made| crate::connect::store(&client(), provider, &made, renew, false));
        if sender.send((0, Update::Connected(card, result))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Stops the sign-in on this Mac for a card, or clears its failure.
pub fn cancel_connect(s: &mut State, card: &str) {
    match s.connect.get(card) {
        Some(connect) if connect.error.is_none() => connect.cancel.store(true, Ordering::SeqCst),
        _ => {
            s.connect.remove(card);
        }
    }
}

/// Opens the settings.json editor once its text is read.
pub fn edit_settings(s: &mut State) {
    let Some(scope) = customization_scope(&s.route).map(str::to_owned) else { return };
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let text = crate::customize::read_settings(&scope);
        if sender.send((generation, Update::SettingsText(text))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader, Read, Write};

    use super::{Update, follow_thread, model_name};
    use crate::generated::contract::ThreadEvent;

    /// A client of a server that gives these answers, each to one request.
    fn answering(answers: Vec<String>) -> crate::rpc::Client {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let client = crate::rpc::Client::new(format!("http://{}", server.local_addr().unwrap()), Some("t".into()));
        std::thread::spawn(move || {
            for answer in answers {
                let (mut socket, _) = server.accept().unwrap();
                let mut request = BufReader::new(socket.try_clone().unwrap());
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    request.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                request.read_exact(&mut vec![0; length]).unwrap();
                write!(socket, "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{answer}\n").unwrap();
            }
        });
        client
    }

    /// An update restarts the server, which then answers with an error for a moment.
    #[test]
    fn a_message_goes_again_after_an_error_of_the_server() {
        let failed = |error: &str| {
            let cause = format!(r#"{{"_tag":"Fail","error":{{"_tag":"Invalid","message":"{error}"}}}}"#);
            format!(r#"{{"_tag":"Exit","requestId":"1","exit":{{"_tag":"Failure","cause":[{cause}]}}}}"#)
        };
        let taken = r#"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":null}}"#.to_owned();
        let message = super::message("t".into(), "Go on".into(), None);

        let client = answering(vec![failed("restarts"), taken]);
        assert_eq!(super::hand_over(&client, &message), Ok(()));

        let client = answering(vec![failed("a"), failed("b"), failed("The thread is gone.")]);
        let why = "The message could not be sent. The thread is gone.";
        assert_eq!(super::hand_over(&client, &message), Err(why.into()));
    }

    /// A deploy cuts the connection; what the agent wrote since then still comes.
    #[test]
    fn a_chat_connects_again_when_its_connection_ends() {
        let rewound = |from: &str| {
            let event = format!(r#"{{"_tag":"Rewound","from":"{from}"}}"#);
            format!(r#"{{"_tag":"Chunk","requestId":"1","values":[{event}]}}"#)
        };
        let client = answering(vec![rewound("1"), rewound("2")]);
        let came = RefCell::new(Vec::new());
        follow_thread(
            &client,
            "t",
            &super::From::default(),
            || came.borrow().len() < 2,
            &super::Heard::default(),
            |update| {
                if let Update::Event(event) = update
                    && let ThreadEvent::Rewound { from } = *event
                {
                    came.borrow_mut().push(from);
                }
                came.borrow().len() < 2
            },
        );
        assert_eq!(*came.borrow(), ["1", "2"]);
    }

    #[test]
    fn model_names_read_like_the_web_app() {
        assert_eq!(model_name("claude-opus-5-5"), "Opus 5.5");
        assert_eq!(model_name("gpt-5-codex"), "GPT-5 Codex");
        assert_eq!(model_name("anthropic/claude-sonnet-5.5"), "Sonnet 5.5");
    }
}

/// The Share or export sheet (`shareSheet`).
#[derive(Debug, Clone, Default)]
pub struct ShareSheet {
    /// The thread in a list that it was opened for; `None` for the thread on show.
    pub of: Option<String>,
    pub loading: bool,
    pub link: Option<ThreadShare>,
    pub copied: bool,
    /// Why the last call failed, or where an export went.
    pub notice: Option<String>,
    /// The web app's address, typed when none is known.
    pub web_url: rune::TextEdit,
}

/// Runs one share call off the UI thread; `Update::Shared` brings back the link.
fn share_job(s: &mut State, job: impl FnOnce(&Client, String) -> Result<Option<ThreadShare>, ()> + Send + 'static) {
    let of = s.share.as_ref().and_then(|sheet| sheet.of.clone());
    let Some(thread_id) = of.or_else(|| thread_on_show(s)) else { return };
    if let Some(sheet) = s.share.as_mut() {
        sheet.loading = sheet.link.is_none();
    }
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let result = job(&client(), thread_id);
        if sender.send((generation, Update::Shared(result))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Opens the sheet and loads the thread's link, if it has one.
pub fn open_share(s: &mut State) {
    show_share(s, None);
}

/// The same for a thread in a list, whose messages are not here to export.
pub fn open_share_of(s: &mut State, thread_id: String) {
    show_share(s, Some(thread_id));
}

fn show_share(s: &mut State, of: Option<String>) {
    s.share = Some(ShareSheet { of, loading: true, ..ShareSheet::default() });
    share_job(s, |client, thread_id| client.call::<GetThreadShare>(&GetThreadSharePayload { thread_id }).map_err(drop));
}

/// Makes the link, or moves it to the newest message.
pub fn make_share_link(s: &mut State) {
    share_job(s, |client, thread_id| {
        client.call::<ShareThread>(&ShareThreadPayload { thread_id }).map(Some).map_err(drop)
    });
}

/// Turns the link off; the old URL stops working at once.
pub fn unshare(s: &mut State) {
    share_job(s, |client, thread_id| {
        client.call::<UnshareThread>(&UnshareThreadPayload { thread_id }).map(|()| None).map_err(drop)
    });
}

/// The link's address, when the web app's address is known.
pub fn share_url(link: &ThreadShare) -> Option<String> {
    crate::config::web_url().map(|web| format!("{}/s/{}", web.trim_end_matches('/'), link.token))
}

/// Saves the web app's address typed in the sheet.
pub fn save_web_url(s: &mut State) {
    let Some(sheet) = s.share.as_mut() else { return };
    let url = sheet.web_url.text.trim().trim_end_matches('/').to_owned();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        sheet.notice = Some("Use a URL that starts with https://.".into());
        return;
    }
    let mut saved = crate::config::read();
    saved.here.web_url = Some(url);
    sheet.notice = crate::config::write(&saved).err().map(|_| "Could not save the address.".into());
}

impl State {
    /// Whether a step or a block of steps is open. A press turns it round, whatever the default.
    pub fn step_open(&self, key: &str) -> bool {
        self.open_steps.contains(key) != self.all_steps
    }

    /// The text of the message that is edited in its place.
    pub fn edit_text(&mut self) -> &mut rune::TextEdit {
        self.editing.as_mut().map_or(&mut self.unused_edit, |(_, text)| text)
    }

    /// The person's own words for the card `id`. One card at a time has them.
    pub fn own_text(&mut self, id: &str) -> &mut rune::TextEdit {
        let kept = self.own_answer.take().filter(|(of, _)| of == id);
        &mut self.own_answer.insert(kept.unwrap_or_else(|| (id.to_owned(), rune::TextEdit::default()))).1
    }

    pub fn chat_name_text(&mut self) -> &mut rune::TextEdit {
        self.chat_name.as_mut().map_or(&mut self.unused_edit, |(_, text)| text)
    }

    /// The name of what was copied a moment ago.
    pub fn copied_id(&self) -> Option<&str> {
        self.copied.as_ref().map(|(id, _)| id.as_str())
    }
}

/// Shows every step of the agent's work, or only what the person opens, and keeps the choice.
pub fn flip_detail(s: &mut State) {
    s.all_steps = !s.all_steps;
    let mut saved = crate::config::read();
    saved.all_steps = s.all_steps.then_some(true);
    let _unsaved = crate::config::write(&saved);
}

/// Turns the suggested next message on or off on this Mac.
pub fn flip_suggests(s: &mut State) {
    s.suggests = !s.suggests;
    s.suggestion = None;
    let mut saved = crate::config::read();
    saved.no_suggestions = (!s.suggests).then_some(true);
    let _unsaved = crate::config::write(&saved);
}

/// How long a button says "Copied" (ms).
const COPIED_MS: f64 = 1600.0;

/// Copies `text`; what was copied goes by `id`.
pub fn copy(s: &mut State, tx: &mut rune::Tx, id: String, text: String) {
    tx.copy(text);
    s.copied = Some((id, now_ms()));
    tx.wake_after(Duration::from_millis(COPIED_MS as u64 + 50));
}

/// Removes an owner message and everything after it, and sends `text` with its files in its
/// place: the changed message, or the same one again.
fn send_instead(s: &mut State, entry_id: &str, text: String, files_back: bool) {
    use crate::sending::News;
    let Some(thread_id) = thread_on_show(s) else { return };
    let files = s.data.entries.iter().find_map(|entry| match entry {
        Entry::User { id, attachments, .. } if id == entry_id => Some(attachments.clone()),
        _ => None,
    });
    let entry_id = entry_id.to_owned();
    s.send_error = None;
    let attachments = files.flatten();
    let mut sending = crate::sending::Sending::new(s, thread_id.clone(), text);
    sending.attachments = attachments.clone().unwrap_or_default();
    let route = s.route.clone();
    run_jobs(s, move |client, send| {
        let payload = RewindThreadPayload { thread_id, entry_id, files: Some(Some(files_back)) };
        let id = sending.request_id.clone();
        if client.call::<RewindThread>(&payload).is_err() {
            // The server can have done it with its answer lost, so the text goes in the message box.
            let failed = News::Failed(route, "Not sent. The old message could not be taken back.".into());
            send(Update::Sending(id.clone(), News::Started(Box::new(sending))));
            send(Update::Sending(id, failed));
            return;
        }
        let message = SendMessagePayload {
            request_id: id.clone(),
            ..message(payload.thread_id, sending.text.clone(), attachments)
        };
        // The old message is gone, so the new one shows from here on, and its text is not lost.
        send(Update::Sending(id.clone(), News::Started(Box::new(sending))));
        send(Update::Sending(id, crate::sending::sent(route, hand_over(client, &message))));
    });
}

/// Sends the edited message in the place of the old one.
pub fn submit_edit(s: &mut State) {
    let Some((id, _)) = s.editing.as_ref().filter(|(_, text)| !text.text.trim().is_empty()) else { return };
    let id = id.clone();
    if let Some((_, text)) = s.editing.take() {
        // Only a thread has files; a chat is on another route.
        let files_back = matches!(s.route, Route::Thread(..)) && !s.edit_keeps_files;
        send_instead(s, &id, text.text.trim().to_owned(), files_back);
    }
}

/// Asks the last message again.
pub fn retry(s: &mut State) {
    let last = s.data.entries.iter().rev().find_map(|entry| match entry {
        Entry::User { id, text, .. } => Some((id.clone(), text.clone())),
        _ => None,
    });
    if let Some((id, text)) = last {
        send_instead(s, &id, text, false);
    }
}

/// Gives the agent the turn that ended with an error again.
pub fn try_again(s: &mut State) {
    let Some(thread_id) = thread_on_show(s) else { return };
    report(s, "Could not try again. Check the connection.", move |client| {
        client.call::<ResumeThread>(&ResumeThreadPayload { thread_id }).map_err(|_| ()).map(|()| None)
    });
}

/// Gives another model the turn that ended with an error.
pub fn go_on_with(s: &mut State, model: ModelChoice) {
    let Some(thread_id) = thread_on_show(s) else { return };
    report(s, "Could not continue with that model. Check the connection.", move |client| {
        // The turn runs on the model that the thread has, so it waits for the new one.
        let payload = SetThreadModelPayload { thread_id: thread_id.clone(), model: Some(model) };
        client.call::<SetThreadModel>(&payload).map_err(|_| ())?;
        client.call::<ResumeThread>(&ResumeThreadPayload { thread_id }).map_err(|_| ()).map(|()| None)
    });
}

/// Resolves the thread on show, or opens it again.
pub fn resolve_thread(s: &mut State, resolved: bool) {
    let Some(thread_id) = crate::reviews::subject_id(s) else { return };
    // The server tells the news of the chat on show only, and that can be a reviewer's.
    if thread_on_show(s).as_ref() != Some(&thread_id) {
        let state = if resolved { ThreadState::Resolved } else { ThreadState::Idle };
        crate::reviews::change_subject(s, |thread| thread.state = state);
    }
    report(s, "Could not change the thread. Try again.", move |client| {
        client
            .call::<ResolveThread>(&ResolveThreadPayload { thread_id, resolved, keep: None })
            .map_err(|_| ())
            .map(|()| None)
    });
}

/// Answers an approval card; the card closes at once and opens again if the call fails.
pub fn answer_approval(s: &mut State, approval_id: &str, decision: EntryApprovalDoneDecision) {
    answer_with(s, approval_id, decision, None);
}

/// `reason` is the person's own words with a no.
pub fn answer_with(s: &mut State, approval_id: &str, decision: EntryApprovalDoneDecision, reason: Option<String>) {
    let Some(thread_id) = asked_by(s, approval_id) else { return };
    s.approvals_sent.insert(approval_id.to_owned(), decision);
    s.approval_error = None;
    let payload =
        AnswerApprovalPayload { thread_id, approval_id: approval_id.to_owned(), decision, reason: reason.map(Some) };
    let project_id = s.route.project_id().map(str::to_owned);
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let client = client();
        let update = match client.call::<AnswerApproval>(&payload) {
            Err(_) => Some(Update::ApprovalFailed(payload.approval_id)),
            // A yes to a merge put the change in the queue.
            Ok(_) => project_id.and_then(|id| {
                let now = crate::merging::list(&client, &id)?;
                Some(Update::Merges(id, crate::merging::News::Listed(now)))
            }),
        };
        if let Some(update) = update
            && sender.send((generation, update)).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Saves Preferences; `Update::PreferencesSaved` keeps them or says why not.
/// The most characters that About you takes (`PREFERENCES_LIMIT`).
pub const PREFERENCES_LIMIT: usize = 4000;

/// How long the typing must stop before About you saves (ms).
const PAUSE: f64 = 600.0;

/// Saves Preferences once the typing stops. An edit after that starts the wait again.
fn autosave(s: &mut State, tx: &mut rune::Tx) {
    if s.route != Route::Preferences || !s.data.loaded {
        return;
    }
    let now = edited_preferences(s);
    match &s.pref_seen {
        Some((seen, at)) if *seen == now => {
            if at.is_some_and(|at| now_ms() - at >= PAUSE) {
                save_preferences(s);
            }
        }
        seen => {
            // The first look is what was loaded, and not an edit.
            let edited = seen.as_ref().map(|_| now_ms());
            if edited.is_some() {
                s.pref_notice = None;
                tx.wake_after(Duration::from_millis(PAUSE as u64 + 50));
            }
            s.pref_seen = Some((now, edited));
        }
    }
}

/// What the fields of Preferences hold. One that was never set stays unset while it is empty.
fn edited_preferences(s: &State) -> Preferences {
    let saved = s.data.preferences.as_ref();
    let field = |edit: &rune::TextEdit, before: Option<&String>| {
        let text = edit.text.trim();
        (!text.is_empty() || before.is_some()).then(|| text.to_owned())
    };
    Preferences {
        instructions: s.pref_text.text.clone(),
        style: s.pref_style,
        time_zone: field(&s.pref_zone, saved.and_then(|saved| saved.time_zone.as_ref())),
        commit_name: field(&s.pref_commit_name, saved.and_then(|saved| saved.commit_name.as_ref())),
        commit_email: field(&s.pref_commit_email, saved.and_then(|saved| saved.commit_email.as_ref())),
    }
}

/// Tells the Api this Mac's time zone, once and after each change: agents use it while the
/// person has not set one.
fn note_time_zone(client: &Client) {
    static NOTED: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
    let zone = jiff::tz::TimeZone::system().iana_name().unwrap_or("UTC").to_owned();
    let Ok(mut noted) = NOTED.lock() else { return };
    if *noted != zone && client.call::<NoteTimeZone>(&NoteTimeZonePayload { time_zone: zone.clone() }).is_ok() {
        *noted = zone;
    }
}

/// Saves Preferences when they changed.
pub fn save_preferences(s: &mut State) {
    let preferences = edited_preferences(s);
    let fits = preferences.instructions.chars().count() <= PREFERENCES_LIMIT;
    let new = s.data.preferences.as_ref().is_some_and(|saved| *saved != preferences);
    if let Some((_, at)) = &mut s.pref_seen {
        *at = None;
    }
    if !new || !fits {
        return;
    }
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let saved = client()
            .call::<SavePreferences>(&SavePreferencesPayload { preferences: preferences.clone() })
            .map(|_| preferences)
            .map_err(|e| crate::integrations::error_text(e, "Could not save."));
        if sender.send((generation, Update::PreferencesSaved(saved))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Usage's "Check now": reads every plan again; `Update::PlanUsage` shows the new readings.
pub fn refresh_plan_usage(s: &mut State) {
    if s.usage_refreshing {
        return;
    }
    s.usage_refreshing = true;
    let generation = s.live.generation.load(Ordering::SeqCst);
    let (sender, waker) = (s.live.sender.clone(), s.live.waker.clone());
    crate::config::spawn(move || {
        let plans = client().call::<ListPlanUsage>(&ListPlanUsagePayload { refresh: true, glance: None }).ok();
        if sender.send((generation, Update::PlanUsage(plans))).is_ok()
            && let Some(wake) = &waker
        {
            wake();
        }
    });
}

/// Reads what is left of the plans, for the usage panel; the last reading shows meanwhile.
pub fn read_plan_usage(s: &mut State) {
    run_job(s, |client| {
        let payload = ListPlanUsagePayload { refresh: false, glance: None };
        Update::PlanUsage(client.call::<ListPlanUsage>(&payload).ok())
    });
}

/// What is left of the plans, for the ring that is always on show: it starts no workspace.
fn glance_plan_usage(client: &Client) -> Option<Vec<PlanUsage>> {
    client.call::<ListPlanUsage>(&ListPlanUsagePayload { refresh: false, glance: Some(true) }).ok()
}

/// Every model Home's picker offers.
pub fn new_chat_options(s: &State) -> Vec<Offer> {
    crate::models::offers(s.data.model_settings.as_ref(), &s.data.credentials)
}

/// Home's current pick: the saved one while its model is offered, else the first.
pub fn new_chat_current(s: &State) -> Option<Offer> {
    let options = new_chat_options(s);
    let saved = s.new_chat_model.as_deref().and_then(|value| offer_for(&options, value)).cloned();
    saved.or_else(|| options.into_iter().next())
}

/// The model a chat started from Home runs on.
pub fn new_chat_choice(s: &State) -> Option<ModelChoice> {
    if s.route != Route::Home {
        return None;
    }
    let offer = new_chat_current(s)?;
    let (credential_id, model) = offer.value.split_once('|')?;
    Some(ModelChoice { credential_id: credential_id.to_owned(), model: model.to_owned() })
}

/// The level for the first message, limited to what the current model supports.
pub fn new_chat_level(s: &State) -> Option<(Effort, Vec<Effort>)> {
    let usual = s.data.controls.as_ref()?.general.effort;
    crate::models::level_of(s, &new_chat_choice(s)?, s.new_chat_effort.or(usual))
}

/// Keeps Home's pick, here and in config.json.
pub fn pick_new_chat_model(s: &mut State, value: &str) {
    s.new_chat_model = Some(value.to_owned());
    let mut saved = crate::config::read();
    saved.here.new_chat_model = Some(value.to_owned());
    let _ = crate::config::write(&saved);
}
