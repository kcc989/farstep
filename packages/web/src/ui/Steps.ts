import { isCardTool } from "@farstep/contract/Card";
import { isFetchTool, isSearchTool } from "@farstep/contract/Web";

/**
 * How a block of agent steps reads when it is closed, as Claude shows it:
 * "Searched the web, read a page". Each kind of step is one phrase.
 */
export type StepKind =
  | "search"
  | "page"
  | "browser"
  | "command"
  | "file"
  | "edit"
  | "code"
  | "plan"
  | "card"
  | "find"
  | "program"
  | "subagent"
  | "tool";

const KINDS: ReadonlyMap<string, StepKind> = new Map([
  ["bash", "command"],
  ["shell", "command"],
  ["run", "command"],
  ["read", "file"],
  ["read_file", "file"],
  ["view", "file"],
  ["write", "edit"],
  ["write_file", "edit"],
  ["edit", "edit"],
  ["edit_file", "edit"],
  ["multiedit", "edit"],
  ["grep", "code"],
  ["glob", "code"],
  ["search", "code"],
  ["ls", "code"],
  ["todowrite", "plan"],
  ["taskcreate", "plan"],
  ["taskupdate", "plan"],
  ["tasklist", "plan"],
  ["update_plan", "plan"],
  ["exitplanmode", "plan"],
  ["browser", "browser"],
  // Pi's name and Claude Code's.
  ["tool_search", "find"],
  ["toolsearch", "find"],
  ["codemode", "program"],
  ["run_program", "program"],
  // Claude Code's names, the second from its older versions. Pi has "task" too.
  ["agent", "subagent"],
  ["task", "subagent"],
]);

/**
 * The name a step goes by: a shell command that drives the workspace browser
 * (`browser open ...`) reads as a browser step, not as a command.
 */
export const stepNameOf = (step: { readonly name: string; readonly input?: string }) =>
  KINDS.get((step.name.split("__").at(-1) ?? step.name).toLowerCase()) === "command" &&
  /"(command|cmd)"\s*:\s*"(\\n|\s)*browser\s/.test(step.input ?? "")
    ? "browser"
    : step.name;

export const stepKindOf = (name: string): StepKind => {
  if (isSearchTool(name)) return "search";

  if (isFetchTool(name)) return "page";

  if (isCardTool(name)) return "card";

  return KINDS.get((name.split("__").at(-1) ?? name).toLowerCase()) ?? "tool";
};

/** The phrase for `count` steps of one kind, and the phrase while one runs. */
const PHRASES: Record<StepKind, { done: (count: number) => string; live: string }> = {
  search: { done: () => "searched the web", live: "Searching the web" },
  page: {
    done: (count) => (count === 1 ? "read a page" : `read ${count} pages`),
    live: "Reading a page",
  },
  browser: {
    done: (count) => (count === 1 ? "used the browser" : `used the browser ${count} times`),
    live: "Using the browser",
  },
  command: {
    done: (count) => (count === 1 ? "ran a command" : `ran ${count} commands`),
    live: "Running a command",
  },
  file: {
    done: (count) => (count === 1 ? "read a file" : `read ${count} files`),
    live: "Reading a file",
  },
  edit: {
    done: (count) => (count === 1 ? "edited a file" : `made ${count} edits`),
    live: "Editing a file",
  },
  code: { done: () => "searched the code", live: "Searching the code" },
  plan: { done: () => "updated the task list", live: "Planning" },
  find: { done: () => "looked for tools", live: "Looking for tools" },
  program: {
    done: (count) => (count === 1 ? "ran a program" : `ran ${count} programs`),
    live: "Running a program",
  },
  subagent: {
    done: (count) => (count === 1 ? "ran a subagent" : `ran ${count} subagents`),
    live: "Running a subagent",
  },
  card: { done: () => "looked up live facts", live: "Looking up live facts" },
  tool: {
    done: (count) => (count === 1 ? "used a tool" : `used ${count} tools`),
    live: "Using a tool",
  },
};

const capital = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/** "Searched the web, read 2 pages": each kind once, in the order it first ran. */
export const stepsSummary = (names: ReadonlyArray<string>) => {
  const counts = new Map<StepKind, number>();

  for (const name of names) {
    const kind = stepKindOf(name);

    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }

  if (counts.size === 0) return "Thought";

  return capital([...counts].map(([kind, count]) => PHRASES[kind].done(count)).join(", "));
};

/** "Ran 6 commands": the row that stands for several steps of one kind until it is opened. */
export const stepGroupLabel = (kind: StepKind, count: number) => capital(PHRASES[kind].done(count));

/**
 * The calls of subagents, by the call that started each one, and the rest. A call whose start is
 * not here stays with the rest, so that it does not go missing.
 */
export const apart = <Call extends { readonly callId: string; readonly parent?: string }>(
  calls: ReadonlyArray<Call>,
) => {
  const known = new Set(calls.map(({ callId }) => callId));
  const main: Array<Call> = [];
  const inside = new Map<string, Array<Call>>();

  for (const call of calls) {
    if (call.parent === undefined || call.parent === call.callId || !known.has(call.parent))
      main.push(call);
    else inside.set(call.parent, [...(inside.get(call.parent) ?? []), call]);
  }

  return { main, inside };
};

/** Each step of these kinds has a row of its own, whatever stands beside it. */
const ALONE: ReadonlySet<StepKind> = new Set(["search", "page", "subagent"]);

/**
 * Steps as the open block lists them: each web step and subagent is its own row, and a run of other
 * steps of one kind (commands, file reads, edits) is one row that opens to the single steps.
 */
export const groupSteps = <Step extends { readonly name: string; readonly input?: string }>(
  steps: ReadonlyArray<Step>,
): ReadonlyArray<{ readonly kind: StepKind; readonly steps: ReadonlyArray<Step> }> => {
  const groups: Array<{ kind: StepKind; steps: Array<Step> }> = [];

  for (const step of steps) {
    const kind = stepKindOf(stepNameOf(step));
    const last = groups.at(-1);

    if (last !== undefined && last.kind === kind && !ALONE.has(kind)) last.steps.push(step);
    else groups.push({ kind, steps: [step] });
  }

  return groups;
};

/** What the block says while the agent works in it: the step that runs, or the thinking between steps. */
export const stepsLive = (names: ReadonlyArray<string>, running: boolean) => {
  const last = names.at(-1);

  return last === undefined || !running ? "Thinking" : PHRASES[stepKindOf(last)].live;
};
