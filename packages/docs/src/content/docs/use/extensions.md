---
title: Extensions
description: Install agents and checks that somebody else wrote, or share your own.
---

An extension adds agents and code to your project from another repository on GitHub. Use one to share the same checks between your projects, or to use what other people made.

## Install one

Say it in the project chat, such as "install the extension acme/release-checks". You get a card that shows:

- each agent, and whether it only reads or also runs commands
- each action of its code, and the events that start it
- which addresses it can reach
- a link to its files

Nothing runs before you say yes. The extension then works for all repositories of the project.

Only install an extension that you trust. It can stop a merge, write issues and give work to your agents, which adds to your usage. It cannot let a change merge that your own rules hold.

## Update or remove one

An extension stays at the version that you said yes to. Its author cannot change what runs in your project. To get a newer version, ask the project chat to update it. The card then links to what changed.

To remove one, ask the project chat. Its agents and code stop, and its checks hold no change any more. To see what is installed, ask "which extensions do we have?".

You can also turn off one agent or one action. The project settings show what is on, under **General**.

## Make one

An extension has the same files as your own project:

- [agents](/use/review/#review-agents) in `.farstep/agents/`
- [actions on events](/agents/checks/#react-to-other-events) in `.farstep/ci.ts`

Put them on the default branch of a public repository on GitHub. Others install it with its name, such as `acme/release-checks`. A private repository works only in a project that has this repository too.

Actions that run on `push` or `merge`, and everything else in the repository, are not part of the extension.
