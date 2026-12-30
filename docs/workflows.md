# Workflows

A workflow is a small program that an agent writes. The program starts other agents in steps and says what
becomes of their results. So the plan is in code, not in the memory of one agent, and it can run again. The
format is that of Claude Code's workflows: `meta`, `agent()`, `parallel()`, `pipeline()`, `phase()`, `log()` and
`args`.

| What                                                        | Where                                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| Runs, agents, limits that apps show                         | `packages/contract/src/Workflow.ts`                            |
| One play of the program, the guide for agents               | `packages/server/src/lib/WorkflowProgram.ts`                   |
| Runs, agents, saved programs                                | `packages/server/src/lib/Workflows.ts`, used by `Project.ts`   |
| Tools: `workflow_run`, `_read`, `_save`, `_stop`, `_result` | `packages/server/src/lib/WorkflowTools.ts`                     |
| The tab of the project chat                                 | `web/src/components/Workflows.ts`, `native/mac` `workflows.rs` |

## The program runs again from its start

A run can take hours, and a program cannot wait so long in the sandbox. So it never waits. When an agent
ends, the program runs again from its start and gets all results so far in the order in which they came. The
clock and the random numbers are the same each time, so it makes the same calls and comes back to the place where
it was. A restart of the server or a new version loses nothing.

`Workflows.advance` does one such look, under a durable timer of the project. It starts when an agent's thread
changes, and every 10 minutes in case an upcall was lost.

The sandbox is the one of code mode, a Worker of its own with no network and no secrets.

## The agents

- **An agent that reads** (the usual one) is a hidden thread, as a reviewer is. It has the code of the default
  branch, and a shell and the web only if the settings allow them with no question, because nobody is there to
  answer. It changes nothing. Its last words are its result. With `schema` it gives JSON through
  `workflow_result`, which is checked, and it is told once if it forgets. It has 3 hours.
- **An agent with `change: true`** is a normal worker thread, with its own branch and change request. All rules
  for threads hold: the reviews, the merge rule and the [limit on threads](places.md). Its report is its result, also
  when its change merged and closed the thread before the run looked. If it waits for the owner, the run waits too.
  If the owner keeps another attempt at its work, the run waits for that thread.

An agent that fails gives `null`, so one bad part does not end the run. A mistake of the program, such as an
unknown model or one agent too many, is an error in the program.

Limits: 100 agents in a run, 6 of them at the same time, 3 runs of a project at the same time, 10 runs in an
hour that one chat's agent starts, and the last 30 runs are kept.

## Who gets the result

The agent that started the run gets it as its next message, so it ends its turn and has no place in the line while
it waits. When a person starts a run, the project chat gets the result. The end of a run is also the event
`workflow.finished` ([automations.md](automations.md)). A thread that is resolved stops its runs.

## Run it again

- **Save** keeps the program of a run in the project under its name.
- A repository can have its own in `.farstep/workflows/*.js`, read from the default branch only, as agent files are.
  The apps cannot change or delete these.
- **Continue** (`resume` for agents) starts a new run after a failure or a stop. An agent whose prompt and options are
  the same gives the result that it gave before, and does not run.

For a workflow at a time or on an event, make an automation for the project chat that says to run it.

## Test it

`bun scripts/local-server.ts check` has the check `workflow`: the project chat starts one with the scripted model, a
person saves it and runs it again. `Workflows.test.ts` plays a stop in the middle, a failure and the limits.
