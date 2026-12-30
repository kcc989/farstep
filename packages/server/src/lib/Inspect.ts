import type {
  ContextPart,
  ModelCall,
  PromptSection,
  RunCalls,
  ThreadInspection,
} from "@farstep/contract/Inspect";

import { ContextPart as Part } from "@farstep/contract/Inspect";
import { Entry } from "@farstep/contract/Thread";
import type { Provider } from "@farstep/contract/Credential";
import type { Message } from "@earendil-works/pi-ai";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AgentEvent } from "../adapter/Adapter.ts";
import type * as Prompt from "./Prompt.ts";
import type * as Runs from "./Runs.ts";
import { tokensOf } from "./Turns.ts";

/**
 * What the session inspector shows of a thread (docs/architecture.md, "The session inspector").
 * A number that no provider gave stays null here, so that nobody reads a guess as a fact.
 */

/** Runs whose model calls a thread keeps, and the calls of one run. */
export const RUNS_KEPT = 30;

const CALLS_KEPT = 300;

type CallEvent = Extract<AgentEvent, { readonly _tag: "ModelCall" }>;

/** In the order of their start. */
export const CALLS = "calls:";

export const callsKey = (run: Pick<Runs.Draft, "id" | "startedAt">) =>
  `${CALLS}${String(run.startedAt).padStart(15, "0")}:${run.id}`;

export const begin = (draft: Runs.Draft): RunCalls => ({
  id: draft.id,
  ...(draft.source !== undefined && { source: draft.source }),
  prompt: draft.prompt,
  startedAt: draft.startedAt,
  endedAt: null,
  costUsd: null,
  calls: [],
  dropped: 0,
});

const toolsWith = (before: ModelCall["tools"], more: ModelCall["tools"]) => [
  ...before,
  ...more.filter(({ id }) => !before.some((tool) => tool.id === id)),
];

/** The run with what one event says of a model call. A log that is read again changes nothing. */
export const noted = (run: RunCalls, event: CallEvent): RunCalls => {
  const before = run.calls.find(({ id }) => id === event.id);
  const agent = event.agent ?? before?.agent;

  const call: ModelCall = {
    id: event.id,
    model: event.model ?? before?.model ?? null,
    startedAt: before?.startedAt ?? event.startedAt ?? null,
    endedAt: event.endedAt ?? before?.endedAt ?? null,
    inputTokens: event.inputTokens ?? before?.inputTokens ?? null,
    outputTokens: event.outputTokens ?? before?.outputTokens ?? null,
    cacheReadTokens: event.cacheReadTokens ?? before?.cacheReadTokens ?? null,
    cacheWriteTokens: event.cacheWriteTokens ?? before?.cacheWriteTokens ?? null,
    costUsd: event.costUsd ?? before?.costUsd ?? null,
    tools: toolsWith(before?.tools ?? [], event.tools ?? []),
    ...(agent !== undefined && { agent }),
  };

  if (before !== undefined)
    return { ...run, calls: run.calls.map((item) => (item.id === event.id ? call : item)) };

  const calls = [...run.calls, call];
  const over = Math.max(0, calls.length - CALLS_KEPT);

  return { ...run, calls: calls.slice(over), dropped: run.dropped + over };
};

/** The run at its end. Tokens with no cost: its CLI does not report one. */
export const ended = (run: RunCalls, draft: Runs.Draft, at: number): RunCalls => ({
  ...run,
  endedAt: at,
  costUsd: draft.costUsd === 0 ? null : draft.costUsd,
});

/** The newest call of the thread's own agent that has its numbers. */
export const lastCall = (runs: ReadonlyArray<RunCalls>) =>
  runs
    .toSorted((a, b) => b.startedAt - a.startedAt)
    .flatMap(({ calls }) => calls.toReversed())
    .find((call) => call.agent === undefined && call.inputTokens !== null);

/** What the call sent and what it wrote: the next call starts from there. */
export const usedBy = (call: ModelCall | undefined) =>
  call === undefined
    ? null
    : (call.inputTokens ?? 0) +
      (call.cacheReadTokens ?? 0) +
      (call.cacheWriteTokens ?? 0) +
      (call.outputTokens ?? 0);

/** Text longer than this is judged by its start. */
const SAMPLE = 8000;

/** `tokensOf` for text of any length: a full context has megabytes. */
export const tokensAbout = (text: string) =>
  text.length <= SAMPLE
    ? tokensOf(text)
    : Math.round((tokensOf(text.slice(0, SAMPLE)) * text.length) / SAMPLE);

/** Items of one part; the small ones are one line together. */
const ITEMS = 12;

interface Pile {
  tokens: number;
  readonly items: Map<string, number>;
}

/** Adds up text under the name of a part, and in it under the name of an item. */
const piles = () => {
  const parts = new Map<string, Pile>();

  const add = (part: string, tokens: number, item?: string) => {
    const pile = parts.get(part) ?? { tokens: 0, items: new Map<string, number>() };

    pile.tokens += tokens;

    if (item !== undefined) pile.items.set(item, (pile.items.get(item) ?? 0) + tokens);

    parts.set(part, pile);
  };

  const total = () => [...parts.values()].reduce((sum, { tokens }) => sum + tokens, 0);

  const all = () =>
    ordered([...parts].map(([name, { items, tokens }]) => partOf(name, tokens, [...items])));

  return { add, all, total };
};

const partOf = (
  name: string,
  tokens: number,
  items: ReadonlyArray<readonly [string, number]>,
): ContextPart => {
  const sorted = items
    .flatMap(([item, size]) => (size > 0 ? [{ name: item, tokens: size }] : []))
    .toSorted((a, b) => b.tokens - a.tokens);

  const rest = sorted.slice(ITEMS);

  return {
    name,
    tokens,
    items:
      rest.length < 2
        ? sorted
        : [
            ...sorted.slice(0, ITEMS),
            {
              name: `${rest.length} more`,
              tokens: rest.reduce((sum, item) => sum + item.tokens, 0),
            },
          ],
  };
};

const ordered = (parts: ReadonlyArray<ContextPart>) =>
  parts.filter(({ tokens }) => tokens > 0).toSorted((a, b) => b.tokens - a.tokens);

const INSTRUCTIONS = "Instructions from Farstep";
const TOOLS = "Tools";
const SUMMARY = "Summary of earlier turns";
const MESSAGES = "Messages to the agent";
const ANSWERS = "Answers";
const THINKING = "Thinking";
const CALLED = "Tool calls";
const RESULTS = "Tool results";
const UNSEEN = "Not seen by Farstep";

const textOf = (content: Exclude<Message, { role: "assistant" }>["content"]) =>
  Array.isArray(content)
    ? content.map((part) => (part.type === "text" ? part.text : "")).join("\n")
    : content;

/** What the next request of Farstep's own agent sends. `summaries`: the messages that sum up others. */
export const partsOfRequest = (
  messages: ReadonlyArray<Message>,
  summaries: ReadonlySet<Message>,
): ReadonlyArray<ContextPart> => {
  const { add, all } = piles();
  const tools = new Map<string, number>();
  const sections = new Map<string, number>();

  for (const message of messages) {
    if (message.role === "system") {
      add(INSTRUCTIONS, tokensAbout(textOf(message.content)));

      for (const [name, text] of Object.entries(message.sections ?? {}))
        sections.set(name, text === null ? 0 : tokensAbout(text));

      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);

      for (const tool of message.toolsAdded ?? [])
        tools.set(tool.name, tokensAbout(JSON.stringify(tool)));
    } else if (message.role === "user") {
      add(summaries.has(message) ? SUMMARY : MESSAGES, tokensAbout(textOf(message.content)));
    } else if (message.role === "toolResult") {
      add(RESULTS, tokensAbout(textOf(message.content)), message.toolName);
    } else {
      for (const part of message.content) {
        if (part.type === "text") add(ANSWERS, tokensAbout(part.text));
        else if (part.type === "thinking") add(THINKING, tokensAbout(part.thinking));
        else add(CALLED, tokensAbout(JSON.stringify(part.arguments)), part.name);
      }
    }
  }

  for (const [name, tokens] of tools) add(TOOLS, tokens, name);

  for (const tokens of sections.values()) add(INSTRUCTIONS, tokens);

  return all();
};

/**
 * The same from what the chat shows, for a CLI that says nothing of its context. From the newest
 * entry back, until the count that the provider gave is reached: what is older was cut or summed up.
 */
export const partsOfChat = (
  prompt: ReadonlyArray<Pick<PromptSection, "tokens">>,
  entries: ReadonlyArray<Entry>,
  used: number,
): ReadonlyArray<ContextPart> => {
  const { add, all, total } = piles();

  const calls = entries.filter(Entry.guards.ToolCall);
  const names = new Map(calls.map(({ callId, name }) => [callId, name]));

  /** What a subagent did is in a context of its own. */
  const helpers = new Set(
    calls.flatMap(({ callId, parent }) => (parent === undefined ? [] : [callId])),
  );

  const sent = prompt.reduce((sum, { tokens }) => sum + tokens, 0);

  add(INSTRUCTIONS, Math.min(sent, used));

  for (const entry of entries.toReversed()) {
    const [part, text, item] = Entry.guards.User(entry)
      ? [MESSAGES, entry.text, undefined]
      : Entry.guards.Assistant(entry)
        ? [ANSWERS, entry.text, undefined]
        : Entry.guards.ToolCall(entry) && !helpers.has(entry.callId)
          ? [CALLED, entry.input, entry.name]
          : Entry.guards.ToolResult(entry) && !helpers.has(entry.callId)
            ? [RESULTS, entry.output, names.get(entry.callId)]
            : [MESSAGES, "", undefined];

    const tokens = tokensAbout(text);

    if (total() + tokens > used) break;

    if (tokens > 0) add(part, tokens, item);
  }

  add(UNSEEN, used - total());

  return all();
};

const Sized = Schema.Struct({ name: Schema.String, tokens: Schema.Number });

/** What Claude Code answers to `get_context_usage`. */
const Counted = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({
      ...Sized.fields,
      id: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
    }),
  ),
  totalTokens: Schema.Number,
  mcpTools: Schema.optional(Schema.Array(Sized)),
  memoryFiles: Schema.optional(
    Schema.Array(Schema.Struct({ path: Schema.String, tokens: Schema.Number })),
  ),
  skills: Schema.optional(
    Schema.Struct({ skillFrontmatter: Schema.optional(Schema.Array(Sized)) }),
  ),
  messageBreakdown: Schema.optional(
    Schema.Struct({
      toolCallTokens: Schema.optional(Schema.Number),
      toolResultTokens: Schema.optional(Schema.Number),
      attachmentTokens: Schema.optional(Schema.Number),
      assistantMessageTokens: Schema.optional(Schema.Number),
      userMessageTokens: Schema.optional(Schema.Number),
    }),
  ),
});

const decodeCounted = Schema.decodeUnknownOption(Schema.fromJsonString(Counted));

/** The parts as Claude Code counted them, or null when this is not its answer. */
export const partsCounted = (raw: string): ReadonlyArray<ContextPart> | null =>
  Option.match(decodeCounted(raw), {
    onNone: () => null,
    onSome: ({ categories, mcpTools, memoryFiles, messageBreakdown: said, skills }) => {
      const itemsOf = (id: string | undefined): ReadonlyArray<readonly [string, number]> => {
        if (id === "mcp_tools") return (mcpTools ?? []).map((tool) => [tool.name, tool.tokens]);

        if (id === "memory_files")
          return (memoryFiles ?? []).map((file) => [file.path, file.tokens]);

        if (id === "skills")
          return (skills?.skillFrontmatter ?? []).map((skill) => [skill.name, skill.tokens]);

        if (id === "messages")
          return [
            [RESULTS, said?.toolResultTokens ?? 0],
            [CALLED, said?.toolCallTokens ?? 0],
            [ANSWERS, said?.assistantMessageTokens ?? 0],
            [MESSAGES, said?.userMessageTokens ?? 0],
            ["Notes and files that Claude Code adds", said?.attachmentTokens ?? 0],
          ];

        return [];
      };

      return ordered(
        categories
          .filter(({ id, kind }) =>
            kind === undefined
              ? id !== "free_space" && id !== "autocompact_buffer"
              : kind === "used",
          )
          .map(({ id, name, tokens }) => partOf(name, tokens, itemsOf(id))),
      );
    },
  });

/** What was read last of what fills the context. */
export const Filled = Schema.Struct({
  /** The session that it is about: a rewind or another model starts a new one. */
  session: Schema.NullOr(Schema.String),
  /** The newest model call then. */
  call: Schema.NullOr(Schema.String),
  at: Schema.Number,
  /** By the agent, not by us. */
  counted: Schema.Boolean,
  parts: Schema.Array(Part),
});

export type Filled = typeof Filled.Type;

/** What the note under the context says of where the numbers come from. */
export const noteOf = (from: "counted" | "request" | "chat", provider: Provider | null) =>
  ({
    counted: "Claude Code counted these parts.",
    request:
      "The parts are an estimate of what the last turn left in the context. The total is the provider's own count.",
    chat:
      provider === "claude-subscription"
        ? "The parts are an estimate from this chat. After a turn, while the workspace still runs, Claude Code counts them itself."
        : "The parts are an estimate from this chat, because this agent does not report them.",
  })[from];

/** What an agent is told that Farstep has no text of. */
export const unseenBy = (provider: Provider | null) => {
  if (provider === "claude-subscription")
    return "Claude Code adds its own prompt, its tools and the CLAUDE.md files of the project. Farstep does not get that text.";

  return provider === "antigravity-subscription"
    ? "Antigravity adds its own prompt, its tools and the rules files of the project. Farstep does not get that text."
    : null;
};

const sectionOf = ({ key, text }: Prompt.Section): PromptSection => ({
  key,
  text,
  tokens: tokensAbout(text),
});

const filled = (sections: ReadonlyArray<Prompt.Section>) =>
  sections.filter(({ text }) => text.trim() !== "");

/**
 * The prompt as the agent knows it. `told`: what its conversation was told; null when it starts
 * with the next message, or gets the whole prompt with each one.
 */
export const promptOf = (
  told: Prompt.Told | null,
  next: ReadonlyArray<Prompt.Section>,
): Pick<ThreadInspection["prompt"], "sections" | "sent"> => {
  if (told === null) return { sent: false, sections: filled(next).map(sectionOf) };

  const first = filled(told.first);
  // Empty: what it knows by now is not sure, and the next message tells it all again.
  const now = told.now.length === 0 ? first : filled(told.now);
  const started = new Map(first.map(({ key, text }) => [key, text]));

  return {
    sent: true,
    sections: [
      ...now.map((section): PromptSection => {
        const before = started.get(section.key);

        return {
          ...sectionOf(section),
          ...(before === undefined
            ? { change: "added" as const }
            : before !== section.text && { change: "changed" as const }),
        };
      }),
      ...first
        .filter(({ key }) => !now.some((section) => section.key === key))
        .map((section): PromptSection => ({ ...sectionOf(section), change: "removed" })),
    ],
  };
};
