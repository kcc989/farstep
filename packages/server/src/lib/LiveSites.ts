import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";

/**
 * Where the Workers of a project answer, as Cloudflare says it. Agents may open these addresses, so
 * they never come from what a deploy printed: a script can print the address of anybody.
 */

export const LiveQuery = Schema.Struct({ workers: Schema.Array(Schema.String) });

export type LiveQuery = typeof LiveQuery.Type;

/** Each of them costs a request. */
const WORKERS = 20;

const answer = <S extends Schema.Constraint>(result: S) =>
  Schema.fromJsonString(Schema.Struct({ result }));

const Domains = answer(
  Schema.Array(
    Schema.Struct({
      hostname: Schema.String,
      service: Schema.String,
      enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
    }),
  ),
);

const Subdomain = answer(Schema.Struct({ subdomain: Schema.String }));

const OnWorkersDev = answer(Schema.Struct({ enabled: Schema.Boolean }));

type Send = (url: string, init: RequestInit) => Promise<Response>;

/** Reads of one account's Workers. Null: Cloudflare has no such thing, or the token may not see it. */
const reader =
  (token: string, accountId: string, send: Send) =>
  <S extends Schema.Codec<unknown, string>>(path: string, schema: S) =>
    Effect.tryPromise({
      try: async () => {
        const response = await send(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers${path}`,
          { headers: { authorization: `Bearer ${token}` } },
        );

        return { status: response.status, text: await response.text() };
      },
      catch: () => new CloudflareError({ message: "Cloudflare did not answer. Try again." }),
    }).pipe(
      Effect.flatMap(({ status, text }) =>
        status === 429 || status >= 500
          ? Effect.fail(new CloudflareError({ message: `Cloudflare answered ${status}.` }))
          : Effect.succeed(Option.getOrNull(Schema.decodeUnknownOption(schema)(text))),
      ),
    );

/** The https addresses of these Workers: their own domains first, then workers.dev. */
export const read = (
  token: string,
  accountId: string,
  { workers }: LiveQuery,
  send: Send = (url, init) => fetch(url, init),
) =>
  Effect.gen(function* () {
    const get = reader(token, accountId, send);
    const asked = workers.slice(-WORKERS);

    if (asked.length === 0) return [];

    const [domains, account, open] = yield* Effect.all(
      [
        get("/domains", Domains),
        get("/subdomain", Subdomain),
        Effect.forEach(
          asked,
          (worker) =>
            get(`/scripts/${encodeURIComponent(worker)}/subdomain`, OnWorkersDev).pipe(
              Effect.map((found) => (found?.result.enabled === true ? [worker] : [])),
            ),
          { concurrency: 4 },
        ),
      ],
      { concurrency: 3 },
    );

    const own = (domains?.result ?? [])
      .filter((item) => item.enabled !== false && asked.includes(item.service))
      .map((item) => item.hostname);

    const shared =
      account === null
        ? []
        : open.flat().map((worker) => `${worker}.${account.result.subdomain}.workers.dev`);

    return [...new Set([...own, ...shared])].map((host) => `https://${host}`);
  });
