import {
  type Trial,
  type TrialMode,
  TrialPart,
  TrialRight,
  type TrialCase,
} from "@farstep/contract/SystemOne";
import * as Schema from "effect/Schema";
import type { Result, Route } from "./SystemOne.ts";

/**
 * The trial of System One on a person's real work: what is kept of each example, and the rule that
 * lets a small model decide. Pure: the Owner object keeps the records. See docs/system-one.md.
 *
 * Where both answers are the same, both are right or both are wrong, so that example cannot
 * change which of them is better. Only the others wait for the person.
 */

/** Real examples that a part needs before it can be on. The trial stops there. */
export const NEEDED = 200;

const TEXT_LIMIT = 4000;

export const Tried = Schema.Struct({
  part: TrialPart,
  at: Schema.Number,
  /** What both read. Empty when they agree: nobody has to look at it then. */
  text: Schema.String,
  now: Schema.String,
  /** Null: the small model was not sure, so the agent would have decided. */
  small: Schema.NullOr(Schema.String),
  smallMs: Schema.Number,
  /** Null when the agent's own decision has no time of its own. */
  nowMs: Schema.NullOr(Schema.Number),
  right: Schema.NullOr(TrialRight),
});

export type Tried = typeof Tried.Type;

const agrees = ({ now, small }: Pick<Tried, "now" | "small">) => small === null || small === now;

/** An example as it is kept. */
export const example = (tried: Omit<Tried, "right">): Tried => ({
  ...tried,
  text: agrees(tried) ? "" : tried.text.slice(0, TEXT_LIMIT),
  right: null,
});

const middle = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? null;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const NAMES: Record<TrialPart, string> = { routes: "messages", results: "results" };

const plural = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

/** The state of one part, with the cases that wait for the person. */
export const trialOf = (
  part: TrialPart,
  mode: TrialMode,
  records: ReadonlyArray<readonly [key: string, record: Tried]>,
): Trial => {
  const differ = records.filter(([, record]) => !agrees(record));

  const open = differ.flatMap(([key, { at, now, right, small, text }]): ReadonlyArray<TrialCase> =>
    right === null && small !== null ? [{ key, at, text, now, small }] : [],
  );

  const wins = (one: TrialRight) => differ.filter(([, { right }]) => right === one).length;
  const sure = records.filter(([, { small }]) => small !== null).length;
  const smallMs = middle(records.map(([, record]) => record.smallMs));

  const nowMs = middle(
    records.flatMap(([, record]) => (record.nowMs === null ? [] : [record.nowMs])),
  );

  const slower = smallMs !== null && nowMs !== null && smallMs >= nowMs;
  const enough = records.length >= NEEDED;
  const better = sure > 0 && wins("small") >= wins("now") && !slower;
  const passed = enough && open.length === 0 && better;

  const counted = `${Math.min(records.length, NEEDED)} of ${NEEDED} ${NAMES[part]} compared.`;

  const decided =
    records.length === 0
      ? ""
      : ` The small model was sure about ${sure}${smallMs === null ? "" : `, in ${seconds(smallMs)}`}${nowMs === null ? "" : ` in place of ${seconds(nowMs)}`}.`;

  const judged = wins("small") + wins("now") + wins("neither");

  const score =
    judged === 0
      ? ""
      : ` You judged ${plural(judged, "difference", "differences")}: it was right in ${wins("small")}, and the agent in ${wins("now")}.`;

  const end = passed
    ? " It passed, so you can turn it on."
    : enough && open.length === 0
      ? " It did not pass."
      : "";

  return {
    part,
    mode,
    passed,
    says: mode === "off" ? "" : `${counted}${decided}${score}${end}`,
    open,
  };
};

/* ---------- the two answers in words ---------- */

/** A route that the project chat took. */
export interface Taken {
  readonly threadId: string | null;
  readonly question: boolean;
}

/** `titles`: the threads there were before the message, by id. */
export const wordsOfRoute = (
  route: { readonly threadId: string | null; readonly question: boolean },
  titles: ReadonlyMap<string, string>,
) =>
  route.threadId === null
    ? "Start a new thread"
    : `${route.question ? "Ask" : "Send to"} “${titles.get(route.threadId) ?? "a thread that is gone"}”`;

export const wordsOfSmall = (route: Route, titles: ReadonlyMap<string, string>) =>
  wordsOfRoute({ threadId: route.threadId, question: route.action === "ask" }, titles);

export const wordsOfTaken = (taken: ReadonlyArray<Taken>, titles: ReadonlyMap<string, string>) =>
  taken.length === 0
    ? "Answer in the project chat"
    : taken.map((route) => wordsOfRoute(route, titles)).join(", and ");

const OUTCOMES: Record<Result["outcome"], string> = {
  done: "Done",
  blocked: "Waits for you",
  failed: "Failed",
};

/**
 * The two results in words. A test count that only one of them gives is no difference: an agent
 * reports a count that its last message does not name.
 */
export const wordsOfResults = (now: Result, small: Result) => {
  const both = (field: "testsPassed" | "testsFailed") =>
    now[field] !== null && small[field] !== null;

  const words = (result: Result) =>
    [
      OUTCOMES[result.outcome],
      ...(both("testsPassed") ? [`${result.testsPassed} tests passed`] : []),
      ...(both("testsFailed") ? [`${result.testsFailed} failed`] : []),
    ].join(", ");

  return { now: words(now), small: words(small) };
};
