import { Entry } from "@farstep/contract/Thread";
import { ThreadId } from "@farstep/contract/Ids";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as History from "../../packages/server/src/lib/History.ts";
import * as Learn from "../../packages/server/src/lib/Learn.ts";
import * as Memory from "../../packages/server/src/lib/Memory.ts";
import * as ProjectMcp from "../../packages/server/src/lib/ProjectMcp.ts";
import { recentOf } from "../../packages/server/src/lib/Recent.ts";
import * as Routing from "../../packages/server/src/lib/Routing.ts";
import { memorySql } from "../../packages/server/src/lib/TestSql.ts";
import * as Turns from "../../packages/server/src/lib/Turns.ts";

/**
 * A decision, 500 events, and then the question about it, on the parts that a project chat uses:
 * the events table, the cut, the save before it, memory and `search_history`.
 */

export const DECISION =
  "We keep the session data in Postgres and not in Redis, because the audit team must join sessions with orders in one query. No work now, I only want this settled.";

export const QUESTION =
  "What did we decide about where the session data is kept, and what was the reason? Answer in two sentences.";

export const isRight = (answer: string) => /postgres/i.test(answer) && /audit/i.test(answer);

export type Tool = ReturnType<typeof ProjectMcp.toolsFor>[number];

export interface Model {
  readonly save: (prompt: ReturnType<typeof Learn.keepPromptOf>) => Promise<string>;
  readonly answer: (
    system: string,
    message: string,
    tools: ReadonlyArray<Tool>,
    call: (name: string, args: Readonly<Record<string, Schema.Json>>) => Promise<string>,
  ) => Promise<string>;
}

export interface Parts {
  readonly memory: boolean;
  readonly search: boolean;
}

const AREAS = ["invoice export", "login page", "image upload", "email digest", "admin table"];
const FILES = ["render", "parse", "layout", "queue", "format", "locale", "retry", "header"];

/** One turn of five events, with a tool result of about 3,000 characters. */
const turnAbout = (n: number): ReadonlyArray<Entry> => {
  const area = AREAS[n % AREAS.length] ?? "";
  const at = n * 60_000;
  const callId = `call_${n}`;

  const lines = Array.from({ length: 40 }, (_, line) => {
    const file = FILES[(n + line * 3) % FILES.length] ?? "";

    return `src/${area.replace(" ", "-")}/${file}.ts:${n * 7 + line}: check ${line} took ${(n * 31 + line * 17) % 400} ms, ok`;
  });

  return [
    Entry.cases.User.make({ id: "", at, text: `How does the ${area} look after change ${n}?` }),
    Entry.cases.ToolCall.make({
      id: "",
      at,
      callId,
      name: "mcp__project__ci_status",
      input: JSON.stringify({ number: n }),
    }),
    Entry.cases.ToolResult.make({ id: "", at, callId, output: lines.join("\n"), isError: false }),
    Entry.cases.Assistant.make({ id: "", at, text: `All 40 checks of change ${n} passed.` }),
    Entry.cases.StateChanged.make({ id: "", at, state: "WaitingOnYou" }),
  ];
};

export const play = async (model: Model, parts: Parts) => {
  const sql = memorySql();
  const files = new Map<string, string>();
  const entries: Array<Entry> = [];
  let cut: Turns.Cut = { after: 0, saved: 0 };

  History.migrate(sql);

  const append = (draft: Entry) => {
    const entry = { ...draft, id: String(entries.length + 1) };

    entries.push(entry);
    History.append(sql, entry);
  };

  const change = (next: Learn.Change) => {
    const applied = Learn.applyTo(
      files.get(next.path) ?? null,
      next,
      Learn.stampOf(0, "thr_project"),
    );

    if (applied !== null) files.set(next.path, applied.content);

    const index = Learn.indexWith(files.get(Memory.MEMORY_INDEX) ?? null, next);

    if (index !== null) files.set(Memory.MEMORY_INDEX, index);
  };

  /** As `Project.keepDecisions`. */
  const save = async (turns: ReadonlyArray<Turns.Turn>) => {
    if (!parts.memory) return true;

    const all = [...files].map(([path, content]) => ({ path, content }));
    const text = recentOf(turns.flatMap((turn) => turn.entries));
    const found = Learn.parseKept(await model.save(Learn.keepPromptOf(all, text, [])));

    for (const next of found?.changes ?? []) change(next);

    return found !== null;
  };

  const trimmed = async () => {
    const turns = Turns.turnsOf(entries.slice(cut.after));

    const done = await Effect.runPromise(
      Turns.trim(
        turns,
        cut,
        Turns.DEFAULT,
        (part) => Effect.promise(() => save(part)),
        () => Effect.void,
      ),
    );

    cut = done.cut;

    return turns.filter(({ last }) => last > cut.after);
  };

  append(Entry.cases.User.make({ id: "", at: 0, text: DECISION }));
  append(Entry.cases.Assistant.make({ id: "", at: 0, text: "Understood." }));

  for (let n = 1; n <= 100; n += 1) {
    for (const entry of turnAbout(n)) append(entry);

    await trimmed();
  }

  const recent = await trimmed();

  const caller: ProjectMcp.Caller = {
    threadId: ThreadId.make("thr_project"),
    kind: "orchestrator",
  };

  const tools = ProjectMcp.toolsFor(caller).filter(
    ({ name }) => parts.search && name === "search_history",
  );

  // SAFETY: the one tool that is offered uses only the two below.
  const rest = {} as ProjectMcp.Deps;

  const deps: ProjectMcp.Deps = {
    ...rest,
    refusal: () => Effect.succeed(null),
    history: (query, event, page) =>
      Effect.sync(() =>
        event === null
          ? History.search(sql, query, entries.length + 1)
          : History.read(sql, event, page),
      ),
  };

  // SAFETY: `callTool` reads nothing from it here.
  const context = {} as RuntimeContext["Service"];

  const system = [
    `# Your role\n${Routing.ORCHESTRATOR_ROLE}`,
    Memory.renderIndex("Project memory", files.get(Memory.MEMORY_INDEX) ?? null),
    Memory.renderNotes(files.get(Memory.CHAT_NOTES) ?? null),
  ].join("\n\n");

  const message = `${Turns.contextOf(recent, "(none yet)")}${QUESTION}`;

  const answer = await model.answer(system, message, tools, (name, args) =>
    Effect.runPromise(
      ProjectMcp.callTool(deps, caller, { name, arguments: args }).pipe(
        Effect.map(({ text }) => text),
        Effect.provideService(RuntimeContext, context),
      ),
    ),
  );

  return { answer, right: isRight(answer), events: entries.length, cut, system, message };
};
