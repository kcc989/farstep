# Events and automations

A project emits events. An automation listens to one event, or has a schedule, and gives an
agent a prompt. There is one system for all of this: a new feature emits an event, and does not
get a trigger setting of its own.

| What                                      | Where                                                              |
| ----------------------------------------- | ------------------------------------------------------------------ |
| Names, facts, limits, the format          | `packages/contract/src/Automation.ts`                              |
| What happened (pure functions)            | `packages/server/src/lib/Events.ts`                                |
| Matching, chains, limits, runs            | `packages/server/src/lib/Automations.ts`                           |
| Wiring: `emit`, timers, how a prompt goes | `Project.ts`                                                       |
| Events of MCP servers                     | `packages/server/src/lib/McpEvents.ts`, `McpClient.ts` (the calls) |
| Tools for agents                          | `automation_*` in `lib/OwnerTools.ts`                              |
| The list in Project settings, General     | `web/src/components/InForce.ts`, `native/mac` `in_force.rs`        |
| Ready-made routines                       | `packages/server/src/lib/Routines.ts`                              |

Actions with no agent stay in `.farstep/ci.ts` ([checks.md](checks.md)): checks and deploys on `push` and
`merge`, and code on the events of this page. For such code each event makes an automation with a
`file`, which only its switch and the file can change. Their ends are events here.

People make, change and delete automations by words in the project chat. The apps have no form for
it: General lists what a person or an agent made, with a switch, and the address for errors.

## Emit an event

`Project.emit({ name, key, title, text, url, threadId, facts })`. The same name and key again is
the same event, and is dropped, so an at-least-once caller is safe. `text` is data from outside:
the agent gets it in an `<event>` block that says so. Inside `Project.ts`, `emit` is also the place
for what Farstep itself does on an event, such as closing the issue of a merged change.

To add an event: its name, label and facts in the contract. The clients get the list from the
server (`ListAutomations`), so an older app offers it too.

Sources now: `threadChanged` (threads and changes), the end of a [workflow](workflows.md), `pipelineEnded`, the end of a review,
issues, the GitHub App's webhook (`githubEvent`; `Owner.githubProjects` knows which projects have
the repository), `POST /hooks/{projectId}/{key}` for errors from production, and feedback
([feedback.md](feedback.md)).

A thread and GitHub both tell of a thread's pull request. Both use the same key, so it is one
event.

## Events of MCP servers

A connected MCP server that has the Events extension (`io.modelcontextprotocol/events`, still a beta)
is one more source. The trigger is `mcp.event`, and its `mcp` says which connection, which of the
server's events and with which arguments. The server filters by the arguments, so there are no facts.

- `Automations` tells `McpEvents` what to listen to: `listen` when an automation is saved or turned
  on, `keep` when one is turned off or removed. Automations with the same source share one
  subscription (`mcpKey`). An automation that nothing can listen for is not saved, and the person sees
  why.
- **Webhook** when the server offers it and the address of the deployment is known, else **poll**. A
  server that refuses the webhook is polled if it permits that. Events that come only as a **push** are
  not offered: they need a connection that stays open, and a Durable Object that waits costs money.
- The address is `POST /mcp/events/{projectId}/{subscriptionId}`, public in Access. Each body is signed
  with the subscription's own secret (Standard Webhooks). The project must still be permitted to use the
  connection, or the answer is 410 and the server stops.
- An event goes to `emit` first, and the cursor is saved after it. A run that stops in the middle reads
  the same events again, and `emit` drops them by their key.
- A failure is tried again after five minutes. The automation shows it in `problem`, and also when the
  server says that it skipped events. After a pause, Farstep asks for at most one day of old events.
- The payload is data from outside. It goes into the `<event>` block, and the limits below apply.
- Subscriptions from before this became automations with the same id, secret and address (`adopt`). The
  `*McpEventSubscription*` RPCs only answer old apps.

`McpEvents.test.ts` plays all of it against a server made with the official TypeScript SDK.

## Loops and cost

- Each thread keeps its chain: the automations that led to it (`origin:` in storage). Threads and
  issues that its agent makes get the chain too, and so do messages to other threads. A person's
  message to the thread ends the chain.
- A pipeline of the default branch after a merge has the chain of the thread that merged last.
- `chainProblem`: an automation does not run on an event with itself in the chain. For the names
  in `FAILURES` it may, up to `RETRY_LIMIT`. No chain gets longer than `CHAIN_LIMIT`.
- `maxPerDay` for each automation, `PROJECT_RUNS_PER_HOUR` for all. Schedules are not counted.
- Work that an automation started cannot change automations or turn one on. One that it creates is
  saved as off.
- A fact `from: outside` (GitHub's `author_association`) starts nothing unless a filter names
  `from`.

A run that is not started is kept with its reason, so the owner sees why nothing happened.

## From the start

Each project has the automation that sorts feedback ([feedback.md](feedback.md)) and two more (`PRESETS`): the project chat looks into a failed deploy and into
checks that fail after a merge. The owner can change them or turn them off. A failed check of an
open change goes to its thread with auto-fix, not with an automation, because it counts tries for
each commit.

## Ready-made routines

`ROUTINES` holds automations for upkeep: dead code, flaky tests, CI time, bundle size and so on. Only
Mac apps from before December 2026 offer them, on a page that turns one on in one press. A routine is a
draft of a normal automation, and nothing more: after it is on, the same limits and log apply, and the
owner can change all of it.

- `traitsOf` reads the paths of the project's repositories, and `offered` leaves out what they
  cannot use: no CI routine without CI. To add one, write its draft and name the traits it needs.
- None is on from the start.
- Its automation has the id `routine-<id>`, so two presses, or two people, make one automation.
- At its time it does not run while the thread of its last run works, waits for a person or has an
  open change (`waits`). It would find the same things again and open a second change for them.
- Its prompt says how to prove a finding, when to change nothing, and how much to change at most.

Scheduled tasks from before became automations with the same id (`ready`), so their timers go on.
The `*ScheduledTask` RPCs stay for released Mac apps and show automations with a schedule.
