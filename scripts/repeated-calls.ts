/**
 * How often agents repeat the same reads, for each kind of thread and provider. It only reads the
 * run history of a deployment, and prints counts: no title, prompt or path.
 *
 *   FARSTEP_API=https://… FARSTEP_TOKEN=… bun scripts/repeated-calls.ts
 *
 * What the numbers mean and what they cannot show: docs/architecture.md, "Repeated calls".
 */
import { Api } from "@farstep/contract/Api";
import type { Credential } from "@farstep/contract/Credential";
import { type Run, RUNS_LIMIT } from "@farstep/contract/Run";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

type Measured = Pick<Run, "threadKind" | "credentialId" | "repeatedCalls">;

/** One line of the summary for each kind of thread and provider, in order of their names. */
export const summarize = (
  runs: ReadonlyArray<Measured>,
  credentials: ReadonlyArray<Pick<Credential, "id" | "provider">>,
) => {
  const providers = new Map<string, string>(credentials.map(({ id, provider }) => [id, provider]));

  const groups = Map.groupBy(
    runs,
    // The credential of an old run may be gone, and its provider with it.
    (run) => `${run.threadKind} ${providers.get(run.credentialId ?? "") ?? "unknown"}`,
  );

  return [...groups]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([group, all]) => {
      const [kind = "", provider = ""] = group.split(" ");
      const measured = all.flatMap((run) => run.repeatedCalls ?? []);

      const sum = (field: "eligible" | "episodes" | "ineligible" | "inconclusive") =>
        measured.reduce((total, counts) => total + counts[field], 0);

      return {
        kind,
        provider,
        runs: all.length,
        // The other runs are from before the measurement: they do not count as zero.
        measured: measured.length,
        incomplete: measured.filter((counts) => counts.incomplete).length,
        runsWithEpisode: measured.filter((counts) => counts.episodes > 0).length,
        episodes: sum("episodes"),
        maxDepth: measured.reduce((most, counts) => Math.max(most, counts.maxDepth), 0),
        eligible: sum("eligible"),
        ineligible: sum("ineligible"),
        inconclusive: sum("inconclusive"),
      };
    });
};

const env = (name: string) => process.env[name] ?? "";

const main = Effect.gen(function* () {
  const client = yield* RpcClient.make(Api);
  const runs = new Map<string, Run>();
  let before: number | undefined;

  while (true) {
    const page = yield* client.ListRuns({ limit: RUNS_LIMIT, ...(before && { before }) });
    const known = runs.size;

    for (const run of page) runs.set(run.id, run);

    const last = page.at(-1);

    if (last === undefined || page.length < RUNS_LIMIT || runs.size === known) break;

    // One more than its time: another run can have ended in the same millisecond.
    before = last.endedAt + 1;
  }

  console.table(summarize([...runs.values()], yield* client.ListCredentials()));
});

if (import.meta.main) {
  const accessId = env("FARSTEP_ACCESS_CLIENT_ID");

  const protocol = RpcClient.layerProtocolHttp({
    url: `${env("FARSTEP_API").replace(/\/$/, "")}/rpc`,
    transformClient: HttpClient.mapRequest((request) =>
      request.pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${env("FARSTEP_TOKEN")}`),
        (sent) =>
          accessId === ""
            ? sent
            : sent.pipe(
                HttpClientRequest.setHeader("cf-access-client-id", accessId),
                HttpClientRequest.setHeader(
                  "cf-access-client-secret",
                  env("FARSTEP_ACCESS_CLIENT_SECRET"),
                ),
              ),
      ),
    ),
  }).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer]));

  await Effect.runPromise(main.pipe(Effect.scoped, Effect.provide(protocol)));
}
