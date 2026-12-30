---
title: Security
description: What each part of Farstep can read, and how it keeps keys away from agents.
---

Agents run commands and read text from the internet. Farstep assumes that an agent can be tricked, and keeps your keys where the agent cannot reach them.

## Where your keys are

| Secret                                    | Who can read it                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| Network secrets, GitHub and Linear tokens | The proxy, which adds them after a request leaves the container                  |
| MCP tokens                                | The gateway that calls the MCP server                                            |
| ChatGPT, OpenRouter and Anthropic API     | The server. They never enter a container.                                        |
| Claude and Antigravity sign-ins           | The container that runs that provider's own CLI. The CLI cannot work without it. |

Farstep encrypts credentials and secrets where it stores them. The app shows only their names, never their values.

:::caution
With Claude and Antigravity, the sign-in is in the thread's container, so an agent in that thread could read it. If this matters for your work, use ChatGPT or an API key for those projects.
:::

## What a container can do

- It has no direct internet. Every request goes through the proxy, which checks the host against the [network access](/agents/environments/#network-access) you set.
- A thread works on its own branch. Agents cannot push to the default branch of your project's repositories, or merge without you or your [merge rule](/use/review/#let-finished-changes-merge-by-themselves). On GitHub, also use branch protection.
- An [artifact](/use/artifacts/) runs in a sandbox with no network and no access to your session.

## What you can do

- Install the GitHub App only on the repositories that agents need.
- Keep network access at **Limited**, and add hosts one at a time. When an agent needs a host, a card in the chat asks you.
- For strict projects, turn off **Web pages of other hosts** in the [environment](/agents/environments/#web-pages).
- Set tools that change things outside the workspace to **Ask** or **Off** in [Agent controls](/agents/controls/).
- Read a change before you merge it.
- Remove devices you do not use in **Settings > Account**.
- Keep the recovery key of your [backups](/deploy/backups/) in a password manager, not beside the files. With both, a person has all your sign-ins and secrets.
