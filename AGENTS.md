# Working on Farstep

Farstep runs coding agents on Cloudflare. TypeScript with Effect, Bun, one Rust app.

## Layout

- `packages/contract`: schemas and RPCs shared by the server and all clients. Change it first.
- `packages/server`: the Workers and Durable Objects (`Api.ts`, `Project.ts`, `Thread.ts`).
  `src/adapter` runs the agents: `Pi.ts` in the Durable Object, `Cli.ts` in a container.
  `workspace/image` is the container image, and the server writes the scripts beside it into each
  container (`lib/Tools.ts`).
- `packages/web`: the web app. `native/mac`: the Mac app in Rust, which shows the same things.
- `packages/design`: tokens and styles for both. `packages/docs`: the docs for users.
- `docs/`: how each part works and why. Read the page of the part you change, and keep it right.

## Checks

- `bun install` once, then `bun run check`: format, lint, types, stack and tests. It takes about
  20 seconds, and CI runs the same.
- `bun scripts/local-server.ts check` starts the real server on this machine and sends it a message:
  about 25 seconds, no account, no cost. Run it after a change of `packages/server`. CI runs it too.
  The unit tests do not start `Thread.ts`, `Project.ts` or `Api.ts`, so they pass when no agent can answer.
- While you work, run one test file: `bunx vitest run packages/server/src/lib/ToolSearch.test.ts`.
- Test files share their workers (`vitest.config.ts`), so a test must not leave a change behind. One
  that stubs a global, `process.env`, a module or the clock gets a worker of its own.
- `bun run fix` corrects format and most lint errors.
- Keep tests few. Most changes need none. Write one when a fault would lose work, leak a secret, spend
  money, merge or deploy wrongly, leave an agent stuck, or break an older app, and for a bug that
  came back. Do not test words, layout, order, defaults or scripts for developers, and do not repeat
  the code. Before you add a test, look for one to extend.

## See your change

- The real server and web app, with a model that follows a script: `bun scripts/local-server.ts`
  prints the address and the token (`docs/local-server.md`). Use it for what the server or an agent
  does. It has no workspaces.
- Web and API with sample data for each screen, but no agents: run
  `FARSTEP_DEV_TOKEN=devtoken bun scripts/dev-api.ts`, then
  `VITE_API_URL=http://localhost:8787 bun run --cwd packages/web vite`.
- The Mac app runs on Linux with no display. In `native/mac`: `cargo run -- --scene chat --snap
  out.png --size 1280x820` draws a screen to a picture. `bun scripts/mac-flows.ts` plays all
  scripted flows after `cargo build`. Linux needs the package `libasound2-dev`. See
  `native/mac/README.md`.
- Text that leaves its box: `bun scripts/text-fit/mac.ts [scene]` and
  `bun scripts/text-fit/web.ts [part of an address]` measure the drawn screens with very long names
  ("Text in its box" in `DESIGN.md`). CI runs both.
- A change of what people see goes in both the web app and the Mac app, with a picture of each.
- Agent behaviour (handoffs, restarts, repairs) before and after: `docs/offline-eval.md`.
- What the ideal agent would do, over several turns with a real model (costs money):
  `docs/ideal-eval.md`.
- A change of an adapter, a turn script or the approvals: `bun scripts/agent-check.ts` plays the same
  checks on all four sign-ins at no cost (`docs/agent-check.md`).
- A real deployment for a test: `docs/test-deployments.md`. A pull request that changes the server
  gets one by itself, where an agent starts a thread, asks a question, merges and deploys (`journey`).

## Rules

- A change that a person notices adds one small file to `changelog/`, in words for the person who uses
  Farstep (`changelog/README.md`). For other changes, write `Changelog: none` in a commit message. CI checks it.
- A new part of a thread gets a tab in the thread's bar (`threadTabs` in `ThreadPage.ts`, `tabs` in
  `ui/thread.rs`), not a link of its own. The bar and the panel stay the same on every tab.
- Never use a menu, select, popover or dialog of the browser or the system. Use Farstep's own
  (`Dropdown.ts`, `select.rs`, `menu.rs`; "Menus and windows" in `DESIGN.md`). The stack check fails on one.
- The stack check also fails on other design faults that the owner corrected before, such as sliding
  motion or a new color ("What the check finds" in `DESIGN.md`). Change the design, not the rule.
- A change of the contract must still read what older versions stored: new fields are optional.
- The Mac app and a deployment update at different times, in either order. `bun scripts/contract-check.ts`
  finds a change of the contract that breaks one of them (`docs/versions.md`).
- A new workspace image makes the save of every thread at rest useless, so change `workspace/image` rarely.
- A workspace that still runs gets the new scripts of `workspace/bin` while a process of the old ones
  goes on, so a change keeps the old call working.
- The repository is public. No secrets, and no weakness that is not corrected yet, in code,
  commits, issues or pull requests.
- Comments say why, in short and simple English.
