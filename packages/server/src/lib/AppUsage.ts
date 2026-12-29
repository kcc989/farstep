import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AppErrors from "./AppErrors.ts";
import { CloudflareError } from "./CloudflareAccount.ts";

/**
 * How much CPU time the Workers of a project take, from the same logs as their errors. So it needs
 * no other permission, and only a Worker with `observability` has numbers.
 */

export const AppUsage = Schema.Struct({
  worker: Schema.String,
  /** Runs of the Worker: requests, schedules, queue messages and calls of its objects. */
  runs: Schema.Number,
  /** Milliseconds. Null: Cloudflare gave none. */
  cpuMedian: Schema.NullOr(Schema.Number),
  cpuP99: Schema.NullOr(Schema.Number),
  cpuMax: Schema.NullOr(Schema.Number),
  wallMedian: Schema.NullOr(Schema.Number),
  wallP99: Schema.NullOr(Schema.Number),
});

export type AppUsage = typeof AppUsage.Type;

const CPU = "$workers.cpuTimeMs";
const WALL = "$workers.wallTimeMs";

const timed = (alias: string, operator: string, key: string) => ({
  alias,
  operator,
  key,
  keyType: "number",
});

const CALCULATIONS = [
  { alias: "runs", operator: "count" },
  timed("cpuMedian", "median", CPU),
  timed("cpuP99", "p99", CPU),
  timed("cpuMax", "max", CPU),
  timed("wallMedian", "median", WALL),
  timed("wallP99", "p99", WALL),
];

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      calculations: Schema.Array(
        Schema.Struct({
          alias: Schema.optional(Schema.NullOr(Schema.String)),
          aggregates: Schema.Array(
            Schema.Struct({
              value: Schema.NullOr(Schema.Number),
              groups: Schema.optional(
                Schema.NullOr(Schema.Array(Schema.Struct({ value: Schema.Unknown }))),
              ),
            }),
          ),
        }),
      ),
    }),
  }),
);

/** The numbers in an answer of the logs, for each Worker; null when it is not one. */
export const usageIn = (
  text: string,
  workers: ReadonlyArray<string>,
): ReadonlyArray<AppUsage> | null => {
  const found = Option.getOrNull(Schema.decodeUnknownOption(Answer)(text));

  if (found === null) return null;

  return workers.flatMap((worker) => {
    const valueOf = (alias: string) =>
      found.result.calculations
        .find((item) => item.alias === alias)
        ?.aggregates.find((row) => row.groups?.some((group) => group.value === worker))?.value ??
      null;

    const runs = valueOf("runs");

    return runs === null || runs === 0
      ? []
      : [
          {
            worker,
            runs,
            cpuMedian: valueOf("cpuMedian"),
            cpuP99: valueOf("cpuP99"),
            cpuMax: valueOf("cpuMax"),
            wallMedian: valueOf("wallMedian"),
            wallP99: valueOf("wallP99"),
          },
        ];
  });
};

export const read = (token: string, accountId: string, query: AppErrors.ErrorQuery, now: number) =>
  AppErrors.ask(token, accountId, {
    queryId: "farstep-usage",
    // Not kept in the account's list of queries.
    dry: true,
    view: "calculations",
    ignoreSeries: true,
    limit: query.workers.length,
    timeframe: { from: query.since, to: now },
    parameters: {
      datasets: ["cloudflare-workers"],
      filterCombination: "and",
      filters: [
        AppErrors.ofWorkers(query.workers),
        // A line that the code logged has no time of its own, and is no run.
        { key: CPU, operation: "exists", type: "number" },
      ],
      calculations: CALCULATIONS,
      groupBys: [{ type: "string", value: AppErrors.SERVICE }],
    },
  }).pipe(
    Effect.flatMap(({ status, text }) => {
      const usage = status === 200 ? usageIn(text, query.workers) : null;

      return usage === null
        ? Effect.fail(new CloudflareError({ message: `Cloudflare's logs answered ${status}.` }))
        : Effect.succeed(usage);
    }),
  );
