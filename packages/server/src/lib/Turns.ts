import { Entry } from "@farstep/contract/Thread";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Prompt from "./Prompt.ts";
import { recentOf, recentParts } from "./Recent.ts";

/** Which turns of the project chat go into its next model session (docs/architecture.md, "Context"). */

export interface Limits {
  /** Above this many tokens, the oldest turns are cut. */
  readonly over: number;
  /** What stays then, at most. */
  readonly keep: number;
}

export const DEFAULT: Limits = { over: 60_000, keep: 25_000 };

const numberOr = (value: string, or: number) => {
  const number = Number(value);

  return Number.isInteger(number) && number > 0 ? number : or;
};

export const limitsOf = (over: string, keep: string): Limits => {
  const limits = { over: numberOr(over, DEFAULT.over), keep: numberOr(keep, DEFAULT.keep) };

  return limits.keep < limits.over ? limits : DEFAULT;
};

const text = Schema.decodeUnknownOption(Schema.String);

export const limits = Effect.map(
  WorkerEnvironment,
  (env) => () =>
    limitsOf(
      Option.getOrElse(text(env["FARSTEP_RECENT_OVER"]), () => ""),
      Option.getOrElse(text(env["FARSTEP_RECENT_KEEP"]), () => ""),
    ),
);

/** What a chat remembers of its cuts. Both are ids of entries. */
export const Cut = Schema.Struct({
  /** The next session starts after this entry. */
  after: Schema.Number,
  /** Memory has the decisions up to this entry. */
  saved: Schema.Number,
});

export type Cut = typeof Cut.Type;

/** `agy` takes the whole prompt as one argument, which Linux limits to 128 KiB. */
export const FOR_ONE_ARGUMENT: Limits = { over: 20_000, keep: 10_000 };

const PIECES = /(\p{Script=Latin}+)|(\p{N}+)|(\p{L}+)|[^\s\p{L}\p{N}]|\n+/gu;

/**
 * An estimate. Against Claude's own count for code, logs, JSON and English text it is at most a
 * tenth off; four characters a token is half of the real number for a log.
 */
export const tokensOf = (value: string) => {
  let count = 0;

  for (const [, latin = "", digits = "", other = ""] of value.matchAll(PIECES))
    count +=
      latin + digits + other === ""
        ? 1
        : Math.ceil(latin.length / 4 + digits.length / 1.5 + other.length / 2);

  return count;
};

export interface Turn {
  readonly entries: ReadonlyArray<Entry>;
  readonly last: number;
  readonly tokens: number;
}

const opens = (entry: Entry) =>
  Entry.guards.User(entry) ||
  Entry.guards.Report(entry) ||
  (Entry.guards.Message(entry) && entry.direction === "in");

/** Whole turns: each starts with what came in, and never between a tool call and its result. */
export const turnsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Turn> => {
  const groups: Array<Array<Entry>> = [];
  const open = new Set<string>();
  let answered = true;

  for (const entry of entries) {
    const starts = opens(entry);

    if (groups.length === 0 || (starts && answered && open.size === 0)) groups.push([]);

    groups.at(-1)?.push(entry);

    if (Entry.guards.ToolCall(entry)) open.add(entry.callId);

    if (Entry.guards.ToolResult(entry)) open.delete(entry.callId);

    // A stopped turn leaves calls with no result.
    if (Entry.guards.StateChanged(entry) && entry.state !== "Working") open.clear();

    if (starts) answered = false;
    else if (Entry.guards.Assistant(entry) || Entry.guards.ToolCall(entry)) answered = true;
  }

  return groups.map((group) => ({
    entries: group,
    last: Number(group.at(-1)?.id ?? 0),
    tokens: tokensOf(recentOf(group)),
  }));
};

const sum = (turns: ReadonlyArray<Turn>) => turns.reduce((all, { tokens }) => all + tokens, 0);

/** The oldest turns to cut, or none. The newest turn always stays. */
export const toCut = (turns: ReadonlyArray<Turn>, { keep, over }: Limits): ReadonlyArray<Turn> => {
  if (sum(turns) <= over) return [];

  let room = keep;

  const kept = turns.toReversed().findIndex(({ tokens }, index) => {
    room -= tokens;

    return room < 0 && index > 0;
  });

  return kept < 0 ? [] : turns.slice(0, turns.length - kept);
};

/** What one pass of the small model reads. */
const PASS = 20_000;

/** The turns in parts that a small model can read. */
export const partsOf = (turns: ReadonlyArray<Turn>): ReadonlyArray<ReadonlyArray<Turn>> => {
  const parts: Array<Array<Turn>> = [];

  for (const turn of turns) {
    const part = parts.at(-1);

    if (part === undefined || sum(part) + turn.tokens > PASS) parts.push([turn]);
    else part.push(turn);
  }

  return parts;
};

/**
 * The cut of a chat from before this rule: its session held at most this much, so what is older
 * was out of the model's sight already. Search still finds it.
 */
const HELD_BEFORE = 150_000;

export const firstCut = (turns: ReadonlyArray<Turn>): Cut => {
  const older = toCut(turns, { over: HELD_BEFORE, keep: HELD_BEFORE }).at(-1)?.last ?? 0;

  return { after: older, saved: older };
};

/** After a rewind to before entry `from`. What it took back no longer counts as cut or saved. */
export const rewound = (cut: Cut, from: number): Cut => ({
  after: cut.after < from ? cut.after : 0,
  saved: Math.min(cut.saved, from - 1),
});

/**
 * Cuts the oldest turns when there are too many. `save` puts the decisions of one part into
 * memory; when it fails, nothing more is cut. `note` keeps each step.
 */
export const trim = <E, R, E2, R2>(
  turns: ReadonlyArray<Turn>,
  cut: Cut,
  bounds: Limits,
  save: (part: ReadonlyArray<Turn>) => Effect.Effect<boolean, E, R>,
  note: (cut: Cut) => Effect.Effect<void, E2, R2>,
) =>
  Effect.gen(function* () {
    const old = toCut(turns, bounds);
    const last = old.at(-1)?.last;

    if (last === undefined) return { cut, failed: false };

    let { saved } = cut;

    for (const part of partsOf(old.filter((turn) => turn.last > cut.saved))) {
      if (!(yield* save(part))) return { cut: { after: cut.after, saved }, failed: true };

      saved = part.at(-1)?.last ?? saved;
      yield* note({ after: cut.after, saved });
    }

    const now: Cut = { after: last, saved };

    yield* note(now);

    return { cut: now, failed: false };
  });

/** What stands ahead of a message to the project chat, after the instructions and memory. */
export const contextOf = (
  turns: ReadonlyArray<Turn>,
  threads: string,
  /** The CLI gets it as one argument. */
  oneArgument = false,
) => {
  const recent = recentParts(
    turns.map(({ entries }) => entries),
    oneArgument ? 44_000 : 192_000,
  );

  const list = Prompt.fitted(threads, oneArgument ? 8_000 : 16_000);

  return `${recent}<threads>\n${list}\n</threads>\n\n`;
};

/** Bound the final input too: retries can carry an older, unbounded context. Never shorten
 * the current request. Leave room for the system prompt and the CLI's own wrapping. */
export const inputOf = (ahead: string, prefix: string, message: string, oneArgument: boolean) => {
  const room = (oneArgument ? 80_000 : 320_000) - Prompt.bytes(message);

  if (room < 0) return null;

  const news = Prompt.fitted(prefix, Math.min(room, oneArgument ? 4_000 : 8_000));
  const context = Prompt.fitted(ahead, room - Prompt.bytes(news));

  return context + news + message;
};
