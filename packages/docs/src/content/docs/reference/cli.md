---
title: Command line
description: List projects, message threads and connect providers from a terminal.
---

The command line works from a copy of the repository. It needs [Bun](https://bun.sh).

## Set it up

1. Get the code:

   ```sh
   git clone https://github.com/kcc989/farstep && cd farstep
   bun install
   ```

2. In the app, open **Settings > Profile and sign-in > Devices** and make a token.

3. Set your server and the token:

   ```sh
   export FARSTEP_API=https://farstep.example.com/api
   export FARSTEP_TOKEN=<your token>
   ```

`FARSTEP_API` is your deployment's web address with `/api` at the end. Behind [Cloudflare Access](/deploy/access/), also set `FARSTEP_ACCESS_CLIENT_ID` and `FARSTEP_ACCESS_CLIENT_SECRET`.

Run a command with `bun packages/cli/src/main.ts`:

```sh
bun packages/cli/src/main.ts projects
```

## Commands

| Command                             | What it does                                              |
| ----------------------------------- | --------------------------------------------------------- |
| `projects`                          | Lists your projects and their ids                         |
| `new-project <name> [owner/repo]`   | Makes a project, with a GitHub repository if you name one |
| `threads <projectId>`               | Lists a project's threads and their states                |
| `send <threadId> <text>`            | Sends a message to a thread                               |
| `watch <threadId>`                  | Shows a thread's conversation and follows it              |
| `land <threadId>`                   | Merges the thread's pull request or change                |
| `credentials`                       | Lists your model sign-ins and their status                |
| `connect <provider> [credentialId]` | Signs in to a provider on this machine                    |

To message a project's chat, use the orchestrator id that `new-project` prints.

## Connect a provider

```sh
bun packages/cli/src/main.ts connect claude
```

The provider is `claude`, `chatgpt` or `antigravity`. The command runs that provider's own CLI, so you need `claude`, `codex` or `agy` on the machine. Your browser opens, you approve the sign-in, and there is no code to copy. The sign-in you already have on the machine does not change.

To renew a sign-in, add its id from the `credentials` command.
