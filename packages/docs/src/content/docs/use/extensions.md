---
title: Extensions
description: Install agents, checks and screens that somebody else wrote, or share your own.
---

An extension adds agents, code and screens to your project from another repository on GitHub. Use one to share the same checks between your projects, to see files that Farstep has no preview for, or to use what other people made.

## Install one

Say it in the project chat, such as "install the extension acme/release-checks". You get a card that shows:

- each agent, and whether it only reads or also runs commands
- each action of its code, and the events that start it
- each screen, the project files that it can read and the public code that it loads
- which addresses it can reach
- a link to its files

Nothing runs before you say yes. The extension then works for all repositories of the project.

Only install an extension that you trust. It can stop a merge, write issues and give work to your agents, which adds to your usage. It cannot let a change merge that your own rules hold. Its screens can read the files that the card names, so trust its author with those files.

## Update or remove one

An extension stays at the version that you said yes to. Its author cannot change what runs in your project. To get a newer version, ask the project chat to update it. The card then links to what changed.

To remove one, ask the project chat. Its agents, code and screens stop, and its checks hold no change any more. To see what is installed, ask "which extensions do we have?".

You can also turn off one agent or one action. The project settings show what is on, under **General**.

## See 3D models, sound and video

The **Media** extension is the first one with a screen. To add it, say "install the extension kcc989/farstep/extensions/media" in the project chat. You then get:

- a **Media** tab in the side panel, with the 3D models, sounds and videos in the project files
- a viewer when you open such a file under **Context** or in a chat

It shows `.glb`, `.gltf`, `.obj`, `.stl` and `.fbx` models, and the sound and video types that your browser can play.

## Make one

An extension can have the same files as your own project, and screens:

- [agents](/use/review/#review-agents) in `.farstep/agents/`
- [actions on events](/agents/checks/#react-to-other-events) in `.farstep/ci.ts`
- [screens](#make-a-screen) in `.farstep/screens/`

Put them on the default branch of a public repository on GitHub. Others install it with its name, such as `acme/release-checks`. It can also be in a folder: `acme/tools/release-checks`. A private repository works only in a project that has this repository too.

Actions that run on `push` or `merge`, and everything else in the repository, are not part of the extension.

### Make a screen

A screen is one HTML file, such as `.farstep/screens/sounds.html`. An agent can write it for you. It starts with a comment that says what it is:

```html
<!--
name: Sounds
tab: Sounds
icon: music
opens: [.mp3, .wav]
files: [assets/sounds/**]
packages: [three@0.188.0]
-->
<link rel="stylesheet" href="farstep.css" />
<ul id="list"></ul>
<script type="module">
  for (const file of await farstep.files.list()) {
    const row = document.createElement("li");
    row.textContent = file.name;
    document.querySelector("#list").append(row);
  }
</script>
```

- `tab`: the name of a tab in the side panel. `icon` is its picture.
- `opens`: the types of files that it shows when a person opens one. Farstep's own previews of text, Markdown and pictures go first.
- `files`: the project files that it can read at any time. Files that people sent in a chat are never part of this. A pattern can have 200 characters and 10 stars.
- `packages`: npm packages at exact versions. The screen loads them from `https://cdn.jsdelivr.net/npm/<package>/<file>`.

It needs `tab` or `opens`. The other keys are optional.

| Call                       | What it gives                                                           |
| -------------------------- | ----------------------------------------------------------------------- |
| `farstep.files.opened()`   | The file that the person opened, or `null` in the tab                   |
| `farstep.files.list()`     | The files that it can read: `path`, `name`, `size`, `type`, `updatedAt` |
| `farstep.files.read(path)` | The file as a `Blob`                                                    |

Catch the errors of your code and show them on the screen: Safari and the Mac app do not tell Farstep what went wrong.

A screen cannot change files, use tools, send messages or save data. It can be 100 KB, and an extension can have 5.
