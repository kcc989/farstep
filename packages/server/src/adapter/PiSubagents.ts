import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";
import { FOLDER_SERVER } from "../lib/FolderMcp.ts";
import { toolName } from "../lib/Mcp.ts";
import { AgentEvent } from "./Adapter.ts";

/**
 * Subagents of Farstep's own agent: those that each worker thread has from the start, and what the
 * thread shows of a subagent's work. The `task` tool that runs them is in Pi.ts.
 */

/** One custom subagent, as the Project DO lists it. */
export interface SubagentInfo {
  readonly name: string;
  readonly description: string;
  /** The file in project storage, such as `.claude/agents/reviewer.md`. */
  readonly path: string;
}

/** A subagent that needs no file. */
export interface BuiltIn {
  readonly name: string;
  readonly description: string;
  /** Claude Code's names of the tools it gets, or null for all. */
  readonly tools: ReadonlySet<string> | null;
  readonly instructions: string;
}

/**
 * The two that Claude Code has for the same work, with its names, which models and files of a
 * project know. Each runs on the model of the thread.
 */
export const BUILT_IN: ReadonlyArray<BuiltIn> = [
  {
    name: "Explore",
    description:
      "Finds things out in the code and on the web, and changes nothing. Use it for a question that needs a search through many files, when you want the answer and not the files. Say how thorough it must be.",
    // No shell: a command can change files, and this one must be safe beside other work.
    tools: new Set([
      "Read",
      "Grep",
      "Glob",
      "WebSearch",
      "WebFetch",
      ...["read", "grep", "glob"].map((tool) => `mcp__${toolName(FOLDER_SERVER, tool)}`),
    ]),
    instructions: `You find things out and change nothing: you can search and read, but not run commands or write files.
- The code is under /workspace unless your task names another folder. Use absolute paths there.
- Search wide first, with more than one name for the thing, then read only the parts that matter. Run independent searches at the same time.
- Answer with the facts that were asked for, each with its file and line. Quote code only where its exact text matters. Say what you looked for and did not find.`,
  },
  {
    name: "general-purpose",
    description:
      "Has all of your tools, also those that change files. Use it for a part of the work that stands on its own, such as a change in one area with its check, or research with many steps.",
    tools: null,
    instructions: `- Follow the repository's own instructions (AGENTS.md, CLAUDE.md, README), and write code that looks like its neighbors.
- You work in the same files as the agent that started you, and others can work there at the same time. Change only what your task needs, and leave alone changes that are not yours. Do not commit, push or change branches unless your task says so.
- Run a check that exercises your change. If none can run, say why.
- Answer with what you changed or found, the files, the checks with their results, and what is still open.`,
  },
];

/** The built-in ones, less those that a file of the project replaces. */
export const builtInBeside = (agents: ReadonlyArray<SubagentInfo>, reads: boolean) => {
  const own = new Set(agents.map(({ name }) => name.toLowerCase()));

  return BUILT_IN.filter(
    ({ name, tools }) => !own.has(name.toLowerCase()) && (tools === null || reads),
  );
};

export type ConversationId = Conversation["id"];

/** A subagent whose steps the thread shows. */
export interface Followed {
  readonly conversationId: ConversationId;
  /** The call of `task` that started it. */
  readonly callId: string;
  /** Its name. One that an older version of Farstep kept has none. */
  readonly agent?: string;
  /** The last entry that the thread has. */
  readonly at: EntryRecord["id"] | null;
}

interface Following extends Followed {
  /** Nothing more comes from it. */
  readonly over: boolean;
  /** And the thread has all of it. */
  readonly read: boolean;
}

/** Events of one entry. Ids rise over all conversations of a thread, so they give the order. */
export interface Step {
  readonly id: EntryRecord["id"];
  readonly events: ReadonlyArray<AgentEvent>;
}

const PAGE = 200;

/**
 * What the thread gets of a subagent: its calls, under the call that started it, its model calls and
 * what it cost.
 * Its words go to the agent only, and its context is not the one of the thread.
 */
export const stepsOf = (
  {
    agent = "Subagent",
    callId,
    conversationId,
  }: Pick<Followed, "agent" | "callId" | "conversationId">,
  events: ReadonlyArray<AgentEvent>,
): ReadonlyArray<AgentEvent> => {
  // Some providers count calls from zero in each conversation.
  const own = (id: string) => `sub${conversationId}.${id}`;

  return events.flatMap((event): ReadonlyArray<AgentEvent> => {
    if (AgentEvent.guards.ToolCall(event))
      return [{ ...event, callId: own(event.callId), parent: callId }];

    if (AgentEvent.guards.ToolResult(event)) return [{ ...event, callId: own(event.callId) }];

    if (AgentEvent.guards.ModelCall(event)) return [{ ...event, id: own(event.id), agent }];

    return AgentEvent.guards.Usage(event) ? [event] : [];
  });
};

/** Follows the subagents of one turn. */
export const make = (deps: {
  readonly entries: (
    id: ConversationId,
    after: EntryRecord["id"] | undefined,
    limit: number,
  ) => Promise<ReadonlyArray<EntryRecord>>;
  readonly eventsOf: (entry: EntryRecord) => ReadonlyArray<AgentEvent>;
}) => {
  const all = new Map<ConversationId, Following>();

  const change = (id: ConversationId, patch: Partial<Following>) => {
    const before = all.get(id);

    if (before !== undefined) all.set(id, { ...before, ...patch });
  };

  return {
    /** A new turn, or one that another reader began: `kept` is what that one had read. */
    begin: (kept: ReadonlyArray<Followed>) => {
      // A call that runs again after a restart can be here before its turn is read.
      const running = [...all.values()].filter(({ over }) => !over);

      all.clear();

      // One that still runs says so itself, as its call runs again.
      for (const one of kept) all.set(one.conversationId, { ...one, over: true, read: false });

      for (const one of running)
        all.set(one.conversationId, { ...(all.get(one.conversationId) ?? one), over: false });
    },
    started: (conversationId: ConversationId, callId: string, agent: string) => {
      const at = all.get(conversationId)?.at ?? null;

      all.set(conversationId, { conversationId, callId, agent, at, over: false, read: false });
    },
    ended: (conversationId: ConversationId) => change(conversationId, { over: true }),
    /**
     * Those to read now. Take them before the entries of the main conversation are read: then the
     * call that started each one is there, and so is all it did before the call's result.
     */
    open: (): ReadonlyArray<Followed & { readonly over: boolean }> =>
      [...all.values()].filter(({ read }) => !read),
    read: async (open: ReadonlyArray<Followed & { readonly over: boolean }>) => {
      const steps: Array<Step> = [];
      const read: Array<() => void> = [];

      for (const one of open) {
        const found = await deps.entries(one.conversationId, one.at ?? undefined, PAGE);
        // The oldest that is asked for is the last one that was read.
        const fresh = found.filter(({ id }) => id !== one.at);
        const last = fresh.at(-1);

        steps.push(
          ...fresh.map((entry) => ({ id: entry.id, events: stepsOf(one, deps.eventsOf(entry)) })),
        );
        read.push(() =>
          change(one.conversationId, {
            ...(last !== undefined && { at: last.id }),
            ...(one.over && found.length < PAGE && { read: true }),
          }),
        );
      }

      // Only when all could be read: else none of these steps comes to the thread.
      for (const note of read) note();

      return steps;
    },
    /** What a reader needs that goes on after a restart. */
    kept: (): ReadonlyArray<Followed> =>
      [...all.values()].map(({ over: _over, read: _read, ...followed }) => followed),
  };
};

export type Subagents = ReturnType<typeof make>;

/** The entries of all conversations in the order in which they were written. */
export const inOrder = (steps: ReadonlyArray<Step>) =>
  steps.toSorted((a, b) => a.id - b.id).flatMap(({ events }) => events);
