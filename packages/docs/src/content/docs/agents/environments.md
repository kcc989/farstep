---
title: Environments and secrets
description: Set up the machine that agents work on, what it can reach, and secrets that agents use but cannot read.
---

An environment is the template for the containers in a project. Open **Project settings > Environment**. Changes apply to new containers.

With no setup, a container has Debian, Node 22, npm, Python 3, git, the GitHub CLI and common build tools.

## Workspace size

Each container has 1/2 vCPU, 4 GB of memory and 8 GB of disk by default. Choose a larger **Workspace size** if builds are slow or run out of memory or disk. Larger containers cost more: see [Cloudflare's prices](https://developers.cloudflare.com/containers/platform/pricing/).

A container that runs keeps its size until it stops, 15 minutes after its last use. If you choose a smaller size, a thread whose saved files do not fit keeps a larger one.

## Setup script

The script installs what your code needs. It runs with bash in the repository, after the clone and before the agent starts:

```sh
npm install -g pnpm
pnpm install
```

Farstep caches what the script installs for two days, if the script ends within five minutes. New containers then start with everything in place and skip the script. A change to the script or to a lockfile builds the cache again. Press **Rebuild** to do it yourself.

## Environment variables

Write one `NAME=value` on each line. Farstep sets them in every command that the agent runs, but not in the setup script.

Agents can read these values, so do not put keys here. Use a network secret.

## Network secrets

A network secret lets an agent call a service without seeing the key. The key never enters the container. A proxy adds it to a request after the request leaves the container, and only for the host you name.

| Field              | Example           |
| ------------------ | ----------------- |
| **Name**           | `STRIPE_KEY`      |
| **Host**           | `api.stripe.com`  |
| **Header**         | `authorization`   |
| **Value template** | `Bearer {secret}` |
| **Value**          | The key itself    |

The agent sends its request to `https://api.stripe.com` with no key, and the proxy adds the header. Tell the agent in the project's instructions that the host needs no key. You can replace a secret later, but nobody can read it back, you included.

## Network access

| Level       | Containers can reach                                                                         |
| ----------- | -------------------------------------------------------------------------------------------- |
| **None**    | The Git hosts of the project, the agent's own model service, and hosts with a network secret |
| **Limited** | The same, plus package managers and the hosts you add. This is the default.                  |
| **Full**    | Any host                                                                                     |

Under **Limited**:

- **Allow package managers** opens a list of common hosts, such as npm, PyPI, crates.io, Docker Hub, Debian and the large cloud platforms. The page shows the full list.
- **Allowed hosts** takes names such as `example.com`, or `*.example.com` for all its subdomains.
- An agent can also read pages that you, a search result or another page named. It can read them only, and not send anything.

A request to any other host is refused, and the agent sees why.
