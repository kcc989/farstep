# Product

<!-- impeccable:product-schema 1 -->

**Farstep is a remote coding environment and agent orchestrator. It runs in Cloudflare and is model
agnostic.** (owner)

This file says what Farstep is for, and how to choose when two good things conflict. Agents and
reviewers follow it. It holds for the web app, the Mac app, the site and the docs. Each line ends
with its source; "owner" is a decision of the project's owner.

## Platform

web

The Mac app is native, in Rust, and shows the same things as the web app. (AGENTS.md)

## Users

- First: solo developers and tiny teams who ship code. When needs conflict, speed and control for one
  person who ships code win. Team features and people who do not code come second, but both must
  still work. (owner)
- People who give coding work to AI agents, and who run Farstep in their own Cloudflare account.
  They write what they want, leave, and come back to answer or to review. (docs: index)
- Some of them do not use a terminal. (owner)
- Several people can share one deployment. Each has a private space, and they work together in
  shared projects. (docs: deploy/people, use/sharing)

## Product Purpose

Farstep is two things in one product:

- **A remote coding environment.** Each thread has its own workspace, in a container in the
  cloud, with the project's repositories, setup and tools. Nothing runs on the person's own machine,
  unless they open a folder of their Mac to a chat.
  (docs: start/how-it-works)
- **An agent orchestrator.** You write in a project's chat. Its agent answers, or starts and directs
  a thread for each piece of work. Threads work at the same time, each on its own branch, until
  their changes are ready for review. (docs: start/how-it-works)

It works when software gets built with less work for the person, not when the person gets more to
do. (owner)

## Positioning

Coding agents on Cloudflare, with any model. Three things together:

- **It runs in Cloudflare**, in the user's own account: the app, the containers, the files and the
  memory. Farstep has no servers of its own. (site, docs: start/how-it-works)
- **It is model agnostic.** It uses the plan or the key that the user has: Claude, ChatGPT, Google
  Antigravity, OpenRouter or the Anthropic API. The project chat and each thread can use a different
  model. (owner, docs: agents/models)
- **The user can change how it works**, and its agents can too, with Undo. (site, owner)

"You can close your laptop" is true, but it is not the main message. (owner)

## Operating Context

- People look at Farstep for a short time, between other work. What needs them must be easy to find:
  a question, an approval, a sign-in, a change to review. (docs: start/how-it-works)
- Work starts on one device and continues on another: browser, phone, Mac, command line.
  (docs: reference/apps)
- It works with the user's Git host, Linear, MCP servers and `.claude` files. (site)

## Capabilities and Constraints

- Use these words: project, project chat, thread, workspace, environment. The project chat is the
  project's own conversation, not one tab of many. A chat outside a project is normal, and a project
  is never required. (docs: start/how-it-works, owner)
- Thread states: Working, Waiting on you, Ready for review, Landing, Idle, Resolved.
  (docs: start/how-it-works)
- Providers differ in what they can do. Say so where the user chooses, and do not hide it.
  (docs: agents/models)
- A shared project runs on the organization's API keys, never on one person's sign-in.
  (docs: use/sharing)
- A deployment and the Mac app update at different times, so each must work with older versions of
  the other. (docs/versions.md)

## Brand Commitments

- The name is Farstep. It is not a Cloudflare product, and nothing may suggest that it is. (owner,
  site)
- Words are short, simple English in sentence case, and say what happens next. (docs, AGENTS.md)
- Never use a sparkle icon for AI. (owner)
- No serif type, and no colored line on the left edge of a box as an accent. (owner)

## Evidence on Hand

- The site has a walkthrough with a sample project. It is a model of the app, not a recording of a
  customer. (packages/site)
- There are no customer names, quotes, user counts or benchmarks to show. Do not invent them. Claim
  only what the docs say. (packages/docs)
- Open source, Apache 2.0. (LICENSE)

## Product Principles

1. **Do the work, do not hand it back.** An agent finishes the task. It does not leave a TODO or a
   lesson for the person. (owner)
2. **A person decides what is hard to undo.** Only a person loosens a merge rule or gives a grant,
   and the server enforces it. (docs/merging.md)
3. **Make it a setting, not one person's habit.** Do not build in one user's workflow, account or
   provider. Correct the cause, not the one case. (owner)
4. **No terminal and no raw log as the only way.** Install, update and repair need a path in plain
   words. Technical text stays behind Details. (owner, docs: start/how-it-works)
5. **The user's account belongs to the user.** Ask for the smallest access, only when it is needed.
   No central Farstep app holds rights in users' accounts. (owner)
