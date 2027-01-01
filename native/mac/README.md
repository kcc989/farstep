# Farstep for Mac (Rust, Rune)

A native Mac client for the Farstep Api Worker, written in Rust with
[Rune](https://github.com/anomalyco/rune). Its reference design is the web app
(`packages/web`): every screen should match it pixel for pixel, in light and dark.

## Exception to the stack rules

The spec says TypeScript only and Effect UI for views. Casey made one exception
(2026-12-20): the Mac desktop app is this Rust app. Everything else stays as it is:
the web app, the Tauri shell for mobile (`packages/shell`), the CLI and the server.

The exception covers the view code only. The contract and the design tokens stay
in TypeScript and are the one source of truth:

| What          | Source of truth                                 | Rust mirror                 |
| ------------- | ----------------------------------------------- | --------------------------- |
| Api contract  | `packages/contract` (Effect Schema, Effect RPC) | `src/generated/contract.rs` |
| Design tokens | `packages/design/src/Tokens.ts`                 | `src/generated/tokens.rs`   |

`bun scripts/native-gen.ts` writes both mirrors. CI runs it with `--check` and
fails when a committed mirror is out of date, so a contract change that this app
has not picked up cannot merge.

## How the contract reaches Rust

1. Effect's `OpenRpc.fromRpcGroup(Api)` compiles the RPC group to an OpenRPC
   document with JSON Schema for each payload, success value, stream item and
   error (`contract/openrpc.json`). This is the canonical JSON codec, the same
   encoding the RPC transport uses.
2. `scripts/native-gen.ts` compiles that JSON Schema to serde types. A type takes
   its name from the contract export with the same schema (`Project`,
   `ThreadSummary`, `Entry`), else from where it sits (`GetProjectPayload`).
   Each RPC becomes a marker type that implements `Rpc` (and `StreamRpc` for
   streams) with its tag, payload and success types.

## How Effect RPC is spoken from Rust

`src/rpc.rs`. The Api serves the group at `POST {api}/rpc` with Effect's NDJSON
serialization. A call is one line:

```json
{
  "_tag": "Request",
  "id": "1",
  "tag": "GetProject",
  "payload": { "projectId": "p1" },
  "headers": []
}
```

An RPC with no payload sends `"payload":null`. The answer is NDJSON: a streaming
RPC sends `{"_tag":"Chunk","requestId":"1","values":[...]}` lines, then every
call ends with `{"_tag":"Exit","requestId":"1","exit":...}`. The exit is
`{"_tag":"Success","value":...}` or `{"_tag":"Failure","cause":[...]}`, where a
`Fail` entry holds a typed `ApiFailure` (`NotFound`, `Invalid`,
`CredentialFailed`). The owner token goes in `authorization: Bearer <token>`.

```rust
let client = rpc::Client::new("https://…workers.dev", Some(token));
let projects = client.call::<ListProjects>(&())?;
client.stream::<WatchThread>(&WatchThreadPayload { thread_id, beats: None, part: None }, |event| { … })?;
```

## Install on a Mac

A merge to `main` that changes the app builds it (`native-mac.yml`). To start a build by hand:
Actions > Native Mac app > Run workflow on `main`. Builds on `main` run one at a time, and the
newest waiting one goes next. In a private copy of the repository, where macOS minutes cost
money, builds start only by hand. The run's `farstep-mac` artifact holds `mac.zip`; unzip it and move `Farstep.app` to Applications.
The build runs beside the checks, so a run that failed can have this artifact too: look at the run first.
On first launch, **Sign in with browser** connects the app to a deployment. Without a browser,
Connection details takes the server URL, a token and, behind
Cloudflare Access, the service token's client ID and secret. They live in
`~/Library/Application Support/farstep/config.json`, so the app reads no Keychain item
and asks for no permission.

Signing: with these repository secrets the job signs with Developer ID and the hardened
runtime, notarizes and staples, so macOS opens the app with no warning. Without them it
signs ad hoc, and the first launch needs right-click > Open (or System Settings > Privacy
& Security > Open Anyway).

| Secret                | What                                                                   |
| --------------------- | ---------------------------------------------------------------------- |
| `APPLE_CERT_P12`      | Developer ID Application certificate and key, exported as .p12, base64 |
| `APPLE_CERT_PASSWORD` | The .p12 password                                                      |
| `APPLE_NOTARY_KEY_P8` | App Store Connect API key (.p8 text) with the Developer role           |
| `APPLE_NOTARY_KEY_ID` | That key's ID                                                          |
| `APPLE_NOTARY_ISSUER` | The issuer ID shown above the keys                                     |

Updates: when the checks passed too, a notarized build from `main` is also uploaded, with the repository's
`CLOUDFLARE_API_TOKEN`, to the MacReleases R2 bucket as `farstep-mac-<build>.zip` plus
`latest.json`. On launch and every half hour while it is open, the app reads
`/mac/latest.json` from the Api (owner token and Access headers, as for RPC). When the
build there is newer, the app downloads the zip, checks its SHA-256, unpacks it beside
itself, and checks that the same Apple team signed it and that it has the number the feed
says. The build then installs by itself (`src/update.rs`):

- when the app quits;
- when nobody has touched the Mac for 15 minutes and nothing is open that a restart would
  lose. The app opens again behind the other windows, on the same chat;
- at once, from **Update Farstep** at the bottom of the sidebar. It opens Settings > General > Updates,
  the one place for the app and the deployment (`src/ui/version.rs`).

Opened from its disk image, the app can't replace itself. The sidebar then shows **Install Farstep**: it
puts the app in Applications (never over a newer build), ejects the image and opens the app there.

**Check for Updates…** in the Farstep menu, or the button on Settings > General, looks at once.
General shows the build, the progress, and why a check or an install failed.

The workflow makes each build update a copy of itself (`--try-update`) before it publishes
the build. A local `cargo build` has no build number and never updates.

Self-hosted servers: the release bucket is also public at
https://pub-e168cc3b072647f4b76d030549553fb8.r2.dev (`latest.json`, then the zip it names).
Anyone can download the signed app there. A server whose own `/mac/latest.json` has nothing
makes the app update from that feed instead.

A deployment can be older or newer than the app: [docs/versions.md](../../docs/versions.md)
(`src/version.rs`). An admin can update the deployment on Settings > General.

Connect link: `farstep://connect?api=<url>&web=<url>&token=<owner token>&accessId=<id>&accessSecret=<secret>`
(values URL-encoded; all but `api` optional; `api` must be https, or http on localhost). The app
opens Settings > General and asks before it saves anything. A server the app does not know is added
to the ones it is signed in to.

Several deployments: the one in use is at the top of `config.json`, the others under `others`. Each
keeps its drafts, unsaved forms, cache and messages apart: the first one beside the config, the rest in
`deployments/<id>/`. A job off the UI thread must start with `config::spawn`, so that it stays with
the deployment it was started for (`src/deployments.rs`). Updates come from the feed of the
deployment in use, else the public one.

## MCP Apps

An MCP App is a page from someone else's server (`src/mcp_app.rs`). Each one runs in a WKWebView
(wry) inside a Rune native view, behind the same sandbox proxy page as on the web:
`native-gen` copies it from `packages/contract/src/McpSandbox.ts`. The web view also refuses new
windows, downloads, the camera and microphone, and every address the server did not declare for
frames, and it keeps nothing on disk. A link opens only after a click in the App.

Linux has no such web view, so headless runs draw the card with an empty page. On a Mac,
`cargo run -- --try-app` opens a page that looks for ways out and fails if it finds one. The macOS
job runs it on each build. It first looks for ways out of a folder that a chat works in
(`src/folder_sandbox.rs`, [docs/mac-folders.md](../../docs/mac-folders.md)).

## Run it

Needs Rust (the toolchain is pinned in `rust-toolchain.toml`; rustup installs it).

```sh
cd native/mac
cargo run                                            # open the app
cargo run -- --probe http://localhost:8787 devtoken  # list projects over RPC
cargo run -- --snap out.png --size 1280x820          # render headless to PNG
```

For a local Api with sample data: `FARSTEP_DEV_TOKEN=devtoken bun scripts/dev-api.ts`.
The app reads `FARSTEP_API_URL` and `FARSTEP_TOKEN`, then what Settings > Account saved
(`~/Library/Application Support/farstep/config.json`; `~/.config/farstep` on Linux). With
none, it uses the local Api and its `devtoken`.

Attachments: the composer's + button opens the file dialog, and files can be dropped on the
chat, also under an open menu (10 files, 30 MB each). The Context panel takes a drop for the
project's files, and so does the New project dialog. A pasted text of more than 4,000 characters
becomes a file too. On send they are uploaded with `PUT {api}/files/...` into
`attachments/<threadId>/`, then sent with the message. Messages show images as 120px
thumbnails (fetched with the owner token) and other files as chips. `src/pictures.rs` loads the
pictures, four at a time, keeps each one only as large as it shows, and drops the ones that were on
screen the longest time ago when they take more than 96 MB. A failed one is tried again. The large
view, and a right click that copies a picture, read the full one. Try it headless:
`farstep-mac --scene chat --script parity/flows/attach.json --snap out.png` (it attaches
`/tmp/shot.png` and `/tmp/notes.md`, so create those first).

Voice input: the microphone button in the message box records with `cpal` (`src/audio.rs`),
shows a level meter, and Done sends the clip as 16 kHz WAV to `TranscribeSpeech`; the text
joins the draft. The button shows when the space has an OpenRouter credential. A recording
stops after two minutes. macOS asks for the microphone on the first recording: the bundle's
Info.plist has `NSMicrophoneUsageDescription` and the signed app has the
`com.apple.security.device.audio-input` entitlement (both in `native-mac.yml`). On Linux the
build needs `libasound2-dev`. `--scene voice` renders the recording bar headless.

The app loads each screen on a background thread and follows the open thread with
`WatchThread`, so replies and state changes show as they happen (`app::navigate`,
`app::poll`). A chat opens at the first message that the person did not read, and older ones
load as they scroll up (`src/place.rs`). The composer sends with Return (Shift+Return for a new line): a reply
on a thread, a message in a project chat, or a new conversation from Home.

Project files: the Context tab beside a project chat (`src/context.rs`, `src/ui/context.rs`)
lists, searches, sorts, uploads (files or a folder), opens, edits, pins and deletes the
project's files. `parity/flows/context.json` is its scripted check against the dev Api; it
reads `/tmp/site`, `/tmp/notes.md` and `/tmp/shot.png`, so create those first.

Review: the diff of a thread's change beside its chat (`src/review.rs`, `src/ui/review.rs`), with
"All changes" and "Last turn", comments on lines and the open findings of the review agents. ⌘\ or
Review changes opens it. Comments that are not sent stay in `reviews.json`.
`parity/flows/review-pane.json` is its scripted check against the dev Api; `--scene review` and
`--scene review-turn` render it.

Find (⌘F, `src/find.rs`, `src/ui/find.rs`) marks words on the side that has the keys: `find::mark` goes
around each part of a screen, so a new screen beside a chat needs one too. When you type, it loads
older messages without moving the rows you are reading. It does not see the text in a web view, such
as an HTML artifact. `--scene find` renders it.

Search (⌘K, `src/layer.rs`) finds the threads of all projects: it asks for them when it opens.

Issues: the Issues tab beside a project chat (`src/issues.rs`, `src/ui/issues.rs`) lists the
project's issues, and starts a thread on an issue. `parity/flows/issues.json` is
its scripted check against the dev Api; `--scene issues` and `--scene issue-open` render it.

The lists of projects, chats and threads, and usage, are kept in `cache.json` beside the config
(`src/cache.rs`): a screen shows the last answer at once, then the Api's new one. The messages
of the last 200 chats and threads that were open are in `transcripts` beside it
(`src/transcripts.rs`), each only with the part that it opens with. Sign out deletes both.

The tab Pull requests of a thread has a card for each change, and the earlier ones with their runs
(`src/ui/pulls.rs`). Changes has a list of them (`parity/flows/changes-earlier.json`), and a
reviewer's tab has a list of its runs.

Review agents: the card of a thread's change shows what they found, with Ask for a fix and
Dismiss, and the scenarios that the verifier played (`--scene proof-open`; `src/reviews.rs`, `src/ui/reviews.rs`).
While a review runs, Merge waits for it: `parity/flows/merge-beside.json` presses that button, and
`merge-now.json` the menu beside it.
`--scene finding-open`, `--scene change` and `--scene reviewer` render it.

Project settings, General, ends with what a person said in the chat that still holds: reviews,
automations, deploys and tools (`src/in_force.rs`, `src/ui/in_force.rs`). Each part shows only while it
differs from a new project, and has one button to end it. The dev Api has sample data for them with
`FARSTEP_DEV_HOLDS=1`.

Pages that explain a change (`src/explain.rs`, `src/ui/explain.rs`): a line on the change's card
and in the review pane opens the page in place of the rail (`--scene explanation`), or asks the
thread for one.

Documents (`src/document.rs`, `src/ui/document.rs`) are edited here in place, not in a web view: one
rich text field, a field for each cell of a table, a bar with the formats, and the comments under
the words that they are about. `src/doc_text.rs` reads and writes the Markdown. An edit that is not
saved stays in `documents.json` beside the config. `parity/flows/document.json` is the scripted
check, and `--scene document` renders one beside its thread. Where another chat stands beside the thread,
the document takes the place of its messages, as the diff does.

Inbox and Threads panel: the inbox lists what needs the person in all projects (`src/inbox.rs`,
`src/ui/inbox.rs`, `--scene inbox`). A deployment that does not know `GetInbox` gets no Inbox row.
The Threads panel has groups by whose turn it is, and the merge queue stands on the rows of its
threads (`src/ui/threads.rs`). `parity/flows/inbox.json` and `parity/flows/threads.json` are the
scripted checks; they answer an approval and put a change in the queue.

A right click on a thread of the panel opens its menu (`src/thread_menu.rs`, `src/ui/thread_menu.rs`). "Open in new window" makes a second window with its own `State`
(`src/thread_window.rs`): `--window thread-<id>` draws that one.

The app draws every other pop-up menu too (`src/menu.rs`, `src/ui/menu.rs`, `parity/flows/menu.json`).
Rune hands over each `Tx::popup_menu`, and its own menus on a text field, a selection and a link. A row
has the key `menu-<id>`, which a flow taps.

Merging: a person sets the rule and a grant in words in a chat. Project settings show the rule only while
changes merge by themselves, with a button that ends it, and a change has Merge
(`src/merging.rs`, `src/ui/merging.rs`).
`parity/flows/merging.json` (on `--scene general`, 1280x1000, with `FARSTEP_DEV_MERGE=auto`) is its scripted
check; it presses that button. `--scene chat` and `--scene change` render the rest.

The widths of the sidebar and the side panel (a thread in its place has the same width) can be dragged
(`src/sizes.rs`, kept in `config.json`). The side panel can also close or fill the page.
A page of an agent beside a chat has a button for full screen (`page::in_full`, `--scene document-full`):
it takes the place of both sides, and the sidebar stays.

Back and forward, at the far end of the sidebar's top row, go through the pages and the threads beside them
(`src/trail.rs`). Settings are a window over a page and no step of their own. The web app does the same with
the browser's own history (`client/Trail.ts`).

`parity/flows/reply.json` is a scripted check of that path against the dev Api: it
opens a thread from the sidebar, types a reply and sends it.
`parity/flows/settings.json` types half a message, opens Project settings, changes the section
and closes the window; the message must still be in the box.

```sh
cargo run -- --scene chat --script parity/flows/reply.json --at 3 --snap out.png
```

All flows run in CI, and at a desk with `bun scripts/mac-flows.ts` from the root (30 seconds,
after `cargo build`). A new flow needs a line in that script: its scene, and words that the window
must hold at the end. A flow also fails when text leaves its box at its end.

`bun scripts/text-fit/mac.ts [scene]` draws every scene with names that are far too long, in three sizes,
presses each kind of button once, and finds each text that leaves its box ("Text in its box" in
`DESIGN.md`). CI runs it too.

The rows of a chat are kept until something that they draw changes (`ui/kept.rs`). After a change of a
row, play the flows with `RUNE_VERIFY_MEMO=panic`: a row that shows something old ends its flow.

## Pixel parity

Each screen mirrors one web component and its CSS, with sizes from the web app's
rules. `parity/run.sh` renders every main screen of the web app (Chromium, via
Playwright) and of this app (headless, `--scene`) at 1280x820 in light and dark,
from the dev Api's sample data, and diffs each pair into `parity/out`.

Last run, before the account's settings became one window (share of pixels whose channels
differ by more than 16):

| Screen               | Light | Dark |
| -------------------- | ----- | ---- |
| Home                 | 0.4%  | 0.4% |
| Project chat         | 3.2%  | 2.7% |
| Thread               | 2.8%  | 2.7% |
| Project settings     | 2.1%  | 1.8% |
| Environment          | 1.8%  | 1.6% |
| Thread with approval | 1.5%  | 1.3% |
| Usage                | 1.6%  | 1.5% |

What still differs:

- Text antialiasing: Rune's rasterizer and Chromium's give glyph edges different
  grey levels. This is most of what is left; layout matches within about 1px.
- Spinners and progress bars: the web animates them, so their frozen frame is not
  the one Rune draws.
- Relative times ("17m ago") move with the time each side was rendered.
- Hover states and the composer's live text input.
- Threads: the More menu pins, renames (the title turns into a field; Return saves), forks, shares and
  deletes (it asks again first). The ring in the message box shows the plan's weekly limit; its panel
  has the context size and Compact.
- Settings > Account has the Cloudflare Access fields (web PR 79): client ID and secret, kept
  in config.json; an empty ID clears both.
- Layout follows web PR 82: the sheet sits flush beside the sidebar past a hairline, the
  composer has the lighter `composer` shadow, and Home's model picker follows Settings >
  Models and keeps the last pick in config.json (`newChatModel`).
- Settings > Models is one ordered list of models (`models.rs`), as on the web, but it is
  sorted with buttons only, not by dragging. Every model picker offers that list.
- Chats: the card for an approval or a question (`src/ui/ask.rs`, `--scene approval`, `question`,
  `merge-ask`, `tool-ask`; flow `ask`) and the waiting banner, with Sign in again opening the browser, work as on the web.
- Threads: Fork (the More menu and "Fork from here") and Rewind work. Share opens the
  same sheet as the web (create, copy, update and turn off the link; export Markdown,
  Markdown with tools or JSON through the save dialog). The Api does not know the web app's
  address, so the link uses `webUrl` in config.json (or `FARSTEP_WEB_URL`; the dev web app
  beside the dev Api by default), and the sheet asks for it once when it is missing.
- "Tools and connections" in the composer's plus menu opens this chat's controls over the composer.
  Escape closes them. The effort is in the model menu.
- "Mark all as read" is kept on the server, for all apps.
- Notifications (`src/notices.rs`) are macOS's own, through `rune-notify`. They need the app bundle, so a
  build from `cargo run` sends none. The app stays in the Dock when its window closes.
- Settings: a new passkey, the sign-in methods and the web addresses open or stay in the web app.
- The thread composer's model picker sets the thread's own model.
- Environment: a secret that is added, replaced or removed goes to the server with Save.

## Fonts

Figtree and Geist Mono (SIL Open Font License, `assets/fonts/OFL.txt`) are bundled,
as the web app loads them. Sans serif only.

## Rune

Rune is pre-release. `Cargo.toml` pins a rev of its `dev` branch, which is never
rewritten. To bump, change the rev, run `cargo update -p rune`, and check the
screens headlessly.
