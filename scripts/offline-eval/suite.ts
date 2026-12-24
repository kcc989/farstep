/** Plays all cases against one tree and gives the report. */
import { load, type Server } from "./server.ts";
import type { Cache, Provider } from "./play.ts";
import { type Attempt, type Control, FORMAT, NOT_MEASURED, type Report } from "./report.ts";
import { revisionOf, suiteOf } from "./revision.ts";
import { SCENARIOS, SKIPPED } from "./scenarios.ts";

const CACHES: ReadonlyArray<Cache> = ["cold", "warm"];

/** No model writes the answers. */
const MODEL = "scripted";

/** The attempts of a case that a tree or this suite cannot play. */
const skipped = (
  about: Pick<Attempt, "case" | "provider" | "revision" | "suite" | "reason">,
  repeat: number,
) =>
  CACHES.flatMap((cache) =>
    Array.from({ length: repeat }, (_, index): Attempt => ({
      ...about,
      model: MODEL,
      cache,
      repeat: index + 1,
      status: "skipped",
      known: false,
      checks: [],
      metrics: NOT_MEASURED,
      costKind: null,
    })),
  );

const COST_KIND = {
  "claude-subscription": "subscription-estimate",
  "antigravity-subscription": null,
} satisfies Record<Provider, Attempt["costKind"]>;

export interface Options {
  readonly tree: string;
  readonly repeat: number;
  /** The server's code when it is loaded already, such as with a fault for a test. */
  readonly server?: Server;
}

export const evaluate = async ({ tree, repeat, server }: Options): Promise<Report> => {
  const code = server ?? (await load(tree));
  const revision = revisionOf(tree);
  const suite = suiteOf("offline");
  const attempts: Array<Attempt> = [];
  const controls: Array<Control> = [];

  for (const { id, bad, good, known, missing, providers } of SCENARIOS) {
    const reason = missing(code);

    if (reason !== null) {
      for (const provider of providers)
        attempts.push(...skipped({ case: id, provider, revision, suite, reason }, repeat));

      continue;
    }

    for (const provider of providers)
      for (const cache of CACHES)
        for (let number = 1; number <= repeat; number += 1) {
          const { checks, metrics } = await good({ server: code, provider, cache });
          const failed = checks.filter((check) => !check.ok);

          const reasons = failed.flatMap(({ name }) => known[name] ?? []);

          attempts.push({
            case: id,
            provider,
            model: MODEL,
            cache,
            repeat: number,
            revision,
            suite,
            status: failed.length === 0 ? "passed" : "failed",
            reason: reasons.length === 0 ? null : [...new Set(reasons)].join(" "),
            known: failed.length > 0 && failed.every(({ name }) => known[name] !== undefined),
            checks: checks.map(({ name, ok }) => ({ name, ok })),
            metrics,
            costKind: metrics.costUsd === null ? null : COST_KIND[provider],
          });
        }

    for (const { catches, name, score } of bad) {
      const [provider] = providers;

      if (provider === undefined) continue;

      const { checks } = await score({ server: code, provider, cache: "cold" });

      controls.push({
        case: id,
        trace: name,
        catches,
        caught: checks.some((check) => check.name === catches && !check.ok),
      });
    }
  }

  for (const { id, provider, reason } of SKIPPED)
    attempts.push(...skipped({ case: id, provider, revision, suite, reason }, repeat));

  return {
    format: FORMAT,
    kind: "simulated",
    harness: "offline",
    revision,
    suite,
    createdAt: new Date().toISOString(),
    attempts,
    controls,
  };
};

/** Whether a run has a fault that nobody wrote down, or a scorer that misses a bad trace. */
export const hasNewFault = ({ attempts, controls }: Report) =>
  attempts.some((one) => one.status === "failed" && !one.known) ||
  controls.some((one) => !one.caught);
