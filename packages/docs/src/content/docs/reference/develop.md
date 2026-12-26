---
title: Work on Farstep
description: Run Farstep on your machine, find your way around the code, and change these docs.
---

Farstep is written in TypeScript with [Effect](https://effect.website), and deploys with [Alchemy](https://alchemy.run). The Mac app is written in Rust.

## Run it on your machine

You need Bun 1.4.4 or later.

```sh
git clone https://github.com/kcc989/farstep && cd farstep
bun install
```

Start the sample server, which holds example data and runs no agents. Then start the web app in a second terminal:

```sh
FARSTEP_DEV_TOKEN=dev bun scripts/dev-api.ts
VITE_API_URL=http://localhost:8787 bun run --cwd packages/web vite
```

Open the address that Vite prints, and sign in with the device token `dev`.

To run the real server in place of the sample one, use this. It needs no account and costs nothing: a model that follows a script gives the answers. It prints the address and the token to sign in with. It has no workspaces, so agents cannot run commands there.

```sh
bun scripts/local-server.ts
```

Before you open a pull request, run every check:

```sh
bun run check
bun scripts/local-server.ts check
```

## Where things are

| Folder              | What it holds                                            |
| ------------------- | -------------------------------------------------------- |
| `packages/contract` | The API that every app uses, as one typed definition     |
| `packages/server`   | The server: threads, projects, credentials and the proxy |
| `packages/web`      | The web app                                              |
| `packages/design`   | Colors, type and spacing                                 |
| `packages/cli`      | The command line                                         |
| `packages/install`  | The installer that `npx farstep` runs                    |
| `packages/shell`    | The desktop and mobile shell                             |
| `packages/docs`     | This site                                                |
| `packages/site`     | The public site, farstep.dev                             |
| `native/mac`        | The Mac app                                              |
| `docs`              | How each part works, and why                             |
| `changelog`         | One small file for each change that people notice        |
| `scripts`           | Setup, checks and tests for developers                   |

For how the parts work together, read [`docs/architecture.md`](https://github.com/kcc989/farstep/blob/main/docs/architecture.md) and [`docs/trust-boundaries.md`](https://github.com/kcc989/farstep/blob/main/docs/trust-boundaries.md).

## Change these docs

Each page is a Markdown file in `packages/docs/src/content/docs`. The **Edit page** link at the bottom of a page opens its file on GitHub. To see your change:

```sh
bun run --cwd packages/docs dev
```

The build fails if a link inside the site does not lead anywhere.
