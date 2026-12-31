---
title: Environments and secrets
description: Set up the machine that agents work on, what it can reach, and secrets that agents use but cannot read.
---

An environment is the template for the containers in a project. Most projects need no setup: a container has Debian, Node 22, npm, Python 3, git, the GitHub CLI and common build tools, and agents install the rest.

To change the setup, open **Project settings > Environment**, or ask in the project chat, such as "let agents reach api.example.com" or "use a larger workspace". You get a card that says what changes, and why. Changes apply to new containers.

**Project settings > Environment** holds your [secrets](#network-secrets), [variables](#environment-variables) and [network access](#network-access). It also shows a workspace size or a setup script that you asked for, with a button to go back.

## Workspace size

Each container has 4 vCPU, 4 GB of memory and 8 GB of disk by default. Ask for more memory or disk if builds run out of them. Larger containers cost more: see [Cloudflare's prices](https://developers.cloudflare.com/containers/platform/pricing/).

A project chat runs no builds or tests, so with the default size its container has 2 GB of memory.

A container that runs keeps its size until it stops, 5 minutes after its last use, or 2 minutes after a review. If you choose a smaller size, a thread whose saved files do not fit keeps a larger one.

## Setup script

The script installs what your code needs. It runs with bash in the repository, after the clone and before the agent starts:

```sh
npm install -g pnpm
pnpm install
```

Farstep caches what the script installs for two days, if the script ends within five minutes. New containers then start with everything in place and skip the script. A change to the script or to a lockfile builds the cache again.

## Ready workspace

Farstep also prepares a workspace for each project, with the code on the default branch and the result of the setup script. A new thread starts from it and fetches only what is new. The first thread of a project starts without it.

With no setup script, Farstep installs what your lockfiles say, for npm, pnpm, Yarn, Bun, Cargo and uv. To turn that off, use a setup script that does nothing, such as `true`.

If your project takes minutes to compile, add a script `.farstep/prebuild.sh` to your default branch that builds it. Farstep runs it after the setup, only when it makes this workspace, so no thread waits for it. New threads and the [Verifier](/use/review/) then build only what changed. The files that it makes must be ones that git ignores. It has the time until nine minutes after the start.

Farstep makes a new one once a day while you start threads, and when a lockfile, the setup script or the repositories change. That uses a container for a few minutes.

## Environment variables

Write one `NAME=value` on each line under **Variables**, or ask in the project chat, such as "set `LOG_LEVEL` to debug". Farstep sets them in every command that the agent runs, but not in the setup script.

Agents can read these values, so do not put keys here. Use a network secret.

## Network secrets

A network secret lets an agent call a service without seeing the key. The key never enters the container. A proxy adds it to a request after the request leaves the container, and only for the websites you name.

There are two ways to add one:

- **In the chat.** When an agent needs a key, a prompt opens. Paste the key and press **Save key**. It goes straight to the environment, encrypted. The agent only reads that the key is there. **Change where it goes** shows the website and the header first.
- **In the settings.** Open **Project settings > Environment** and press **Add secret**.

Never write a key as a message: agents read your messages.

| Field                | Example          | What it does                                                                           |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| **Name**             | `STRIPE_KEY`     | What you and the agent call it                                                         |
| **Secret type**      | Bearer           | The form of the header: a bearer key, a user name and password, or headers of your own |
| **Allowed websites** | `api.stripe.com` | Only these get the key. `*.example.com` is for all subdomains                          |
| **Path prefixes**    | `/v1/`           | Only addresses under these paths get the key. Leave it empty for the whole website     |
| **Key**              | The key itself   | Nobody can read it again                                                               |

With **Custom header**, each header has its name, such as `X-API-Key`, the words before the key, such as `Bearer`, and the key.

**See what a request looks like** shows an example of what leaves Farstep.

The agent sends its request to `https://api.stripe.com` with no key, and the proxy adds the header. Nobody can read a key back, you included. To send a stored key to a new website, paste it again.

A service that repeats your key in its answer shows it to the agent. Most do not.

## Network access

| Level       | Containers can reach                                                                         |
| ----------- | -------------------------------------------------------------------------------------------- |
| **None**    | The Git hosts of the project, the agent's own model service, and hosts with a network secret |
| **Limited** | The same, plus the hosts you add, and downloads from package managers. This is the default.  |
| **Full**    | Any host                                                                                     |

Choose the level under **Network access**, or ask in the project chat. Under **Limited**:

- **Package managers** are hosts to download from, such as npm, PyPI, crates.io, Docker Hub and Debian. Agents cannot send data to these hosts. Git clones and `npm audit` work.
- **Add host** allows one more name, such as `example.com`, or `*.example.com` for all its subdomains. Agents can read from these hosts and send data to them.
- **Web pages of other hosts** is on at first. This is for reading only, and commands and the browser do not get it.

### Web pages

Web search works at each level. To open a page, an agent asks a question about it, and a small model reads the page and answers. The agent opens these at once:

- an address that you wrote in a chat, in the project's instructions or in an automation
- an address that a search found
- a link on a page that it read, to the same site
- any address on an allowed host

Any other address could carry data out, so [auto mode](/agents/controls/#auto-mode) checks it first. Your clear words count, such as "read whatever you need on example.com". When the check stops a page, you get a card with the full address:

- **Read it** opens only this page.
- **Allow all pages on** the site opens the site for this chat. A subdomain is another site.
- **Don't read it**: the agent goes on without the page.

A site can send the agent on to another site, and the agent does not ask again.

When an automation starts by itself, nobody is there to answer. The agent then goes on without a page that the check stops, and tells you at the end. To let it read the page, add the full address to the automation's prompt. After **Run now**, or when you write in the thread, the agent can ask.

To be asked about each page, set **Search the web and read pages** to **Ask**. With **Allow**, the agent opens any address with no check.

### When a host is blocked

The agent sees which host was refused. Most of the time it goes on without the host, and you hear nothing. When you sent the link yourself, or when the work cannot be finished without it, the agent asks you with one card for all the hosts that it needs. The card has the agent's reason, and says who each address belongs to, if Farstep knows. **Allow** adds the hosts to the environment. The change works at once, also for a thread that runs. If other projects use the same environment, it holds for them too. To take a host away again, remove it under **Network access**.

Agents read the logs and artifacts of GitHub Actions with no card.
