---
title: Work in a folder on your Mac
description: Let a chat work on the files in one folder of your Mac, with macOS as the guard.
---

A thread normally works in the cloud. In the Mac app, a chat can work in one folder on your Mac in place of that: it reads and changes your files there and runs commands in it.

## Open a folder

1. Press **+** in the message box and choose **Work in a folder on this Mac**.
2. Pick the folder.
3. Read what the chat can do there, and press **Allow**.
4. Send your message.

You can do this in a new chat, in a chat outside a project, and in a project's chat. In a project, your message starts a new thread that works in the folder. A shared project cannot use a folder on your Mac.

A laptop icon with the folder's name shows at the top of the chat.

## What the chat can reach

It can read, change and delete everything in the folder. There is no copy, so use a folder that you have in Git or in a backup. What the agent reads goes to your deployment and to the model that you use, as with everything in a chat.

macOS stops all else, for each command and for everything that the command starts:

- your other files, also through a link in the folder
- the network: the internet, and servers on your Mac
- your other apps, the clipboard and the keychain

You cannot open your whole home folder, your Library, or a hidden folder in your home folder such as `.ssh`.

Your rules for tools and [auto mode](/agents/controls/) hold here too.

## What stays yours to watch

macOS guards what the agent itself runs. It cannot guard what your own tools or editor run outside Farstep. The agent can change any file in the folder, so check its changes before another tool runs them:

- Build and task files, such as `Makefile`, `package.json` scripts, `build.rs`, a `.vscode` task, or an editor's run settings. The agent can change these, and they run with your full rights, not the folder's.
- Editors that run project code by themselves. Some do this when you open a folder, or when a file changes in a folder that is open. For example, `rust-analyzer` runs `build.rs` in a Rust project. Close such an editor while the agent works, or turn this off in its settings.
- The files themselves. The agent can change or delete anything in the folder, and there is no copy.

What the agent reads in the folder goes to your model, as in any chat. So use a folder that you have in Git or a backup, keep secrets out of it, and read the agent's changes before you open the folder in an editor that runs project code, run a command or commit them, as you would a colleague's.

## What does not work there

- Commands that need the network, such as `git push`, `git clone` and `npm install`. Run these yourself.
- `git init`, commits in a submodule or a linked worktree, and changes to the settings and the hooks of a Git repository. Git would run them later with no guard. Commits and branches in the repository itself work.
- Tools that are in your home folder, such as those of `nvm` or `rustup`. Tools of macOS, Xcode and Homebrew work.

## Keep the Mac awake

The commands run in the Farstep app. When you quit it or the Mac sleeps, the agent cannot reach the folder and says so. Write to it again when the Mac is back. You can read and answer the chat on any device.

## Take the folder away

Press the folder's name at the top of the chat, then **Disconnect**. This works in the Mac app and on the web. In the Mac app, **Settings > General > Folders on this Mac** lists all of them.

In the Mac app, access ends at once, with every command that still runs. From another device it ends for the agent at once, and the Mac ends what still runs in a few seconds, when the app is open. Your files stay as they are.
