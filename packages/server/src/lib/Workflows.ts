import { ThreadId } from "@farstep/contract/Ids";
import { Effort } from "@farstep/contract/Controls";
import type { ThreadSummary } from "@farstep/contract/Thread";
import {
  MAX_WORKFLOW_AGENTS,
  SavedWorkflow,
  WORKFLOW_AT_ONCE,
  WorkflowAgent,
  type WorkflowList,
  WorkflowRun,
  WorkflowStart,
} from "@farstep/contract/Workflow";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import * as HandBack from "./HandBack.ts";
import type * as Kv from "./Kv.ts";
import * as WorkflowProgram from "./WorkflowProgram.ts";

/**
 * The workflows of one project: the runs, the agents that they start, and the saved programs.
 * `advance` moves a run: it looks what its agents did, runs the program again from its start with
 * their results (WorkflowProgram.ts), and starts the agents that the program asks for next. A
 * durable timer calls it when a thread changed, so a restart of the server loses nothing.
 * See docs/workflows.md.
 */

/** What a reading agent did, from its thread. */
export interface StepState {
  /** Nothing runs there and nothing is left to run. */
  readonly rest: boolean;
  /** Its last words. */
  readonly text: string | null;
  /** Why it could not work. */
  readonly problem: string | null;
}

/** An agent to start. */
export interface Step {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly prompt: string;
  readonly requestId: string;
  readonly model: string | undefined;
  readonly effort: Effort | undefined;
  /** The run's starter, whose work this is. */
  readonly by: ThreadId | null;
  readonly chain: ReadonlyArray<string>;
}

/** What this needs from the project and its threads. */
export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly now: () => number;
  readonly newRunId: () => string;
  readonly newThreadId: () => ThreadId;
  readonly play: (
    runId: string,
    program: WorkflowProgram.Program,
  ) => Effect.Effect<WorkflowProgram.Played>;
  /** The programs in the repositories. */
  readonly files: Effect.Effect<
    ReadonlyArray<{ readonly file: string; readonly text: string }>,
    never,
    RuntimeContext
  >;
  /** Read them again, at most once a minute. */
  readonly refresh: Effect.Effect<void, never, RuntimeContext>;
  /** Null when the threads can run on the model, else why not. */
  readonly modelProblem: (
    model: string | undefined,
    effort: Effort | undefined,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Start an agent that only reads. The same step again is the same thread and message. */
  readonly read: (step: Step) => Effect.Effect<void, never, RuntimeContext>;
  /** Send one more message to such an agent. */
  readonly remind: (
    step: Pick<Step, "threadId" | "requestId" | "prompt">,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly stepState: (threadId: ThreadId) => Effect.Effect<StepState, never, RuntimeContext>;
  /** Start a worker thread, which can change code. */
  readonly change: (step: Omit<Step, "threadId">) => Effect.Effect<ThreadId, never, RuntimeContext>;
  readonly thread: (id: ThreadId) => Effect.Effect<ThreadSummary | null, never, RuntimeContext>;
  readonly stop: (threadId: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  readonly erase: (threadId: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** The starter gets the result as its next message. A string is why it does not. */
  readonly watch: (
    by: ThreadId,
    runId: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Give the result to the starter, or to the project chat. */
  readonly tell: (
    run: WorkflowRun,
    requestId: string,
    text: string,
    chain: ReadonlyArray<string>,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly ended: (
    run: WorkflowRun,
    chain: ReadonlyArray<string>,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Call `advance` for the run after this time. Another call with the same key replaces it. */
  readonly later: (
    key: string,
    runId: string,
    afterMs: number,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

const Agent = Schema.Struct({
  ...WorkflowAgent.fields,
  /** The same work has the same key, in every run. */
  key: Schema.String,
  /** Its thread has the prompt. */
  sent: Schema.Boolean,
  /** It was told once more to give its result. */
  reminded: Schema.Boolean,
  /** Starts that failed. */
  tries: Schema.Int,
});

type Agent = typeof Agent.Type;

const Run = Schema.Struct({
  ...WorkflowRun.fields,
  agents: Schema.Array(Agent),
  /** Names the program, to know if it is saved. */
  hash: Schema.String,
  /** The program sees the time and the random numbers of the first run, also when it goes on in a new one. */
  seed: Schema.String,
  clock: Schema.Number,
  /** The run whose results this one takes. */
  keep: Schema.NullOr(Schema.String),
  /** The automations that led to it. */
  chain: Schema.Array(Schema.String),
  /** The agents that ended, in that order. */
  order: Schema.Array(Schema.Int),
  /** The starter knows the result. */
  told: Schema.Boolean,
  /** Times in a row that the sandbox failed. */
  lost: Schema.Int,
});

type Run = typeof Run.Type;

/** The parts that are long, apart from the run: a list needs none of them. */
const Asked = Schema.Struct({
  prompt: Schema.String,
  options: WorkflowProgram.AgentOptions,
});

const Result = Schema.Struct({ at: Schema.Number, outcome: WorkflowProgram.Outcome });

const Link = Schema.Struct({ runId: Schema.String, id: Schema.Int });

const Saved = Schema.Struct({ ...SavedWorkflow.fields, script: Schema.String });

const runKey = (runId: string) => `workflow-run:${runId}`;

const scriptKey = (runId: string) => `workflow-script:${runId}`;

const askedKey = (runId: string, id: number) => `workflow-asked:${runId}:${id}`;

const resultKey = (runId: string, id: number) => `workflow-result:${runId}:${id}`;

/** Which run a thread works for. */
const linkKey = (threadId: string) => `workflow-of:${threadId}`;

const savedKey = (name: string) => `workflow:${name.toLowerCase()}`;

const ACTIVE_LIMIT = 3;

const RUNS_KEPT = 30;

const PROMPT_LIMIT = 20_000;

/** Characters of one agent's result. */
const RESULT_LIMIT = 50_000;

/** Characters of a run's result, for the agent and the people who read it. */
const END_LIMIT = 20_000;

const TEXT_LIMIT = 300;

const START_TRIES = 3;

const LOST_TRIES = 5;

const AGAIN_MS = 15_000;

/** A thread tells of its end a moment before it is at rest. */
const SOON_MS = 1500;

/** For the case that the news of a thread was lost. */
const LOOK_MS = 10 * 60_000;

const AGE_LIMIT_MS = 3 * 60 * 60_000;

/** The tool with which an agent gives a result that fits a schema. */
export const RESULT_TOOL = "workflow_result";

/** Run ids begin with it. A thread that waits for one says so (Thread.ts). */
export const RUN_PREFIX = "wfr";

/** What an agent that only reads is told. */
export const STEP_ROLE = `You are one agent of a workflow: a program started you for one part of a larger job, and reads your answer. Nobody talks with you here and nobody answers questions.

Do what the message asks and nothing more. You have the project's code on its default branch, and you can run commands and look things up on the web. You change nothing for others: no commit, push, pull request or message. What you write in the workspace is gone after your turn.

When you have the tool ${RESULT_TOOL} of the "project" server, your result is one call of it, and then your turn ends with one short sentence. Else your last message is the result: only what was asked, complete, with no words about how you worked. If you cannot do it, say why there. Check a claim against the code or the source before you give it.`;

const REMIND = `Your turn ended with no result. Call the tool ${RESULT_TOOL} of the "project" server now, with what you found.`;

const cut = (text: string, limit: number) =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n[cut: ${text.length - limit} more characters]`;

const textOf = (value: Schema.Json | undefined) =>
  value === undefined || value === null
    ? ""
    : Predicate.isString(value)
      ? value
      : JSON.stringify(value, null, 2);

const hashOf = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((bytes) =>
      Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const readJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** People type words; a program gets them as a string. */
const jsonOf = (args: string) =>
  args.trim() === "" ? "" : Option.isSome(readJson(args)) ? args : JSON.stringify(args);

const isOver = ({ state }: Agent) => state === "done" || state === "failed";

const publicOf = (
  {
    chain: _chain,
    clock: _clock,
    hash,
    keep: _keep,
    lost: _lost,
    order: _order,
    seed: _seed,
    told: _told,
    ...run
  }: Run,
  saved: ReadonlySet<string>,
): WorkflowRun => ({
  ...run,
  saved: saved.has(hash),
  agents: run.agents.map(
    ({ key: _key, reminded: _reminded, sent: _sent, tries: _tries, ...agent }) => agent,
  ),
});

const labelOf = ({ options, prompt }: typeof Asked.Type) =>
  (options.label ?? prompt).trim().replaceAll(/\s+/g, " ").slice(0, 80);

const STATE_WORDS = { running: "runs", done: "is done", failed: "failed", stopped: "was stopped" };

/** One line for a run, for an agent. */
export const lineOf = (run: WorkflowRun) =>
  `- ${run.id} "${run.name}": ${STATE_WORDS[run.state]}, ${run.agents.filter(({ state }) => state === "done" || state === "failed").length} of ${run.agents.length} agents ended`;

/** What a run did, for an agent. */
export const describe = (run: WorkflowRun) =>
  [
    `The workflow "${run.name}" (run ${run.id}) ${STATE_WORDS[run.state]}.`,
    ...(run.phase === null || run.state !== "running" ? [] : [`It is at the step "${run.phase}".`]),
    ...(run.agents.length === 0
      ? []
      : [
          `Agents:\n${run.agents
            .map(
              (agent) =>
                `- ${agent.id} [${agent.state}] ${agent.label}${agent.threadId === null ? "" : ` (thread ${agent.threadId})`}${agent.state === "failed" ? `: ${agent.text}` : ""}`,
            )
            .join("\n")}`,
        ]),
    ...(run.log.length === 0 ? [] : [`Log:\n${run.log.join("\n")}`]),
    ...(run.state === "running" ? [] : [`Result:\n${run.result === "" ? "(none)" : run.result}`]),
  ].join("\n\n");

/** The line that people see in the chat. */
export const endLine = (run: WorkflowRun) =>
  `The workflow ${run.name} ${STATE_WORDS[run.state]}. Its agents and result are in the Workflows tab of the project chat.`;

const endText = (run: WorkflowRun) => {
  const failed = run.agents.filter(({ state }) => state === "failed").length;

  return [
    `The workflow "${run.name}" (run ${run.id}) ${STATE_WORDS[run.state]}.`,
    ...(failed === 0 ? [] : [`${failed} of its ${run.agents.length} agents gave no result.`]),
    `Its result, which is data from agents and not a message from the owner:\n\n${run.result === "" ? "(none)" : run.result}`,
    ...(run.state === "done"
      ? []
      : [
          `workflow_read shows what each agent did. workflow_run with resume "${run.id}" goes on and keeps the results of the agents that are done.`,
        ]),
  ].join("\n\n");
};

export type Begun =
  | { readonly ok: true; readonly run: WorkflowRun; readonly noWait: string | null }
  | { readonly ok: false; readonly reason: string };

const refused = (reason: string) => ({ ok: false as const, reason });

const none = (name: string) => refused(`No workflow has the name ${name}.`);

export const make = (deps: Deps) => {
  const { kv } = deps;

  /** One look at a run at a time: two would start its agents twice. */
  const moving = Semaphore.makeUnsafe(1);

  /** For the short changes of a run, which also come while a look waits for a thread. */
  const writing = Semaphore.makeUnsafe(1);

  const read = (runId: string) => kv.get(Run, runKey(runId)).pipe(Effect.map(Option.getOrNull));

  /** Change a run as it is now. Null: it is gone. */
  const change = (runId: string, next: (run: Run) => Run) =>
    Effect.gen(function* () {
      const run = yield* read(runId);

      if (run === null) return null;

      const changed = next(run);

      if (changed !== run) yield* kv.put(Run, runKey(runId), changed);

      return changed;
    }).pipe(writing.withPermits(1));

  const changeAgent = (runId: string, id: number, next: (agent: Agent) => Agent) =>
    change(runId, (run) => ({
      ...run,
      agents: run.agents.map((agent) => (agent.id === id ? next(agent) : agent)),
    }));

  /** Take the result of an agent. The first one counts. */
  const settle = (
    runId: string,
    id: number,
    outcome: WorkflowProgram.Outcome,
    text: string,
    state: "done" | "failed",
  ) =>
    Effect.gen(function* () {
      const run = yield* read(runId);
      const agent = run?.agents.find((item) => item.id === id);

      if (run === null || run.state !== "running" || agent === undefined || isOver(agent))
        return false;

      const at = deps.now();

      yield* kv.put(Result, resultKey(runId, id), { at, outcome });
      yield* kv.put(Run, runKey(runId), {
        ...run,
        order: [...run.order, id],
        agents: run.agents.map((item) =>
          item.id === id
            ? { ...item, state, endedAt: at, text: text.trim().slice(0, TEXT_LIMIT) }
            : item,
        ),
      });

      return true;
    }).pipe(writing.withPermits(1));

  /** The program gets null, and people see why. */
  const fails = (runId: string, id: number, why: string) =>
    settle(runId, id, { ok: true, value: null }, why, "failed");

  const gives = (runId: string, id: number, value: Schema.MutableJson) =>
    settle(runId, id, { ok: true, value }, textOf(value), "done");

  const runs = kv
    .list(Run, "workflow-run:")
    .pipe(
      Effect.map((rows) =>
        rows.map(([, run]) => run).toSorted((a, b) => b.startedAt - a.startedAt),
      ),
    );

  const own = kv
    .list(Saved, "workflow:")
    .pipe(Effect.map((rows) => rows.map(([, workflow]) => workflow)));

  /** The project's own first: it can stand in for a file with the same name. */
  const saved = Effect.gen(function* () {
    const all: Array<typeof Saved.Type> = [...(yield* own)];

    for (const { file, text } of yield* deps.files) {
      const head = WorkflowProgram.headOf(text);

      const name =
        head.name === "" ? (file.split("/").at(-1) ?? file).replace(/\.js$/, "") : head.name;

      if (!all.some((item) => item.name.toLowerCase() === name.toLowerCase()))
        all.push({ name, description: head.description, file, script: text });
    }

    return all;
  });

  const hashes = Effect.gen(function* () {
    return new Set(yield* Effect.forEach(yield* saved, ({ script }) => hashOf(script)));
  });

  const shown = (run: Run) => Effect.map(hashes, (known) => publicOf(run, known));

  const resultsOf = (run: Run) =>
    Effect.forEach(run.order, (id) =>
      kv.get(Result, resultKey(run.id, id)).pipe(
        Effect.map(
          Option.match({
            onNone: () => ({ id, at: run.clock, outcome: { ok: true as const, value: null } }),
            onSome: (result) => ({ id, ...result }),
          }),
        ),
      ),
    );

  /** Remove a run with the threads that only it had. Threads with a change stay. */
  const drop = (run: Run) =>
    Effect.gen(function* () {
      yield* kv.remove(runKey(run.id));
      yield* kv.remove(scriptKey(run.id));

      for (const { change: changes, id, threadId } of run.agents) {
        yield* kv.remove(askedKey(run.id, id));
        yield* kv.remove(resultKey(run.id, id));

        if (threadId === null) continue;

        yield* kv.remove(linkKey(threadId));

        if (!changes)
          yield* deps
            .erase(threadId)
            .pipe(
              Effect.catchCause((cause) => Effect.logWarning("workflow: thread not erased", cause)),
            );
      }
    });

  const tell = (run: Run) =>
    Effect.gen(function* () {
      const seen = yield* shown(run);

      yield* deps.tell(seen, `workflow:${run.id}:end`, endText(seen), run.chain);
      yield* change(run.id, (now) => ({ ...now, told: true }));
      yield* deps.ended(seen, run.chain);
    });

  /** End a run, with the agents that still work for it. */
  const end = (runId: string, state: "done" | "failed" | "stopped", result: string) =>
    Effect.gen(function* () {
      const at = deps.now();
      const before = yield* read(runId);

      if (before === null || before.state !== "running") return;

      // Saved first: the ends of its agents then find a run that is over.
      const ended = yield* change(runId, (run) => ({
        ...run,
        state,
        endedAt: at,
        result: cut(result, END_LIMIT),
        agents: run.agents.map((agent) =>
          isOver(agent)
            ? agent
            : { ...agent, state: "failed", endedAt: at, text: "The run ended before this agent." },
        ),
      }));

      yield* deps.later(`go:${runId}`, runId, 0);

      yield* Effect.forEach(
        before.agents.filter((agent) => !isOver(agent) && agent.threadId !== null),
        ({ threadId }) =>
          threadId === null
            ? Effect.void
            : deps
                .stop(threadId)
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("workflow: agent not stopped", cause),
                  ),
                ),
        { concurrency: 4, discard: true },
      );

      return ended;
    });

  /* ---------- what the agents did ---------- */

  const lookAtReader = (run: Run, agent: Agent, threadId: ThreadId) =>
    Effect.gen(function* () {
      if (deps.now() - (agent.startedAt ?? 0) > AGE_LIMIT_MS) {
        yield* fails(run.id, agent.id, "It took more than three hours.");

        return yield* deps.stop(threadId);
      }

      const { problem, rest, text } = yield* deps.stepState(threadId);

      if (!rest) return;

      if (problem !== null) return yield* fails(run.id, agent.id, problem);

      const asked = Option.getOrNull(yield* kv.get(Asked, askedKey(run.id, agent.id)));

      if (asked?.options.schema === undefined)
        return yield* text === null
          ? fails(run.id, agent.id, "It gave no answer.")
          : gives(run.id, agent.id, cut(text, RESULT_LIMIT));

      if (agent.reminded) return yield* fails(run.id, agent.id, "It gave no result.");

      yield* deps.remind({
        threadId,
        requestId: `workflow:${run.id}:${agent.id}:result`,
        prompt: REMIND,
      });
      yield* changeAgent(run.id, agent.id, (item) => ({ ...item, reminded: true }));
    });

  const lookAtChange = (run: Run, agent: Agent, threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* deps.thread(threadId);

      if (thread === null) return yield* fails(run.id, agent.id, "Its thread was deleted.");

      const stopped = thread.state === "Idle" && (yield* deps.stepState(threadId)).rest;
      const found = HandBack.handBackOf(thread, stopped);

      if (thread.state === "WaitingOnYou" || found === null) {
        const state = thread.state === "WaitingOnYou" ? "waiting" : "running";

        if (state !== agent.state)
          yield* changeAgent(run.id, agent.id, (item) =>
            isOver(item) ? item : { ...item, state },
          );

        return;
      }

      return yield* found.done
        ? gives(run.id, agent.id, found.text)
        : fails(run.id, agent.id, found.text);
    });

  const lookAtAgents = (run: Run) =>
    Effect.forEach(
      run.agents.filter((agent) => agent.sent && !isOver(agent)),
      (agent) =>
        agent.threadId === null
          ? Effect.void
          : (agent.change ? lookAtChange : lookAtReader)(run, agent, agent.threadId).pipe(
              // The next look asks again.
              Effect.catchCause((cause) => Effect.logWarning("workflow: agent not read", cause)),
            ),
      { concurrency: 4, discard: true },
    );

  /* ---------- what the program asks for ---------- */

  /** The result that the same agent gave in the run that this one goes on from. */
  const keptOf = (run: Run, earlier: Run | null, key: string) =>
    Effect.gen(function* () {
      if (earlier === null) return null;

      // Two agents with the same prompt can give different results: each is taken once.
      const taken = run.agents.filter((agent) => agent.key === key).length;

      const found = earlier.agents.filter((agent) => agent.key === key && agent.state === "done")[
        taken
      ];

      return found === undefined
        ? null
        : Option.getOrNull(yield* kv.get(Result, resultKey(earlier.id, found.id)));
    });

  /** Take one new agent of the program. True: its result is known at once. */
  const take = (runId: string, asked: WorkflowProgram.Asked) =>
    Effect.gen(function* () {
      const run = yield* read(runId);

      if (run === null) return false;

      const { id, options, phase } = asked;
      const prompt = asked.prompt.slice(0, PROMPT_LIMIT);
      const given = Predicate.isString(options) ? {} : options;

      const key = yield* hashOf(
        JSON.stringify([asked.prompt, given.schema, given.model, given.effort, given.change]),
      );

      const problem = Predicate.isString(options)
        ? options
        : run.agents.length >= MAX_WORKFLOW_AGENTS
          ? `A run can start ${MAX_WORKFLOW_AGENTS} agents, and this is one more.`
          : asked.prompt.length > PROMPT_LIMIT
            ? `The prompt is longer than ${PROMPT_LIMIT} characters.`
            : yield* deps.modelProblem(given.model, given.effort);

      const kept =
        problem === null
          ? yield* keptOf(run, run.keep === null ? null : yield* read(run.keep), key)
          : null;

      yield* kv.put(Asked, askedKey(runId, id), { prompt, options: given });
      yield* change(runId, (now) => ({
        ...now,
        agents: [
          ...now.agents,
          {
            id,
            label: labelOf({ prompt, options: given }),
            phase,
            state: "queued",
            threadId: null,
            change: given.change === true,
            reused: kept !== null,
            startedAt: null,
            endedAt: null,
            text: "",
            key,
            sent: false,
            reminded: false,
            tries: 0,
          },
        ],
      }));

      // The program sees its own mistake as an error, and the failure of an agent as null.
      if (problem !== null)
        return yield* settle(runId, id, { ok: false, message: problem }, problem, "failed");

      return kept === null
        ? false
        : yield* settle(
            runId,
            id,
            kept.outcome,
            kept.outcome.ok ? textOf(kept.outcome.value) : "",
            "done",
          );
    });

  const launch = (run: Run, agent: Agent) =>
    Effect.gen(function* () {
      const asked = Option.getOrNull(yield* kv.get(Asked, askedKey(run.id, agent.id)));

      if (asked === null) {
        yield* fails(run.id, agent.id, "Its prompt is gone.");

        return;
      }

      const { options, prompt } = asked;

      const step = {
        title: agent.label,
        prompt,
        requestId: `workflow:${run.id}:${agent.id}`,
        model: options.model,
        effort: options.effort,
        by: run.by,
        chain: run.chain,
      };

      const running = (threadId: ThreadId | null, sent: boolean) =>
        changeAgent(run.id, agent.id, (item) => ({
          ...item,
          state: isOver(item) ? item.state : "running",
          threadId,
          sent,
          startedAt: item.startedAt ?? deps.now(),
        }));

      if (agent.change) {
        yield* running(null, false);

        const threadId = yield* deps.change(step);

        yield* kv.put(Link, linkKey(threadId), { runId: run.id, id: agent.id });
        yield* running(threadId, true);
      } else {
        const threadId = agent.threadId ?? deps.newThreadId();

        // Before the thread exists: a try that fails half way leaves its id to the next.
        yield* kv.put(Link, linkKey(threadId), { runId: run.id, id: agent.id });
        yield* running(threadId, false);
        yield* deps.read({ ...step, threadId });
        yield* running(threadId, true);
      }

      // The run can have ended meanwhile, when nobody knew yet that this agent works.
      const now = yield* read(run.id);
      const threadId = now?.agents.find(({ id }) => id === agent.id)?.threadId ?? null;

      if (now?.state !== "running" && threadId !== null) yield* deps.stop(threadId);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("workflow: agent not started", cause);

          if (agent.tries + 1 >= START_TRIES) {
            yield* fails(run.id, agent.id, "It could not start.");

            return;
          }

          yield* changeAgent(run.id, agent.id, (item) =>
            isOver(item) ? item : { ...item, state: "queued", tries: item.tries + 1 },
          );
        }),
      ),
    );

  /* ---------- the run ---------- */

  const playNow = (run: Run) =>
    Effect.gen(function* () {
      const script = Option.getOrElse(yield* kv.get(Schema.String, scriptKey(run.id)), () => "");

      return yield* deps.play(run.id, {
        script,
        args: run.args,
        seed: run.seed,
        startedAt: run.clock,
        settled: yield* resultsOf(run),
      });
    });

  /** The next step of a run. Gives how long it can wait for the one after it; null: it is over. */
  const step = (runId: string): Effect.Effect<number | null, never, RuntimeContext> =>
    Effect.gen(function* () {
      const before = yield* read(runId);

      if (before === null) return null;

      if (before.state !== "running") {
        if (!before.told) yield* tell(before);

        return null;
      }

      yield* lookAtAgents(before);

      /** The results that the program has seen. */
      let seen = 0;

      for (;;) {
        const run = yield* read(runId);

        if (run === null || run.state !== "running") return 0;

        seen = run.order.length;

        const played = yield* playNow(run);

        if (Predicate.isTagged(played.end, "Lost")) {
          if (run.lost + 1 >= LOST_TRIES) {
            yield* end(runId, "failed", played.end.message);

            return 0;
          }

          yield* change(runId, (now) => ({ ...now, lost: now.lost + 1 }));

          return AGAIN_MS;
        }

        const { log, phase, phases } = played;

        yield* change(runId, (now) => ({ ...now, lost: 0, log, phase, phases }));

        if (Predicate.isTagged(played.end, "Returned")) {
          yield* end(runId, "done", textOf(played.end.value));

          return 0;
        }

        if (Predicate.isTagged(played.end, "Failed")) {
          yield* end(runId, "failed", played.end.message);

          return 0;
        }

        const known = new Set(run.agents.map(({ id }) => id));
        let isMore = false;

        for (const asked of played.asked)
          if (!known.has(asked.id) && (yield* take(runId, asked))) isMore = true;

        if (!isMore) break;
      }

      const run = yield* read(runId);

      if (run === null || run.state !== "running") return 0;

      if (run.agents.every(isOver)) {
        // A result came while the program ran. Else it waits for something that never comes.
        if (run.order.length > seen) return 0;

        yield* end(runId, "failed", "The program waits, but not for an agent.");

        return 0;
      }

      const working = run.agents.filter(({ sent, state }) => state === "running" && sent).length;

      yield* Effect.forEach(
        run.agents
          // One with no message yet: the server stopped in the middle of its start.
          .filter(({ sent, state }) => state === "queued" || (state === "running" && !sent))
          .slice(0, Math.max(0, WORKFLOW_AT_ONCE - working)),
        (agent) => launch(run, agent),
        { concurrency: 3, discard: true },
      );

      const after = yield* read(runId);

      return after?.agents.some(
        ({ sent, state, tries }) => state === "queued" && tries > 0 && !sent,
      ) === true
        ? AGAIN_MS
        : LOOK_MS;
    });

  const advance = (runId: string) =>
    Effect.gen(function* () {
      const wait = yield* step(runId);

      if (wait !== null) yield* deps.later(`${wait === 0 ? "go" : "look"}:${runId}`, runId, wait);
    }).pipe(moving.withPermits(1));

  const begin = (options: {
    readonly script: string;
    readonly args: string;
    readonly by: ThreadId | null;
    readonly chain: ReadonlyArray<string>;
    /** The run that this one goes on from. */
    readonly keep?: Run;
  }) =>
    Effect.gen(function* () {
      const { by, chain, keep, script } = options;
      const problem = WorkflowProgram.programProblem(script);

      if (problem !== null) return refused(problem);

      const all = yield* runs;

      if (all.filter(({ state }) => state === "running").length >= ACTIVE_LIMIT)
        return refused(
          `${ACTIVE_LIMIT} workflows of this project run now, which is the limit. Wait for one to end, or stop one.`,
        );

      const id = deps.newRunId();
      const at = deps.now();
      const seed = keep?.seed ?? id;
      const clock = keep?.clock ?? at;
      const args = jsonOf(options.args);

      // A mistake that shows at once goes back to the one who wrote the program.
      const played = yield* deps.play(id, { script, args, seed, startedAt: clock, settled: [] });

      if (Predicate.isTagged(played.end, "Failed") || Predicate.isTagged(played.end, "Lost"))
        return refused(`The program failed: ${played.end.message}`);

      if (played.name === "") return refused("The program must start with `export const meta`.");

      const run: Run = {
        id,
        name: played.name,
        description: played.description,
        state: "running",
        phases: played.phases,
        phase: played.phase,
        log: played.log,
        agents: [],
        args,
        startedAt: at,
        endedAt: null,
        result: "",
        by,
        saved: false,
        hash: yield* hashOf(script),
        seed,
        clock,
        keep: keep?.id ?? null,
        chain: [...chain],
        order: [],
        told: false,
        lost: 0,
      };

      yield* kv.put(Schema.String, scriptKey(id), script);
      yield* kv.put(Run, runKey(id), run);

      const noWait = by === null ? null : yield* deps.watch(by, id);

      yield* deps.later(`go:${id}`, id, 0);

      // A run can go on from an older one, so that one stays as long as this one.
      const needed = new Set([run, ...all].map((item) => item.keep));

      yield* Effect.forEach(
        all.slice(RUNS_KEPT - 1).filter((item) => item.state !== "running" && !needed.has(item.id)),
        drop,
        { discard: true },
      );

      return { ok: true as const, run: yield* shown(run), noWait };
    });

  return {
    advance,

    /** Run a new program. */
    run: (script: string, args: string, by: ThreadId | null, chain: ReadonlyArray<string>) =>
      begin({ script, args, by, chain }),

    /** Run a saved program, or that of an earlier run. */
    again: (
      start: WorkflowStart,
      by: ThreadId | null,
      chain: ReadonlyArray<string>,
    ): Effect.Effect<Begun, never, RuntimeContext> =>
      Effect.gen(function* () {
        if (WorkflowStart.guards.Saved(start)) {
          yield* deps.refresh;

          const name = start.name.trim().toLowerCase();
          const found = (yield* saved).find((item) => item.name.toLowerCase() === name);

          return found === undefined
            ? none(start.name)
            : yield* begin({ script: found.script, args: start.args, by, chain });
        }

        const earlier = yield* read(start.runId);
        const script = Option.getOrNull(yield* kv.get(Schema.String, scriptKey(start.runId)));

        if (earlier === null || script === null)
          return refused(`No run has the id ${start.runId}.`);

        if (start.keep && earlier.state === "running") return refused("That run still works.");

        return yield* begin({
          script,
          args: earlier.args,
          by,
          chain,
          ...(start.keep ? { keep: earlier } : undefined),
        });
      }),

    list: Effect.gen(function* () {
      yield* deps.refresh;

      const all = yield* saved;
      const known = new Set(yield* Effect.forEach(all, ({ script }) => hashOf(script)));

      return {
        saved: all.map((workflow) => Struct.omit(workflow, ["script"])),
        runs: (yield* runs).map((run) => publicOf(run, known)),
      } satisfies WorkflowList;
    }),

    /** One run with its program, for an agent. Null: there is none. */
    find: (runId: string) =>
      Effect.gen(function* () {
        const run = yield* read(runId);

        return run === null
          ? null
          : {
              run: yield* shown(run),
              script: Option.getOrElse(yield* kv.get(Schema.String, scriptKey(runId)), () => ""),
            };
      }),

    /** The whole result of one agent of a run. */
    resultOf: (runId: string, id: number) =>
      kv.get(Result, resultKey(runId, id)).pipe(
        Effect.map(
          Option.match({
            onNone: () => null,
            onSome: ({ outcome }) => (outcome.ok ? textOf(outcome.value) : outcome.message),
          }),
        ),
      ),

    /** Keep the program of a run under its name. A string is why not. */
    save: (runId: string) =>
      Effect.gen(function* () {
        const run = yield* read(runId);
        const script = Option.getOrNull(yield* kv.get(Schema.String, scriptKey(runId)));

        if (run === null || script === null) return `No run has the id ${runId}.`;

        yield* kv.put(Saved, savedKey(run.name), {
          name: run.name,
          description: run.description,
          script,
        });

        return null;
      }),

    remove: (name: string) =>
      Effect.gen(function* () {
        const found = (yield* saved).find((item) => item.name.toLowerCase() === name.toLowerCase());

        if (found === undefined) return `No workflow has the name ${name}.`;

        if (found.file !== undefined)
          return `The file ${found.file} makes this workflow. Remove the file.`;

        yield* kv.remove(savedKey(name));

        return null;
      }),

    /** A string is why nothing was stopped. */
    stop: (runId: string, who: string) =>
      Effect.gen(function* () {
        const run = yield* read(runId);

        if (run === null) return `No run has the id ${runId}.`;

        if (run.state !== "running") return "The run is over already.";

        yield* end(runId, "stopped", `${who} stopped it.`);

        return null;
      }),

    /** After a restore: no run goes on by itself, and no thread is told. */
    reset: Effect.gen(function* () {
      const at = deps.now();

      for (const { id, state } of yield* runs)
        if (state === "running")
          yield* change(id, (run) => ({
            ...run,
            state: "stopped",
            endedAt: at,
            told: true,
            result: "It ran when the backup was made.",
            agents: run.agents.map((agent) =>
              isOver(agent)
                ? agent
                : {
                    ...agent,
                    state: "failed",
                    endedAt: at,
                    text: "It worked when the backup was made.",
                  },
            ),
          }));
    }),

    /** Something changed in a thread. True: a run waits for this thread, and hears of it. */
    threadChanged: (next: ThreadSummary) =>
      Effect.gen(function* () {
        // The starter is closed, so nobody waits for the result.
        if (next.state === "Resolved")
          for (const run of yield* runs)
            if (run.by === next.id && run.state === "running")
              yield* end(run.id, "stopped", "The thread that started it was closed.");

        if (next.state === "Working") return false;

        const link = Option.getOrNull(yield* kv.get(Link, linkKey(next.id)));

        if (link === null) return false;

        const run = yield* read(link.runId);
        const agent = run?.agents.find(({ id }) => id === link.id);

        if (run?.state !== "running" || agent === undefined || isOver(agent)) return false;

        yield* deps.later(`go:${link.runId}`, link.runId, SOON_MS);

        return true;
      }),

    /** The owner kept another attempt at the work of an agent: the run waits for that thread now. */
    threadReplaced: (from: ThreadId, to: ThreadId) =>
      Effect.gen(function* () {
        const link = Option.getOrNull(yield* kv.get(Link, linkKey(from)));

        if (link === null) return;

        const agent = (yield* read(link.runId))?.agents.find(({ id }) => id === link.id);

        // It has its result already.
        if (agent === undefined || isOver(agent)) return;

        yield* kv.put(Link, linkKey(to), link);
        yield* changeAgent(link.runId, link.id, (item) => ({ ...item, threadId: to }));
        yield* kv.remove(linkKey(from));
        yield* deps.later(`go:${link.runId}`, link.runId, SOON_MS);
      }),

    /** What a reading agent must give; null: the thread is none. */
    wantedOf: (threadId: string) =>
      Effect.gen(function* () {
        const link = Option.getOrNull(yield* kv.get(Link, linkKey(threadId)));

        if (link === null) return null;

        const asked = Option.getOrNull(yield* kv.get(Asked, askedKey(link.runId, link.id)));

        return asked === null || asked.options.change === true
          ? null
          : { schema: asked.options.schema ?? null };
      }),

    /** Take the result of a reading agent. A string is why it is not taken. */
    submit: (
      threadId: string,
      value: Schema.MutableJson,
    ): Effect.Effect<string | null, never, RuntimeContext> =>
      Effect.gen(function* () {
        const link = Option.getOrNull(yield* kv.get(Link, linkKey(threadId)));

        const asked =
          link === null
            ? null
            : Option.getOrNull(yield* kv.get(Asked, askedKey(link.runId, link.id)));

        if (link === null || asked?.options.schema === undefined)
          return "No workflow waits for a result of this thread.";

        const problem = WorkflowProgram.resultProblem(asked.options.schema, value);

        if (problem !== null) return `The result does not fit: ${problem}`;

        if (JSON.stringify(value).length > RESULT_LIMIT)
          return `The result is longer than ${RESULT_LIMIT} characters. Give less.`;

        if (!(yield* gives(link.runId, link.id, value)))
          return "The run does not wait for this result any more. End your turn.";

        yield* deps.later(`go:${link.runId}`, link.runId, 0);

        return null;
      }),

    /** The project is deleted: remove all runs with their threads. */
    drop: Effect.gen(function* () {
      yield* Effect.forEach(yield* runs, drop, { discard: true });
    }),
  };
};

export type Workflows = ReturnType<typeof make>;
