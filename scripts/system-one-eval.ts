#!/usr/bin/env bun
/**
 * Measures System One on written cases (scripts/system-one-eval/cases.ts), or on real sessions
 * (scripts/system-one-eval/sessions.py): how often it decides by itself, and how often that is wrong.
 *
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/system-one-eval.ts
 *   bun scripts/system-one-eval.ts --set held --all     # shows each case
 *   bun scripts/system-one-eval.ts --sessions cases.json  # real sessions
 *
 * Runs on demand only: never in CI.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readFileSync } from "node:fs";
import type { RunModel } from "../packages/server/src/lib/AutoMode.ts";
import { TITLE_SYSTEM } from "../packages/server/src/lib/ChatTitle.ts";
import * as SystemOne from "../packages/server/src/lib/SystemOne.ts";
import { CASES, THREADS } from "./route-eval/cases.ts";
import { ENDS, ROUTES, type RouteCase } from "./system-one-eval/cases.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--set");
const set = at === -1 ? "all" : (args[at + 1] ?? "all");
const all = args.includes("--all");
const sessionsAt = args.indexOf("--sessions");
const sessions = sessionsAt === -1 ? undefined : args[sessionsAt + 1];
const account = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
const token = process.env["CLOUDFLARE_API_TOKEN"] ?? "";

const Reply = Schema.Struct({ result: Schema.JsonObject });

const run: RunModel<never> = (model, input) =>
  Effect.tryPromise(async () => {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    );

    return Schema.decodeUnknownSync(Reply)(await response.json()).result;
  });

/**
 * The cases of the routing eval, where a question to one thread says so. Not the habits: they are
 * about what the agent says, and most need the chat before the message.
 */
const fromRouteEval: ReadonlyArray<RouteCase> = CASES.flatMap((item) =>
  item.kind !== "orchestrator" || item.from !== undefined || item.category === "habit"
    ? []
    : [
        {
          set: "tune" as const,
          message: item.message,
          may: item.expect.flatMap(([first, ...more]) =>
            first === undefined || more.length > 0
              ? []
              : [item.category === "ask" ? (`ask:${first}` as const) : first],
          ),
          threads: THREADS.map(({ id, title, state, report }) => ({
            id,
            title,
            state,
            summary: report ?? "",
          })),
          before: (item.history ?? []).map(({ role, text }) => ({
            from: role === "user" ? ("person" as const) : ("project chat" as const),
            text,
          })),
        },
      ],
);

interface Tried {
  readonly name: string;
  readonly got: string | null;
  readonly right: boolean;
  /** Whether a small model could have decided it. */
  readonly could: boolean;
  readonly ms: number;
}

/** Six at a time: more would make each answer slower than it is for one person. */
const each = <A, B>(items: ReadonlyArray<A>, look: (item: A) => Promise<B>, width = 6) =>
  Effect.runPromise(
    Effect.forEach(items, (item) => Effect.promise(() => look(item)), { concurrency: width }),
  );

const timed = async <A>(effect: Effect.Effect<A>) => {
  const start = Date.now();
  const value = await Effect.runPromise(effect);

  return { value, ms: Date.now() - start };
};

const show = (title: string, tried: ReadonlyArray<Tried>) => {
  const decided = tried.filter(({ got }) => got !== null);
  const wrong = decided.filter(({ right }) => !right);
  const times = tried.map(({ ms }) => ms).toSorted((a, b) => a - b);

  console.log(
    `${title}: ${tried.length} cases, ${tried.filter(({ could }) => could).length} it could decide, ${decided.length} decided, ${wrong.length} wrong, median ${times[Math.floor(times.length / 2)] ?? 0} ms`,
  );

  for (const { name, got, right } of all ? tried : wrong)
    console.log(`  ${right ? " " : "x"} ${got ?? "-"}  ${name}`);
};

const Sessions = Schema.fromJsonString(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        message: Schema.String,
        /** The session where the person wrote it, or "new". */
        truth: Schema.String,
        threads: Schema.Array(
          Schema.Struct({ id: Schema.String, first: Schema.String, last: Schema.String }),
        ),
        before: Schema.Array(Schema.String),
      }),
    ),
    ends: Schema.Array(
      Schema.Struct({
        asked: Schema.String,
        last: Schema.String,
        /** Whether all the work was done. */
        finished: Schema.Boolean,
        /** The outcomes that are right. */
        may: Schema.Array(Schema.String),
      }),
    ),
  }),
);

const TITLE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

const Title = Schema.Struct({ response: Schema.String });

/** A title as Farstep gives one, from the first message of a session. */
const titled = (first: string) =>
  Effect.runPromise(
    run(TITLE_MODEL, {
      messages: [
        { role: "system", content: TITLE_SYSTEM },
        { role: "user", content: `First message:\n\n${first}` },
      ],
      max_tokens: 64,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Title)),
      Effect.map(({ response }) => response.trim().split("\n")[0]?.slice(0, 60) ?? ""),
      Effect.retry({ times: 4 }),
      Effect.orElseSucceed(() => first.slice(0, 60)),
    ),
  );

const onSessions = async (path: string) => {
  const { messages, ends } = Schema.decodeUnknownSync(Sessions)(readFileSync(path, "utf8"));

  const firsts = new Map(
    messages.flatMap(({ threads }) => threads.map((one) => [one.id, one.first])),
  );

  const titles = new Map(
    await each([...firsts], async ([id, first]) => [id, await titled(first)] as const, 24),
  );

  const named = (id: string) => titles.get(id) ?? id;

  const routes = await each(
    messages,
    async ({ message, truth, threads, before }) => {
      const { value, ms } = await timed(
        SystemOne.route(
          run,
          message,
          threads.map(({ id, last }) => ({
            id,
            title: titles.get(id) ?? "",
            state: "ReadyForReview",
            summary: last.replaceAll(/\s+/g, " ").slice(0, 300),
          })),
          before.map((text) => ({ from: "person", text })),
        ),
      );

      const got = value === null ? null : (value.threadId ?? "new");

      return {
        name: `[was: ${named(truth)}] ${message.slice(0, 160).replaceAll("\n", " ")}`,
        got: got === null ? null : named(got),
        right: got === null || got === truth,
        could: true,
        ms,
      };
    },
    16,
  );

  show("sessions, messages", routes);

  const read = await each(ends, async ({ asked, last, finished, may }) => {
    const { value, ms } = await timed(SystemOne.result(run, asked, last));
    const outcome = value?.outcome ?? null;

    return {
      name: `${finished ? "finished" : "not finished"}: ${last.slice(-160).replaceAll("\n", " ")}`,
      got: outcome,
      right: outcome === null || may.includes(outcome),
      could: may.length > 0,
      ms,
    };
  });

  show("sessions, ends of turns", read);
};

if (sessions !== undefined) await onSessions(sessions);

for (const name of sessions !== undefined ? [] : set === "all" ? ["tune", "held"] : [set]) {
  const messages = [...fromRouteEval, ...ROUTES].filter((one) => one.set === name);

  const routes = await each(messages, async (item) => {
    const { value, ms } = await timed(
      SystemOne.route(run, item.message, item.threads, item.before),
    );

    const got =
      value === null
        ? null
        : value.action === "new"
          ? "new"
          : `${value.action === "ask" ? "ask:" : ""}${value.threadId}`;

    return {
      name: item.message,
      got,
      right: got === null || item.may.some((one) => one === got),
      could: item.may.length > 0,
      ms,
    };
  });

  show(`${name}, messages`, routes);

  const turns = ENDS.filter((one) => one.set === name);

  const ends = await each(turns, async (item) => {
    const { value, ms } = await timed(SystemOne.result(run, item.asked, item.last));

    const counts =
      value === null ||
      ((value.testsPassed === null || value.testsPassed === item.passed) &&
        (value.testsFailed === null || value.testsFailed === item.failed));

    return {
      name: `${item.is}: ${item.last.slice(0, 90).replaceAll("\n", " ")}`,
      got:
        value === null
          ? null
          : `${value.outcome} ${value.testsPassed ?? "?"}/${value.testsFailed ?? "?"}`,
      right: value === null || (value.outcome === item.is && counts),
      could: item.is !== "open",
      ms,
    };
  });

  show(`${name}, ends of turns`, ends);
}
