# Extensions

An extension is another repository on GitHub, or a folder of one (`owner/name/folder`), whose agents, code and
screens work in a project. Agents and code have the same files as the project's own: `.farstep/agents/*.md`
([review-agents.md](review-agents.md)) and actions on events in `.farstep/ci.ts` ([checks.md](checks.md)).
Only an extension has screens: `.farstep/screens/*.html`. `extensions/media` in this repository is one.

| Step                                      | Where                                                    |
| ----------------------------------------- | -------------------------------------------------------- |
| An agent asks for it, or for a newer one  | `extension_install` in `lib/OwnerTools.ts`               |
| Its files are read at one commit          | `Thread.extensionFiles`, `locate` in `lib/Extensions.ts` |
| What is wrong with it stops here          | `look` in `lib/Extensions.ts`                            |
| The owner reads what it brings, says yes  | `extensionCard` in `lib/ApprovalCards.ts`                |
| The project keeps the files of the commit | `extension:<source>` in the project's storage            |
| They run as the project's own files do    | `lib/AgentFiles.ts`, `lib/EventActions.ts`               |
| Its screens show, and read files          | `lib/Screens.ts`, `Screen.ts` (web), `screen.rs` (Mac)   |
| It goes, with its agents and checks       | `extension_remove`, `refresh` in `lib/EventActions.ts`   |

## What the owner can rely on

- **The commit is what the yes is for.** The project keeps the text that was shown, and never reads the
  repository again. A newer commit is another question, with a link to what changed.
- **A card, or clear words.** "Install acme/limits" is enough. Then the agent says in its answer what the extension
  brings. In all other cases the card shows it first. Clear words are enough to remove one too.
- **The card names all that runs**: each agent and if it runs commands, each action with its events, and the
  hosts that they can reach. Code has no network. The commands of an agent have the network of the
  project's environment.
- **A screen reads only what the card says.** The Api checks each file, not the app and not the screen. The card
  has the patterns in words, and for an update what a screen gets that it did not have.
- **A stranger wrote the text of the card and the patterns.** A screen file with characters that do not show is
  refused, and a pattern is matched in one pass over the path (`lib/Globs.ts`), never as a regular expression.
- **It only gets stricter.** An extension can hold a merge and never lets one through. Its proof counts beside
  the Verifier's, as that of an agent in a file does.
- **A private repository** must be in the project. A token of the environment can reach more than the
  owner gave to the project.
- An extension with a file that cannot be used is not installed at all.

## All repositories

An automation or agent from an extension has no `repository`, and an automation has `extension`. It hears of all
repositories, and of events about none (`e.repository` is then empty). `originOf` names the file that an
automation is from. The names of its actions and checks get the extension's name, because two files can
have an action `size`.

## Screens

A screen is one HTML file. A comment at its top has its keys (`lib/Screens.ts`):

```html
<!--
name: Media
tab: Media
icon: camera
opens: [.glb, .mp3]
files: [assets/**]
packages: [three@0.188.0]
-->
```

- `tab` gives it a tab in the side panel, after the pages of agents. `opens` makes it the viewer of file types.
  It needs one of the two. The app's own previews go first, so a screen shows only a file that had none. When
  two screens open one type, the extension that was installed first shows it.
- `files` are patterns of project files that it may read at any time. They never cover `attachments/`, which has
  the files that people sent in chats, or a folder that starts with a dot. A file that the person opens with it
  needs only `opens`. A pattern can have 200 characters and 10 stars.
- `packages` are npm packages at exact versions, from `cdn.jsdelivr.net`. npm never changes a version, so this
  code stays what the owner said yes to. The policy of the frame lets it load nothing else.
- Its code calls `farstep.files.opened()`, `farstep.files.list()` and `farstep.files.read(path)`. It has no
  saved data, no tools, and no way to change a file or send a message.

The apps know the screens from `Project.screens`. `GetScreen` gives the page and the list of files. The bytes
come from `GET /files/<project>/<path>?screen=<id>`, with `&opened=1` for the file that the person opened. The
app adds the id, so a screen cannot ask as another one.

The frame is that of an artifact with fewer rights (`screenDocument` and `SCREEN_SANDBOX` in the contract's
`ArtifactPage.ts`): an origin of its own, no windows, dialogs or downloads. In the Mac app, a file goes from the
app to its page over `farstep-app://host/bytes/<n>`, once. `farstep-mac --try-page` checks that on a real Mac.

WebKit (Safari and the Mac app) is stricter than Chromium in such a frame. It hides the text of an error from the
app, so a screen catches its errors and shows them itself. A page cannot look into a frame that it makes, only
send it messages. The web views of the Mac app have no video calls: `NO_CALLS` in `web_view.rs`.

## Limits

10 extensions, and in each 10 agent files, 20 actions and 5 screens of 100 KB. All extensions of a project add at
most 5 tabs. Only github.com. An extension brings no skills, no secrets and no hosts: the owner adds those as for any other work. There is no list of extensions to
choose from.
