# Farstep

**[farstep.dev](https://farstep.dev)**

A cloud-agent platform on Cloudflare: one orchestrator thread per project, worker
threads that each own a workspace, a branch and a PR, and five ways to connect a model:
a Claude, ChatGPT or Google Antigravity plan, or an OpenRouter or Anthropic API key. The
user docs are in `packages/docs`; see `docs/` for the design.

![A project chat in the Mac app, with the project's threads beside it](docs/images/project-chat.png)

![A thread open beside the project chat, with its change ready to merge](docs/images/thread.png)

![The home screen, where a new chat starts](docs/images/home.png)

## Deploy your own

Run your own copy on your own Cloudflare account (Workers Paid plan):

```sh
npx farstep       # signs in to Cloudflare in the browser, deploys, prints your claim link
```

Or let your coding agent do it. Paste this into Claude Code, Codex or another agent that
can run commands on your machine:

```txt
Install Farstep (https://github.com/kcc989/farstep) on my Cloudflare account.
Use plain words, tell me only what I must know or do, and do not show me the full log.

1. Check that this is macOS or Linux, with git and Node 20 or newer. Ask me before you install anything that is missing.
2. Tell me that I need the Workers Paid plan ($5 a month) and R2 turned on in Cloudflare. Then ask me, in one message:
   - What is the name for this copy? (default: farstep)
   - May Farstep show me what it costs? This makes a token that can only read usage. (default: no)
   - May my projects deploy to this Cloudflare account? This makes a token that can change Workers there. (default: no)
3. Run this command with my answers. It takes 5 to 15 minutes, so run it in the background and write its output to a log file:
   FARSTEP_COST=off FARSTEP_DEPLOYS=off npx --yes farstep --name farstep --yes
4. The log shows a Cloudflare address and a code, and the page can open by itself. Give me both and wait. I sign in and approve it myself, within 5 minutes. Never do that for me, and never ask me for a password or an API token.
5. If the command stops, tell me in one sentence what I must do, with the link from the log. When I am done, run the same command again: it goes on from there. If it lists several Cloudflare accounts, ask me which one, and put CLOUDFLARE_ACCOUNT_ID=<id> before the command.
6. At the end, give me the claim link from the log. I open it myself, because the first device that opens it becomes the owner. Do not open it, and do not send it anywhere else.

Do not change Farstep's code. Do not open the .env file of the copy or the files in ~/.alchemy. Do not delete anything on Cloudflare.
```

No terminal? [Fork the repo](https://github.com/kcc989/farstep/fork) and let GitHub Actions deploy it. See
[docs/self-host.md](docs/self-host.md) for both paths, the token permissions
and what it costs.

## Develop

```sh
bun install
bun run check     # format, lint (anti-slop rules are errors), types, stack check, tests
bun run deploy    # alchemy deploy (needs Cloudflare credentials)
```

Stack: TypeScript strict, Effect 4, Effect RPC, Effect UI, Alchemy v2, oxlint, oxfmt.

## Packages

- `packages/contract`: the one RPC contract (Effect Schema + Effect RPC)
- `packages/server`: Api Worker and Durable Objects (threads, projects, credentials, owner)
- `packages/web`: the Effect UI client (also installable as an app)
- `packages/shell`: Tauri shell for desktop and mobile, loading the web build
- `native/mac`: the native Mac app in Rust with Rune (Casey's one exception to TypeScript and Effect UI; contract and tokens are generated from the TypeScript sources)
- `packages/cli`: a second client on the same contract
- `packages/install`: the `farstep` npm package (`npx farstep`): install, update and remove a copy
- `packages/docs`: the user docs site (Astro Starlight), deployed on its own with `bun run --cwd packages/docs deploy`
- `packages/site`: the public site at farstep.dev (Astro), deployed on its own with `bun run --cwd packages/site deploy`. It takes the install prompt from this file
- `packages/design`: design tokens, the only place colors and type live

## First use

Open the claim link that the install printed (or the web URL and paste the
claim code). That claims the deployment and signs in that device. Farstep then takes you
through three steps: connect a model, add a passkey for your other devices, and start a
first chat. For work on code, create a project.

See `docs/acceptance.md` for the acceptance checks.

## License

[Apache 2.0](LICENSE). [NOTICE](NOTICE) lists the work by others in this repository.
