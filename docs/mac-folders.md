# Folders on a Mac

A chat can work in one folder on the person's Mac in place of a workspace. Only the Mac app opens a
folder. The web app shows it and can take it away.

## Who does what

The agent stays where it always runs. Only its file and shell tools are on the Mac: the built-in MCP
server `folder` (`lib/FolderMcp.ts`) with `bash`, `wait`, `stop`, `read`, `write`, `edit`, `glob` and
`grep`. So the sign-in of the model never reaches the Mac, and each agent works the same way.

1. The person picks a folder and says yes in the app. The app makes an id and a key for this yes, and
   tells the server (`ConnectFolder`, or `StartFolderThread` in a project). The grant is saved on the
   Mac: `folders.json` beside the app's config.
2. A call of a tool passes the same gate as any other (`FolderMcp.keyOf` gives the rule for it) and
   waits in the memory of the Thread object.
3. The app asks `ListFolders` every few seconds while it holds a folder. When a chat has a call, it
   takes the calls with `TakeFolderCall` until the turn ends, and answers each with `AnswerFolderCall`.
4. A call that nobody takes in 20 seconds fails and is never run later. A command that takes longer
   than 22 seconds goes on: the agent gets its id and calls `wait`.

The server names a chat and a call, never a path. The app looks up the folder in its own grants, so a
server that is wrong or taken over reaches the granted folders and nothing else.

A thread with a folder has no repositories, branch or change, and no tools of a workspace. A CLI agent
still runs in its container, but its own file and shell tools are off.

## The wall

Each command starts through `sandbox-exec` with `assets/folder.sb` (`folder_sandbox.rs`). The kernel
applies it to the command and to all that comes from it, and no process can take it off. All is refused
that is not named: the folder and a scratch folder to read and write, the system and Homebrew to read
and run. There is no network, also not to this Mac.

- **The app reads nothing that a command can write.** The file tools are the app itself, started again
  with `--in-folder` behind the wall. A link that leads out is then the kernel's to refuse. The output of a
  command goes to a file that only the app can open.
- **Git's hooks and settings cannot change.** The person's own git runs what they name, with no wall. So
  nothing that leads git to other settings can change either: `commondir`, a `.git` that is a file, and
  the directories of submodules and worktrees. No repository can be made, in the folder or in the
  scratch. Git takes any directory with a `HEAD` for one, so no file can get that name.
- **A repository with an unusual name** has settings that the wall cannot tell from other files. The app
  looks for one before each turn (`check_repositories`), and runs nothing in that folder when one is
  there or when a directory cannot be read.
- **Which folders**: one inside the home folder or on another disk. Not the home folder itself, the
  Library, Applications, a hidden folder at its top, the folder that holds Farstep itself, or an HFS+
  disk (`allowed`). It is checked again before each command, so a link that takes the place of the
  folder opens nothing.
- `sandbox-exec` is marked as deprecated by Apple. We know no other way to put
  a wall around a command that is not an app.

## What the wall does not cover

The wall holds for what the agent runs. It cannot hold for what runs outside Farstep. A shell, prompt
or editor runs `git` in almost every folder by itself, and an agent rarely needs to edit Git's own
settings or hooks, so the rules above keep the agent out of every file that git reads to run a program.
Other build and editor files (`build.rs`, procedural macros, `Makefile`, `package.json` scripts,
`.vscode` settings and tasks, an editor's run settings) are not denied: denying them would stop the
agent from doing ordinary work on code. The agent can change them, and they run with the person's
rights. The person does not always start them: some editors and language servers run project code when
they open a folder, or when a file changes in a folder that is open. `rust-analyzer` does this with
`build.rs` and procedural macros. The docs for users (`packages/docs/.../use/mac-folders.md`) say to
close such an editor while the agent works, and to read the agent's changes before opening the folder
in it, running a build or committing. This, and that the agent's own web tools and connected servers
run from the deployment and can carry out what a file in the folder tells them, are the known limits,
not holes in the wall. A later idea to narrow them must not stop the agent from editing a normal code
project.

## The end of access

Disconnect marks the grant as ended first, under the same lock that a command needs to start. Then
`end_all` ends every process behind the wall of this folder, also one that left its process group. It
asks the kernel about each process: those in a sandbox that may read this grant's scratch and may not
read the folder beside it are the ones. A wrong answer would end other programs of the person. So the
app first asks about itself, and sends no signal when that answer is wrong. The server hears it last, and again later if it could not be reached.

The app does the same when the folder is not in `ListFolders` any more, when it quits, when it starts,
and when the person signs out.

## Check it

`farstep-mac --try-app` on a Mac tries the ways out and the end of access. The macOS job runs it on
each build.
