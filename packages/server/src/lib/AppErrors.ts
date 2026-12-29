import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";

/**
 * The errors of Workers that a project deployed, from Cloudflare's Workers Logs. An agent reads
 * them, so only what helps to find a fault leaves here: no header, no address of a visitor, no
 * query string, and nothing a log line had besides its message.
 */

export const AppError = Schema.Struct({
  at: Schema.Number,
  worker: Schema.String,
  message: Schema.String,
  stack: Schema.String,
  /** What was asked, such as "GET /cart"; empty when it was no request. */
  request: Schema.String,
});

export type AppError = typeof AppError.Type;

export const ErrorQuery = Schema.Struct({
  workers: Schema.Array(Schema.String),
  /** Epoch milliseconds. */
  since: Schema.Number,
});

export type ErrorQuery = typeof ErrorQuery.Type;

/** Lines that one read gives, the newest first. */
const LINES = 200;

const MESSAGE = 2000;

const optional = Schema.optionalKey;

const Exception = Schema.Struct({ name: optional(Schema.String), stack: optional(Schema.String) });

const Line = Schema.Struct({
  timestamp: Schema.Number,
  source: optional(Schema.Unknown),
  $workers: optional(
    Schema.Struct({
      scriptName: optional(Schema.String),
      event: optional(Schema.Unknown),
    }),
  ),
  $metadata: Schema.Struct({
    service: optional(Schema.String),
    message: optional(Schema.String),
    error: optional(Schema.String),
    type: optional(Schema.String),
  }),
});

const Source = Schema.Struct({ exception: Exception });

const Asked = Schema.Struct({
  request: Schema.Struct({ method: Schema.String, path: Schema.String }),
});

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({ events: Schema.Struct({ events: Schema.Array(Schema.Unknown) }) }),
  }),
);

const decodeLine = Schema.decodeUnknownOption(Line);

/** An address in a message can carry a token or a person's data after its "?". */
const withoutQueries = (text: string) => text.replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/g, "$1");

/** The errors in an answer of the logs, or null when it is not one. */
export const errorsIn = (
  text: string,
  workers: ReadonlyArray<string>,
): ReadonlyArray<AppError> | null =>
  Schema.decodeUnknownOption(Answer)(text).pipe(
    Option.map(({ result }) =>
      result.events.events.flatMap((raw) => {
        const found = decodeLine(raw);

        if (Option.isNone(found)) return [];

        const { $metadata: meta, $workers: about, source, timestamp } = found.value;
        const worker = meta.service ?? about?.scriptName ?? "";

        // The line of the request itself says no more than the error does.
        if (!workers.includes(worker) || meta.type === "cf-worker-event") return [];

        const exception = Schema.decodeUnknownOption(Source)(source).pipe(
          Option.map((value) => value.exception),
          Option.getOrUndefined,
        );

        const asked = Option.getOrNull(Schema.decodeUnknownOption(Asked)(about?.event));
        const message = meta.error ?? meta.message ?? "";
        const name = exception?.name ?? "";

        return [
          {
            at: timestamp,
            worker,
            message: withoutQueries(name === "" ? message : `${name}: ${message}`).slice(
              0,
              MESSAGE,
            ),
            stack: withoutQueries(exception?.stack ?? "").slice(0, MESSAGE),
            request:
              asked === null
                ? ""
                : `${asked.request.method} ${asked.request.path.replace(/\?.*$/, "")}`,
          },
        ];
      }),
    ),
    Option.getOrNull,
  );

const NOT_ALLOWED =
  "The connected Cloudflare token cannot read logs. An admin makes a new token in Settings > Tools > Cloudflare, with the permission Workers Observability: Edit.";

/** The field of a log line that names its Worker. */
export const SERVICE = "$metadata.service";

/** Only the lines of these Workers. */
export const ofWorkers = (workers: ReadonlyArray<string>) => ({
  key: SERVICE,
  operation: "in",
  type: "string",
  value: workers.join(","),
});

/** Ask Workers Logs one question. */
export const ask = (token: string, accountId: string, question: Schema.Json) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/observability/telemetry/query`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(question),
        },
      );

      return { status: response.status, text: await response.text() };
    },
    catch: () => new CloudflareError({ message: "Cloudflare did not answer. Try again." }),
  }).pipe(
    Effect.flatMap((answer) =>
      answer.status === 401 || answer.status === 403
        ? Effect.fail(new CloudflareError({ message: NOT_ALLOWED }))
        : Effect.succeed(answer),
    ),
  );

/** The newest errors of these Workers. */
export const read = (token: string, accountId: string, query: ErrorQuery, now: number) =>
  ask(token, accountId, {
    queryId: "farstep-errors",
    // Not kept in the account's list of queries.
    dry: true,
    view: "events",
    limit: LINES,
    timeframe: { from: query.since, to: now },
    parameters: {
      datasets: ["cloudflare-workers"],
      filterCombination: "and",
      filters: [
        ofWorkers(query.workers),
        { key: "$metadata.level", operation: "eq", type: "string", value: "error" },
      ],
    },
  }).pipe(
    Effect.flatMap(({ status, text }) => {
      const errors = status === 200 ? errorsIn(text, query.workers) : null;

      return errors === null
        ? Effect.fail(new CloudflareError({ message: `Cloudflare's logs answered ${status}.` }))
        : Effect.succeed(errors);
    }),
  );
