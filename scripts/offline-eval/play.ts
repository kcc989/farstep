/**
 * Plays a scripted turn through the server's own CLI adapter and run record. The container is a
 * stand-in that keeps the logs and offsets in memory, and the "agent" is a list of steps in the
 * output format of its CLI. Time is the script's, so two plays give the same numbers.
 */
import { DEFAULT_CONTROLS } from "@farstep/contract/Controls";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Run } from "@farstep/contract/Run";
import { Entry, type ThreadSummary, type WorkerReport } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AgentEvent } from "../../packages/server/src/adapter/Adapter.ts";
import type { CliHost, CostSeen } from "../../packages/server/src/adapter/Cli.ts";
import type { Metrics } from "./report.ts";
import { run, type Server } from "./server.ts";

export type Provider = "claude-subscription" | "antigravity-subscription";

export type Cache = "cold" | "warm";

export interface Place {
  readonly server: Server;
  readonly provider: Provider;
  readonly cache: Cache;
}

/** One step of the scripted agent: a tool call with its result, or the last words. */
export type Step =
  | {
      readonly tool: string;
      readonly input: Schema.JsonObject;
      readonly output: string;
      readonly isError?: boolean;
    }
  | { readonly say: string };

/** What the script says that things take. Not measured (docs/offline-eval.md, "Limits"). */
const STEP_MS = 2000;
const START_MS = { cold: 20_000, warm: 1000 };
const TOKENS = { new: 400, out: 120, prompt: 12_000 };
const USD = { step: 0.002, cold: 0.03, warm: 0.0012 };

const SESSION = "session-1";

const callId = (index: number) => `call-${index}`;

/** The steps as the lines that the provider's CLI prints. `first`: the number of the first step. */
const linesOf = (
  { provider, cache }: Place,
  steps: ReadonlyArray<Step>,
  first: number,
): ReadonlyArray<string> => {
  const calls = steps.length;
  const read = cache === "cold" ? 0 : TOKENS.prompt * calls;
  const written = cache === "cold" ? TOKENS.prompt : 0;

  const lines: ReadonlyArray<Schema.JsonObject> =
    provider === "claude-subscription"
      ? [
          { type: "system", subtype: "init", session_id: SESSION },
          ...steps.flatMap((step, index): ReadonlyArray<Schema.JsonObject> =>
            "say" in step
              ? [{ type: "assistant", message: { content: [{ type: "text", text: step.say }] } }]
              : [
                  {
                    type: "assistant",
                    message: {
                      content: [
                        {
                          type: "tool_use",
                          id: callId(first + index),
                          name: step.tool,
                          input: step.input,
                        },
                      ],
                    },
                  },
                  {
                    type: "user",
                    message: {
                      content: [
                        {
                          type: "tool_result",
                          tool_use_id: callId(first + index),
                          content: step.output,
                          is_error: step.isError ?? false,
                        },
                      ],
                    },
                  },
                ],
          ),
          {
            type: "result",
            subtype: "success",
            is_error: false,
            usage: {
              input_tokens: TOKENS.new * calls,
              output_tokens: TOKENS.out * calls,
              cache_read_input_tokens: read,
              cache_creation_input_tokens: written,
            },
            total_cost_usd: USD[cache] + USD.step * calls,
          },
        ]
      : [
          { type: "init", session_id: SESSION },
          ...steps.flatMap((step, index): ReadonlyArray<Schema.JsonObject> =>
            "say" in step
              ? [{ type: "message", role: "assistant", content: step.say }]
              : [
                  {
                    type: "tool_use",
                    tool_id: callId(first + index),
                    tool_name: step.tool,
                    parameters: step.input,
                  },
                  {
                    type: "tool_result",
                    tool_id: callId(first + index),
                    status: step.isError === true ? "error" : "success",
                    output: step.output,
                  },
                ],
          ),
          {
            type: "result",
            status: "success",
            stats: {
              input_tokens: TOKENS.new * calls,
              output_tokens: TOKENS.out * calls,
              cached: read,
            },
          },
        ];

  return lines.map((line) => JSON.stringify(line));
};

/** What stops the turn after `after` steps. */
export interface Break {
  readonly after: number;
  /** `object`: the Durable Object went, the CLI works on. `container`: the workspace too. */
  readonly lost: "object" | "container";
  /** The thread also forgets how far it had read, which a right one never does. */
  readonly forgets?: boolean;
  /** The agent does its first step again after the restart. */
  readonly repeats?: boolean;
}

export interface Played {
  readonly events: ReadonlyArray<AgentEvent>;
  /** Each command that gave the agent a prompt, as the shell gets it, without its quotes. */
  readonly launches: ReadonlyArray<string>;
  /** The transcript that the turn left. */
  readonly entries: ReadonlyArray<Entry>;
  readonly run: Run;
  readonly report: WorkerReport;
  readonly answer: string;
  readonly metrics: Metrics;
}

export const threadOf = (id: string, title = "Synthetic thread"): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("prj_eval"),
  kind: "worker",
  title,
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
});

/** What a thread keeps of a turn's events (`recordEvent` in Thread.ts, which needs Cloudflare). */
const entriesOf = (events: ReadonlyArray<AgentEvent>, from: number) =>
  events.flatMap((event, index): ReadonlyArray<Entry> => {
    const stamp = { id: String(from + index), at: from + index };

    if (AgentEvent.guards.Text(event))
      return [Entry.cases.Assistant.make({ ...stamp, text: event.text })];

    if (AgentEvent.guards.ToolCall(event)) {
      const { callId: id, input, name } = event;

      return [Entry.cases.ToolCall.make({ ...stamp, callId: id, name, input })];
    }

    if (AgentEvent.guards.ToolResult(event)) {
      const { callId: id, isError, output } = event;

      return [Entry.cases.ToolResult.make({ ...stamp, callId: id, output, isError })];
    }

    return [];
  });

export interface Turn {
  readonly text: string;
  readonly steps: ReadonlyArray<Step>;
  readonly broken?: Break;
  readonly requestId?: string;
  /** The number of the first entry that the turn writes. */
  readonly from?: number;
}

const ok = (output = "") => ({ exitCode: 0, output });

/** One message to a worker, to the end of its turn. */
export const play = async (
  place: Place,
  { text, steps, broken, requestId = "request-1", from = 1 }: Turn,
): Promise<Played> => {
  const { Cli, Report, Runs, Secrets } = place.server;
  const logs = new Map<string, { lines: ReadonlyArray<string>; done: boolean }>();
  const offsets = new Map<string, number>();
  const launches: Array<string> = [];
  const events: Array<AgentEvent> = [];
  let restarted = false;
  let costSeen: CostSeen | undefined;
  let stepsPlayed = 0;

  /** What the agent does with a prompt. It starts again when it gets the task a second time. */
  const work = (script: string) => {
    const first = launches.length === 0;

    launches.push(script.replaceAll(`'"'"'`, "'"));

    const skip =
      first || launches.at(-1)?.includes(text) === true || broken === undefined ? 0 : broken.after;

    const todo = broken?.repeats === true && !first ? steps : steps.slice(skip);
    const lines = linesOf(place, todo, first ? 0 : skip);

    if (first && broken !== undefined) {
      // One line for the session, then two for each step.
      stepsPlayed = broken.after;

      return { lines: lines.slice(0, 1 + broken.after * 2), done: false };
    }

    stepsPlayed += todo.length;

    return { lines, done: true };
  };

  const answer = (script: string) => {
    const read = /read-turn '([^']+)' (\d+)/.exec(script);

    if (read !== null) {
      const log = logs.get(read[1] ?? "");
      const lines = (log?.lines ?? []).slice(Number(read[2]) - 1);

      return ok(
        [
          ...lines.map((line) => `${line}\n`),
          ...(log?.done === true ? ['\n{"type":"farstep_exit","code":0}\n'] : []),
        ].join(""),
      );
    }

    // Whether the workspace still has the conversation.
    if (/^(ls \/var\/farstep\/turn-|set -- \/root\/\.claude\/projects)/.test(script))
      return { exitCode: logs.size > 0 ? 0 : 1, output: "" };

    if (script.startsWith("test -f"))
      return {
        exitCode: [...logs.keys()].some((id) => script.includes(`'${id}'`)) ? 0 : 1,
        output: "",
      };

    const head = /^head -n (\d+) .*turn-'([^']+)'/.exec(script);

    if (head !== null)
      return ok((logs.get(head[2] ?? "")?.lines ?? []).slice(0, Number(head[1])).join("\n"));

    if (script.includes("/opt/farstep/bin/turn ") || script.includes("/opt/farstep/bin/chat-turn "))
      logs.set(requestId, work(script));

    return ok();
  };

  const { ClaudeToken, AgyCache } = Secrets.AccessGrant.cases;
  const claude = place.provider === "claude-subscription";

  const host: CliHost = {
    grant: Effect.succeed(
      claude ? ClaudeToken.make({ token: "none" }) : AgyCache.make({ tarBase64: "" }),
    ),
    ensureContainer: Effect.sync(() => restarted),
    sh: (script) => Effect.sync(() => answer(script)),
    offset: (id) => Effect.sync(() => offsets.get(id) ?? 1),
    saveOffset: (id, line) => Effect.sync(() => void offsets.set(id, line)),
    costSeen: Effect.sync(() => costSeen),
    saveCostSeen: (seen) =>
      Effect.sync(() => {
        costSeen = seen;
      }),
    borrow: Effect.void,
    earlier: () => Effect.succeed(""),
  };

  const adapter = claude ? Cli.claudeAdapter(host) : Cli.antigravityAdapter(host);

  const open = (sessionId: string | null) =>
    run(
      adapter.open({
        threadId: "thr_eval",
        kind: "worker",
        runs: false,
        model: "scripted",
        credentialId: "credential",
        systemPrompt: "Synthetic.",
        sessionId,
        generation: 0,
        from: null,
        controls: DEFAULT_CONTROLS,
        servers: [],
      }),
    );

  const input = { text, requestId, attachments: [] };
  let session = await open(null);

  await run(session.send(input));

  if (broken !== undefined) {
    let results = 0;

    await run(
      session.stream.pipe(
        Stream.takeUntil((event) => {
          if (AgentEvent.guards.ToolResult(event)) results += 1;

          return results === broken.after;
        }),
        Stream.runForEach((event) => Effect.sync(() => events.push(event))),
      ),
    );

    const known = events.findLast(AgentEvent.guards.Session);

    if (broken.lost === "object") {
      const log = logs.get(requestId);
      const rest = linesOf(place, steps, 0).slice(1 + broken.after * 2);

      logs.set(requestId, { lines: [...(log?.lines ?? []), ...rest], done: true });
      stepsPlayed = steps.length;
    } else restarted = true;

    if (broken.forgets === true) {
      logs.clear();
      offsets.clear();
    }

    session = await open(known?.sessionId ?? null);
    await run(session.resume(input));
  }

  await run(
    session.stream.pipe(Stream.runForEach((event) => Effect.sync(() => events.push(event)))),
  );

  const starts = broken?.lost === "container" ? 2 : 1;
  const durationMs = START_MS[place.cache] * starts + STEP_MS * stepsPlayed;

  let draft = Runs.start({
    requestId,
    source: "person",
    text,
    model: "scripted",
    credentialId: null,
    startedAt: 0,
    lastEntryId: from - 1,
  });

  for (const event of events) draft = Runs.note(draft, event) ?? draft;

  const entries = entriesOf(events, from);

  const record = Runs.finish(draft, {
    thread: threadOf("thr_eval"),
    endedAt: durationMs,
    lastEntryId: from + events.length,
    stopped: false,
  });

  const said = await run(session.answer);

  const submitted = events
    .flatMap((event) =>
      AgentEvent.guards.ToolCall(event) && event.name.endsWith(Report.REPORT_TOOL)
        ? [Schema.decodeUnknownOption(Schema.fromJsonString(Report.Submitted))(event.input)]
        : [],
    )
    .at(-1);

  const given = submitted === undefined ? null : Option.getOrNull(submitted);
  const report = Report.reportOf(given === null ? null : Report.complete(given, null), said);

  return {
    events,
    launches,
    entries,
    run: record,
    report,
    answer: said,
    metrics: {
      durationMs: record.endedAt - record.startedAt,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      cacheReadTokens: record.cacheReadTokens,
      cacheWriteTokens: record.cacheWriteTokens,
      toolCalls: record.tools.reduce((all, { count }) => all + count, 0),
      // The Antigravity CLI does not say what a turn costs, and the server then keeps a zero.
      costUsd: claude ? record.costUsd : null,
      interventions: Report.waitingReasonOf(report) === null ? 0 : 1,
    },
  };
};
