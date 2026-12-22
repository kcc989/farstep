# Differentiation: what Farstep must build to stand out

Date: 2026-12-22. Sources: the vendors' own docs and pricing pages, and trade press where
the vendor's page could not be read (marked). Repository state: `main` at `42cec68`.

The owner's vision combines three things:

1. the UX of Claude Code and Claude Code Projects (cloud threads, an orchestrator with
   worker threads, PRs);
2. being model agnostic;
3. the customizability of Pi Roam.

`docs/feature-audit.md` shows that (1) is mostly built. This doc looks at where (2) and (3)
can make Farstep different from the rest of the market.

## What "Pi Roam" is

**Pi Roam is a real product.** Earendil announced it as a public alpha on 2026-12-21, the
day before this doc ([announcement](https://earendil.com/posts/pi-roam/),
[product page](https://pi.dev/roam), [docs](https://docs.earendil.com/pi/latest/roam)).
It belongs to the "pi" family. Mario Zechner wrote the minimal, extensible coding agent
`pi` and brought it to Earendil, Armin Ronacher's company, in April 2026
([Zechner](https://mariozechner.at/posts/2026-04-08-ive-sold-out),
[Ronacher](https://lucumr.pocoo.org/2026/4/8/mario-and-earendil/)). pi.dev now lists three
products: the Pi CLI, Pi Roam and Pi Durable ([pi.dev](https://pi.dev)).

- **What it is.** Earendil calls it "a small operating system for agents". It is a shared,
  multiplayer space in a browser or desktop app, and a coding app ships in it.
- **Customization.** Everything is a plugin, the coding app included, written against
  Earendil's Chord system. Agents can write new plugins, such as an issue tracker or a
  calendar, and the built-in plugins can be turned off.
- **Hosting.** It runs on a machine you control (a desktop, or an always-on server).
  Remote access goes through your own tunnel or Radius, Earendil's optional paid service.
- **Status.** Open source, in alpha.

**Farstep is already built on Roam's foundations.** Mode A runs on
`@earendil-works/pi-ai`, `pi-durable`, `pi-codemode` and `chord` (root `package.json`;
`packages/server/src/adapter/Pi.ts`). Pi Roam is built on the same Durable and Chord
libraries. The customization layer Roam shows off can therefore be built from the same
parts Farstep's Mode A already uses.

**What the owner meant (my reading).** I assume the owner meant Earendil's Pi Roam. It
fits the description and shares Farstep's stack. Other candidates with similar names:

- [`pi-roam`](https://pi.dev/packages/pi-roam): a third-party pi extension by w-winter.
  `/roam` moves a running pi session into tmux so it can be continued over SSH.
- [`pi-roam-code`](https://pi.dev/packages/pi-roam-code): a pi extension that runs the
  roam-code analysis CLI around each turn.
- The Pi CLI itself ([repo](https://github.com/earendil-works/pi), MIT). Its extension
  model is the source of the "customizable" reputation:
  - TypeScript extensions that add tools, commands, keys, event hooks and UI
  - skills and prompt templates
  - themes
  - npm or git packages
  - `SYSTEM.md` to replace the system prompt

  It leaves out MCP, sub-agents, plan mode and permission prompts on purpose, and says to
  build them as extensions instead.

## 1. Comparison

Facts as of December 2026. "BYOK" means bring your own API key.

| Product                                                                                                                                      | UX model                                                                                                                                                                                                                     | Model choice                                                                                                                    | Customization                                                                                                                                           | Hosting                                                                                                                    | Pricing                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Farstep**                                                                                                                                  | Web, desktop, mobile, Mac app and CLI. One orchestrator per project; worker threads each get a workspace, branch and PR. Also: review agents, auto-fix, Linear, schedules, artifacts as tabs, several people per deployment. | Claude and ChatGPT subscriptions; Anthropic and OpenRouter keys; Antigravity. Any credential per thread, orchestrator included. | `.claude/` skills, agents, commands, hooks, plugins and marketplaces in every mode; MCP (2026-07-28 revision); artifacts with data and tools; code mode | Your own Cloudflare account, one command (`npx farstep`); nothing calls home                                               | Free (Apache 2.0). Cloudflare Workers Paid ($5/mo) plus usage, plus your model plans                         |
| **Claude Code** ([projects](https://code.claude.com/docs/en/claude-projects), [web](https://code.claude.com/docs/en/claude-code-on-the-web)) | CLI, desktop and cloud sessions (GA since Sep 2026). Projects (beta): a coordinator plus parallel worker threads, a branch and PR each. Agent teams (experimental). Auto-fix PRs. Slack via Claude Tag                       | Claude only. Self-hosted runners can call Bedrock or Vertex                                                                     | CLAUDE.md, skills, plugins and marketplaces, hooks, subagents, MCP, Agent SDK. Project threads skip a repo's `.mcp.json` and hooks                      | Anthropic cloud. Self-hosted runners (Team/Enterprise beta), but the control plane and transcripts stay with Anthropic     | Pro $20, Max $100, Ultra $200; Team $25/$125 a seat ([pricing](https://claude.com/pricing))                  |
| **OpenAI Codex** ([cloud](https://learn.chatgpt.com/docs/cloud))                                                                             | Cloud tasks from web, mobile and desktop; CLI with subagents. Diffs become PRs. `@codex review`, Linear, Slack                                                                                                               | OpenAI only. An API key works in the CLI and IDE only; Bedrock provider                                                         | AGENTS.md, skills, plugins, MCP, custom agents, SDK, App Server ([docs](https://developers.openai.com/codex/concepts/customization))                    | Cloud tasks run on OpenAI only                                                                                             | Plus $20; Pro $100–500; Business $25/user ([pricing](https://learn.chatgpt.com/docs/pricing))                |
| **Grok Build (was Cursor)** ([rename](https://thenextweb.com/news/grok-build-cursor-rename-spacexsi-agents-window))                          | Desktop, web and mobile cloud agents. Since Dec 7, "multiplayer": @Build in Slack, Teams, Linear or Jira, and teammates steer one agent                                                                                      | Grok and Composer included; Claude, Gemini and GPT at API price. OpenAI's future there is unclear                               | MCP, team skills, TS and Python SDK ([docs](https://docs.grok.com/build/agents-window/sdk/typescript))                                                  | Cloud loop. Self-hosted workers run tools only ([docs](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted)) | X Subscription; cloud agents from Premium $30 ([pricing](https://docs.grok.com/x-subscription/pricing))      |
| **GitHub Copilot coding agent + Agent HQ** ([docs](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent))      | Assign an issue: one branch and PR per task; Agent Merge fixes CI and conflicts. Agent HQ also takes Claude and Codex agents (preview)                                                                                       | Several vendors, picked by plan; no BYOK found                                                                                  | Custom instructions, custom agents, skills, MCP, hooks                                                                                                  | github.com; self-hosted Actions runners                                                                                    | Usage credits: Pro $10 … Enterprise $39/seat ([plans](https://docs.github.com/en/copilot/get-started/plans)) |
| **Devin** ([integrations](https://docs.devin.ai/integrations))                                                                               | Cloud sessions from web, Slack and Linear; desktop app                                                                                                                                                                       | Not verified (docs blocked)                                                                                                     | Not verified (docs blocked)                                                                                                                             | Cognition cloud; dedicated tenant or in your VPC ([VPC](https://docs.devin.ai/enterprise/vpc/overview))                    | Pro $20, Max $200, Teams $80/mo, Enterprise in ACUs (from search snippets)                                   |
| **OpenHands** ([repo](https://github.com/OpenHands/OpenHands))                                                                               | "Agent Canvas": local web GUI and CLI that also drive Claude Code, Codex, Gemini CLI and opencode over ACP. Automations from Slack, GitHub and Linear                                                                        | Any model (BYOK)                                                                                                                | Python SDK, Agent Server, MCP                                                                                                                           | MIT, self-hostable; OpenHands Cloud                                                                                        | Free; Teams $500/mo for 10 users ([pricing](https://openhands.dev/pricing))                                  |
| **Amp** ([manual](https://ampcode.com/manual))                                                                                               | Editor extensions dropped (Mar 2026). Web, desktop, mobile and CLI. "Orbs" (a cloud machine per thread), "Puck" (coordinates agents), Spaces for teams, Slack and Linear                                                     | Several vendors; ChatGPT sign-in; BYOK through OpenRouter, Bedrock, Vertex, gateways                                            | Plugins, skills; Puck over MCP                                                                                                                          | Closed source; self-hosted orbs and runners                                                                                | Free with BYOK; $20–200 tiers ([pricing](https://ampcode.com/docs/pricing))                                  |
| **opencode** ([docs](https://opencode.ai/docs))                                                                                              | TUI, desktop (beta), web via `opencode pair`, HTTP server, share links, GitHub agent                                                                                                                                         | Many providers, BYOK; Zen and Go gateways                                                                                       | Custom agents and subagents, skills, plugins, MCP, commands, JS SDK                                                                                     | MIT; server runs in Docker                                                                                                 | Free; Go $10/mo                                                                                              |
| **Cline** ([Replit news](https://www.replit.com/news/replit-acquires-cline))                                                                 | VS Code and JetBrains, CLI, desktop, agent teams, schedules. Bought by Replit on 2026-12-16; hosted plans are ending                                                                                                         | Nearly any provider, local models                                                                                               | MCP, `.clinerules`, skills, SDK plugins with hooks                                                                                                      | Apache 2.0                                                                                                                 | Free with BYOK; hosted credits end 2027-01-15 ([pricing](https://cline.bot/pricing))                         |
| **Roo Code → Roomote** ([roomote.dev](https://roomote.dev/))                                                                                 | Roo Code shut down 2026-05-15. Roomote: a self-hosted cloud agent with parallel tasks, chat apps, five git hosts and four trackers                                                                                           | Any model, BYOK, local                                                                                                          | Uses opencode as its harness                                                                                                                            | Apache 2.0, self-hosted                                                                                                    | Free; you pay for the machines and models                                                                    |
| **Factory** ([pricing](https://factory.com/pricing))                                                                                         | `droid` CLI, desktop with parallel Droids, Missions, Slack, Teams, Linear and Jira, GitHub Action                                                                                                                            | All models on paid plans; BYOK incl. Ollama                                                                                     | Custom droids, skills, plugins (hooks, MCP); **reads Claude Code plugin layouts** ([docs](https://docs.factory.ai/cli/configuration/plugins))           | Closed; on-premise on Enterprise                                                                                           | Free (BYO inference), Pro $20 … Max $200; Teams $60 + $40/seat                                               |
| **Pi CLI** ([repo](https://github.com/earendil-works/pi))                                                                                    | Terminal app, print/JSON, RPC and SDK; branching session trees                                                                                                                                                               | 40+ providers; Claude, ChatGPT and Copilot subscriptions ([models](https://pi.dev/models))                                      | TS extensions (tools, commands, hooks, UI), skills, prompt templates, themes, packages, `SYSTEM.md`. No MCP or sub-agents by design                     | Local                                                                                                                      | Free, MIT                                                                                                    |
| **Pi Roam** ([post](https://earendil.com/posts/pi-roam/))                                                                                    | Desktop and browser; multiplayer sessions with roles; main agent plus sub-agents; shareable links                                                                                                                            | pi-ai providers (not stated for Roam itself)                                                                                    | **Everything is a plugin**; agents write plugins; npm, git or folder install; reads `.pi/`, `mcp.json`, AGENTS.md, skills                               | Your own machine; tunnel or paid Radius                                                                                    | Open source, alpha; no published price                                                                       |

Also seen: Kilo Code (MIT extensions, cloud agents at about $0.60/hr, per
[kilo.ai](https://kilo.ai/pricing) search results); Goose, now under the Linux Foundation's
Agentic AI Foundation (Apache 2.0, 85+ providers, [repo](https://github.com/block/goose));
Aider (Apache 2.0, any model; recent activity unconfirmed).

Market moves in 2026 worth knowing:

- Cursor was bought by SpaceX and renamed Grok Build
  ([247wallst](https://247wallst.com/investing/2026/12/01/the-cursor-name-is-gone-spacex-just-renamed-it-grok-build/),
  [Cursor blog](https://cursor.com/blog/joining-spacex)).
- Cline went to Replit.
- Roo Code shut down.
- Amp dropped its editor extensions.

Open, independent, model-agnostic tools are being absorbed or narrowed, which leaves room.

## 2. Crowded and open

### Table stakes (everyone has it; Farstep must match, not lead)

| Area                                                         | Who has it                                          | Farstep                                    |
| ------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------------ |
| Cloud task that ends in a PR, several in parallel            | Claude Code, Codex, Grok Build, Copilot, Devin, Amp | Have                                       |
| Start from Slack, Linear or a GitHub issue                   | All vendor products, Factory, Roomote               | Linear and GitHub have; **Slack is a gap** |
| Auto-fix CI and review comments on the PR                    | Claude Code, Copilot (Agent Merge), Amp             | Have (`lib/AutoFix.ts`)                    |
| MCP, skills, AGENTS.md or CLAUDE.md, custom subagents, hooks | Nearly all                                          | Have                                       |
| Mobile and desktop apps                                      | Claude, Codex, Grok Build, Amp, Factory             | Have                                       |
| Several models in a picker                                   | Grok Build, Copilot, Amp, Factory, opencode         | Have, but only five credential kinds       |
| Self-hosted _runners_ (vendor keeps the control plane)       | Claude Code, Grok Build, Copilot, Amp               | Beyond: Farstep hosts the whole thing      |

### Open (few or none do it well)

1. **A self-hosted control plane with the full projects UX.** The vendor clouds let you
   host runners, but the loop, the transcripts and the orchestration stay with them.
   - OpenHands and Roomote are self-hostable, but have no orchestrator plus worker-threads
     model.
   - Pi Roam is self-hosted, but needs an always-on machine and a tunnel.
   - Farstep is the only one found that runs the whole projects UX serverless in the
     owner's own cloud account, always reachable and scaled to zero.
2. **Mixing vendors inside one project.** The model-agnostic tools let you pick a model per
   session. Nobody makes it a project policy: orchestrator on one model, workers on
   another, and a reviewer from a _different vendor_ checking the work.
   - Agent HQ lets you pick a different agent per issue, but does not have one vendor
     review another vendor's work.
   - Farstep can already run a Claude subscription, a ChatGPT subscription and an
     OpenRouter key side by side in one project. That is the rare part.
3. **Subscriptions from several vendors in the cloud, within the vendors' rules.** Pi CLI
   and Amp take ChatGPT or Claude sign-ins locally. Farstep's Mode B runs the unmodified
   vendor CLIs in the cloud, and Mode A uses the Codex subscription through pi-ai. Few
   cloud products combine a person's existing subscriptions.
4. **A cloud workspace the agent can extend (Roam's idea, in the cloud and in a team).**
   - Roam's "everything is a plugin, agents write plugins" is local, single-machine and
     alpha.
   - Vendor clouds offer plugins only as Claude Code-style bundles of skills, hooks and
     MCP, never as new UI in the product.
   - Farstep already has the pieces for this: artifacts with saved data, MCP tools,
     project reads and tabs (`lib/ArtifactTools.ts`, `lib/PageProject.ts`, `Project.tabs`).
5. **One customization format on every model.** Farstep runs `.claude/` skills, hooks,
   agents and commands in Mode A on any model (`lib/Customize.ts`; Pi adapter hooks). Only
   Factory reads Claude Code plugins in a non-Claude agent. Nobody reads Claude, pi
   (`.pi/`) and Codex (`.agents/skills`) layouts together.

## 3. Candidate differentiation angles

### A. "A workspace your agents extend": Roam-style plugins, in your own cloud

Farstep becomes the place where an agent can build the tool the team is missing, such as
a release board, a triage view, a deploy button or a new tool. The result installs into
the project as a plugin and is shared with everyone on the deployment. It is the
self-hosted, cloud and multiplayer version of Pi Roam.

What exists:

- artifacts with versions, saved data, gated MCP tools and project reads; up to five tabs
  (`docs/architecture.md`, Artifacts)
- Pi extensions inside Mode A (`defineExtension` in `adapter/Pi.ts`)
- the QuickJS `Programs` worker for untrusted code (`packages/server/src/Programs.ts`,
  `lib/CodeMode.ts`)
- plugins and marketplaces for Claude threads (`enabledPlugins`, PR 48)
- review agents (`lib/ReviewAgents.ts`), CI actions (`.farstep/ci.ts`, `docs/checks.md`)
  and schedules

What it takes:

- **A plugin format.** A `.farstep/plugin.json` manifest that bundles the following, with
  its schema in a new `packages/contract/src/Plugin.ts`:
  - artifact pages and tabs
  - skills, commands and agents (`.claude/` layout)
  - MCP connections
  - review agents
  - schedules
  - CI actions
- **Install from git, npm or a zip.** Reuse the zip path of the Skills pages.
- **An agent tool to make one.** A `plugin_create` tool on the `project` server
  (`lib/ProjectMcp.ts`).
- **Owner-written tools for Mode A.** Run them as code-mode programs in the `Programs`
  sandbox, so a plugin's tool needs no new trust boundary (`docs/trust-boundaries.md`).

Risk: a plugin's scope and permissions. Reuse the per-tool allow/ask/deny of
`contract/Controls.ts` and the per-page tool grants of `lib/ArtifactTools.ts`.

### B. "Every vendor on one team": model policy per role, with cross-vendor review

Each role gets the model it is best and cheapest at, set as a project policy. For example:
a fast model for the orchestrator, Claude Code on the subscription for workers, and GPT on
the ChatGPT subscription as the reviewer. Turning on "reviewed by a different vendor"
catches the blind spots of one model family.

What exists:

- credential and model per project with a per-thread override (`docs/architecture.md`,
  Run modes)
- `lib/ModelRoute.ts`, which already routes chat versus code between two Anthropic
  credentials
- a model per review agent (`docs/review-agents.md`)
- cost per run (`ListRuns`, `contract/Run.ts`)

What it takes:

- **Role defaults.** Add a `roles` field to project settings: orchestrator, worker,
  reviewer, titles. `route` reads the role.
- **A cross-vendor review rule.** One rule in `lib/Reviews.ts`.
- **Cost and outcome per model**, from the run records.

### C. "Any model, really": open the provider list

Today `Provider` in `packages/contract/src/Credential.ts` has five values. pi-ai, which
Mode A already uses, covers 40+ providers, among them the GitHub Copilot subscription,
Gemini, Bedrock, Vertex, Groq and any OpenAI-compatible endpoint
([pi.dev/models](https://pi.dev/models)).

What it takes:

- an "OpenAI-compatible endpoint" credential (base URL plus key, held in the `Credential`
  DO)
- a few named providers wired through `adapter/Pi.ts` and `lib/ProviderModels.ts`
- local models through a tunnel host on the `Egress` allow list

Mode A gets all of these at once, because the loop is pi-ai.

### D. "You own all of it": the self-hosted control plane as the headline

The positioning is the whole product, not only a runner, in the owner's own Cloudflare
account for about $5 a month plus usage. Transcripts, memory and credentials never leave
it.

What exists: `npx farstep` (`packages/install`), the fork-and-deploy path, a Cloudflare
cost readout (`lib/CloudflareCost.ts`), several people per deployment (`docs/people.md`).

What it takes is mostly finishing and saying it:

- backup and restore of a deployment (Durable Object data, R2, Artifacts)
- a one-page cost estimate in the installer
- an "upgrade safely" check in `npx farstep update`

### E. "Bring your setup from any agent": one customization layer for every model

Farstep reads the customization of every major agent, so a team keeps what it built and
can switch models freely. It already maps `.claude/` to every run mode.

What it takes:

- read the other agents' layouts in the same sync as `.claude/` (`lib/Customize.ts`):
  - pi's `.pi/` (skills, prompts, `SYSTEM.md`, AGENTS.md)
  - Codex `.agents/skills`
  - opencode agents
- map Pi prompt templates to `/` commands (`web/src/ui/Slash.ts`)

Small, and it backs up B and C.

**Ranking of the angles.** A, B and C fit the owner's vision best. A is the Roam part, B
and C are the model-agnostic part, and both stand on the projects UX already built. D is
the moat that makes A to C believable. E is cheap support for B and C.

## 4. Features to build first

Ranked by how much they set Farstep apart for the effort. Sizes: S = a few days,
M = one to two weeks, L = several weeks.

| #   | Feature                                                                                                                                        | Angle        | Size | Main places in the repo                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---- | ----------------------------------------------------------------------------------- |
| 1   | **Model per role** in project settings (orchestrator, worker, reviewer, titles), plus a "review with a different vendor" switch                | B            | S    | `contract/Project.ts`, `lib/ModelRoute.ts`, `lib/Reviews.ts`, web Settings          |
| 2   | **OpenAI-compatible endpoint credential** plus named pi-ai providers (Copilot sign-in, Gemini, Bedrock)                                        | C            | M    | `contract/Credential.ts`, `Credential.ts`, `adapter/Pi.ts`, `lib/ProviderModels.ts` |
| 3   | **Read `.pi/`, `.agents/skills` and AGENTS.md** next to `.claude/`; Pi prompt templates as `/` commands                                        | E            | S    | `lib/Customize.ts`, `contract/Customization.ts`, `web/src/ui/Slash.ts`              |
| 4   | **Farstep plugins v1**: manifest, install from git or zip, bundles pages and tabs, skills, MCP, review agents, schedules; the agent can author | A            | L    | new `contract/Plugin.ts`, `Project.ts`, `lib/ProjectMcp.ts`, `lib/ArtifactStore.ts` |
| 5   | **Same task, two models**: start one task as two worker threads on different credentials, compare diff, checks and cost side by side           | B            | M    | `lib/Routing.ts`, `lib/Diff.ts`, `contract/Run.ts`, review pane                     |
| 6   | **Model scorecard**: cost, time, CI pass rate and merge rate per model from run records                                                        | B            | S    | `lib/Runs.ts`, an artifact or Usage page                                            |
| 7   | **Plugin tools in Mode A** run as sandboxed programs (`Programs` worker), gated by controls                                                    | A            | M    | `Programs.ts`, `lib/CodeMode.ts`, `contract/Controls.ts`                            |
| 8   | **Slack entry point** (mention the app, a thread starts, the report comes back)                                                                | table stakes | M    | modeled on `lib/Linear.ts`                                                          |
| 9   | **Live shared project**: invite by link with roles, people watch a thread live                                                                 | A            | L    | `docs/people.md`, `lib/Team.ts`, `lib/Spaces.ts`                                    |
| 10  | **Backup and restore** of a deployment                                                                                                         | D            | M    | `packages/install`                                                                  |

Why this order:

- Items 1 and 3 are small and change the story at once ("every vendor on one team" and
  "bring your setup").
- Item 2 makes "model agnostic" literal.
- Item 4 is the big bet that gives the Roam angle a product shape. It comes after 1–3 so
  that plugins can carry model policies too.

## Owner's positioning

<!-- TODO(owner): write this section yourself. -->

**Positioning statement (one sentence):** TODO

**Top three target users:** TODO

Questions to start from:

1. Who today pays for two or more model subscriptions and is annoyed that each product
   locks them to one?
2. What does a person get from owning the whole deployment that a self-hosted runner from
   Anthropic or Grok Build cannot give them?
3. If the agent can build plugins for Farstep, what is the first one _you_ would ask it
   for?
