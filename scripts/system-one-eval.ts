#!/usr/bin/env bun
/**
 * Measures System One on written cases (scripts/system-one-eval/cases.ts): how often it decides by
 * itself, and how often that is wrong.
 *
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/system-one-eval.ts
 *   bun scripts/system-one-eval.ts --set held --all     # shows each case
 *
 * Runs on demand only: never in CI.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RunModel } from "../packages/server/src/lib/AutoMode.ts";
import * as SystemOne from "../packages/server/src/lib/SystemOne.ts";
import { CASES, THREADS } from "./route-eval/cases.ts";
import { ENDS, ROUTES, type RouteCase } from "./system-one-eval/cases.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--set");
const set = at === -1 ? "all" : (args[at + 1] ?? "all");
const all = args.includes("--all");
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

/** The cases of the routing eval, where a question to one thread says so. */
const fromRouteEval: ReadonlyArray<RouteCase> = CASES.flatMap((item) =>
  item.kind !== "orchestrator" || item.from !== undefined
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
const each = <A>(items: ReadonlyArray<A>, look: (item: A) => Promise<Tried>) =>
  Effect.runPromise(
    Effect.forEach(items, (item) => Effect.promise(() => look(item)), { concurrency: 6 }),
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

for (const name of set === "all" ? ["tune", "held"] : [set]) {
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
