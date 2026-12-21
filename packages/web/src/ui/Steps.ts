import { isFetchTool, isSearchTool } from "@farstep/contract/Web";

/**
 * How a block of agent steps reads when it is closed, as Claude shows it:
 * "Searched the web, read a page". Each kind of step is one phrase.
 */
export type StepKind = "search" | "page" | "command" | "file" | "edit" | "code" | "plan" | "tool";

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
]);

export const stepKindOf = (name: string): StepKind => {
  if (isSearchTool(name)) return "search";

  if (isFetchTool(name)) return "page";

  return KINDS.get((name.split("__").at(-1) ?? name).toLowerCase()) ?? "tool";
};

/** The phrase for `count` steps of one kind, and the phrase while one runs. */
const PHRASES: Record<StepKind, { done: (count: number) => string; live: string }> = {
  search: { done: () => "searched the web", live: "Searching the web" },
  page: {
    done: (count) => (count === 1 ? "read a page" : `read ${count} pages`),
    live: "Reading a page",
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
  plan: { done: () => "updated the plan", live: "Planning" },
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

/** What the block says while its last step runs. */
export const stepsLive = (names: ReadonlyArray<string>) => {
  const last = names.at(-1);

  return last === undefined ? "Thinking" : PHRASES[stepKindOf(last)].live;
};
