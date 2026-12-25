import type { RepeatedCalls } from "@farstep/contract/Run";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import { AgentEvent, PICTURE_NOTE } from "../adapter/Adapter.ts";
import { READS as AGY_READS } from "./AgyHook.ts";

/**
 * Counts how often an agent makes the same calls again and gets the same results, in one run.
 * It only measures: nothing here reaches the agent. What it compares holds paths and file text,
 * so that stays in memory, and only the counts are stored (docs/architecture.md, "Repeated calls").
 *
 * When it is not sure, it compares nothing: the counts are a lower limit.
 */

/** Completed reads that a new one is compared with. */
export const WINDOW = 16;

/** The lengths of the blocks that can repeat, shortest first: A-A-A, then AB-AB-AB, then ABC. */
export const PERIODS: ReadonlyArray<number> = [1, 2, 3];

/** Identical blocks in a row that begin an episode. */
export const MIN_REPEATS = 3;

/** Calls that may wait for their result. With more, the comparison starts again. */
export const MAX_OPEN = 32;

/** Call ids that are remembered after their result, to know an event that comes twice. */
export const MAX_SEEN = 128;

/** A longer input or id is not kept, so the memory for one run has a limit. */
export const INPUT_LIMIT = 20_000;
export const ID_LIMIT = 200;

/**
 * An adapter cuts a result to 20,000 characters, or to a few less so that no character is divided.
 * One of about that length may have lost a part that the agent did see.
 */
export const RESULT_LIMIT = 19_900;

/**
 * The tools that read files of the workspace: Pi's, Claude Code's and the Antigravity CLI's. All
 * others (shells, web pages, CI, MCP tools) can change something or wait for something, so the same
 * call again can be right. A name says only what the tool is for: another process can still change
 * the files, which is why the results are compared too.
 */
const READS = new Set([
  "read",
  "grep",
  "glob",
  "Read",
  "Grep",
  "Glob",
  "LS",
  "NotebookRead",
  ...AGY_READS,
]);

export const NONE: RepeatedCalls = {
  eligible: 0,
  episodes: 0,
  maxDepth: 0,
  ineligible: 0,
  inconclusive: 0,
  incomplete: false,
};

/** A call with no result yet. */
interface Open {
  readonly read: boolean;
  /** Its tool and input in one form. Null when they cannot be compared. */
  readonly call: string | null;
  /** No other call and no new input came while it ran. */
  readonly alone: boolean;
}

export interface State {
  readonly runId: string;
  readonly open: ReadonlyMap<string, Open>;
  readonly seen: ReadonlyArray<string>;
  /** The newest reads, each with its result. */
  readonly history: ReadonlyArray<string>;
  /** The episode that goes on now: the length of its block, and the reads in it. */
  readonly episode: { readonly period: number; readonly reads: number } | null;
  readonly counts: RepeatedCalls;
}

export const begin = (runId: string): State => ({
  runId,
  open: new Map(),
  seen: [],
  history: [],
  episode: null,
  counts: NONE,
});

/** The next read is compared with nothing from before it. */
const forget = (state: State): State => ({ ...state, history: [], episode: null });

/** The agent has something new to work with, so the same call again can be right. */
export const newInput = (state: State): State => ({
  ...forget(state),
  open: new Map([...state.open].map(([id, call]) => [id, { ...call, alone: false }])),
});

/** Evidence that cannot be used. A call that runs now may be mixed up with it. */
const unclear = (state: State, calls = 1): State => ({
  ...newInput(state),
  counts: { ...state.counts, inconclusive: state.counts.inconclusive + calls },
});

const remember = (state: State, ids: ReadonlyArray<string>): State => ({
  ...state,
  seen: [...state.seen, ...ids].slice(-MAX_SEEN),
});

/** Events may be lost or come again from here: nothing from before is compared. */
export const restart = (state: State): State => {
  const next = unclear(
    remember({ ...state, open: new Map() }, [...state.open.keys()]),
    state.open.size,
  );

  return { ...next, counts: { ...next.counts, incomplete: true } };
};

/** The comparison for a run whose earlier one was lost, for example with the memory of its object. */
export const goOn = (runId: string, counts: RepeatedCalls | undefined): State =>
  restart({ ...begin(runId), counts: counts ?? NONE });

/** The counts at the end of the run. A call that never gave a result says nothing. */
export const close = (state: State): RepeatedCalls => unclear(state, state.open.size).counts;

const sortKeys = (_key: string, value: Schema.Json) =>
  Predicate.isReadonlyObject(value) && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

// It throws on text that is not JSON, and on JSON that is nested too deep.
const inOneForm = Option.liftThrowable((input: string) =>
  JSON.stringify(JSON.parse(input), sortKeys),
);

const callOf = (name: string, input: string) =>
  input.length > INPUT_LIMIT
    ? null
    : Option.match(inOneForm(input), {
        onNone: () => null,
        onSome: (same) => JSON.stringify([name, same]),
      });

const repeats = (history: ReadonlyArray<string>, period: number) => {
  const tail = history.slice(-period * MIN_REPEATS);

  return (
    tail.length === period * MIN_REPEATS &&
    tail.every((read, index) => index < period || read === tail[index - period])
  );
};

const observe = (state: State, read: string): State => {
  const { counts, episode } = state;
  const goesOn = episode !== null && state.history.at(-episode.period) === read;

  // The reads of an episode that ended do not count for the next one too.
  const history = [...(episode === null || goesOn ? state.history : []), read].slice(-WINDOW);

  const period = goesOn ? episode.period : PERIODS.find((length) => repeats(history, length));

  if (period === undefined)
    return {
      ...state,
      history,
      episode: null,
      counts: { ...counts, eligible: counts.eligible + 1 },
    };

  const reads = goesOn ? episode.reads + 1 : period * MIN_REPEATS;

  return {
    ...state,
    history,
    episode: { period, reads },
    counts: {
      ...counts,
      eligible: counts.eligible + 1,
      episodes: counts.episodes + (goesOn ? 0 : 1),
      maxDepth: Math.max(counts.maxDepth, Math.floor(reads / period)),
    },
  };
};

const known = (callId: string) => callId !== "" && callId.length <= ID_LIMIT;

const called = (before: State, event: Extract<AgentEvent, { _tag: "ToolCall" }>): State => {
  const { callId, name, input } = event;

  // No id, or an id for the second time: an event that came again, or another call. Nobody knows.
  if (!known(callId) || before.open.has(callId) || before.seen.includes(callId))
    return unclear(before);

  const state = before.open.size >= MAX_OPEN ? restart(before) : before;
  const read = READS.has(name);
  const alone = state.open.size === 0;
  // Calls that run at the same time have no order, and one can change what the other reads.
  const next = alone && read ? state : newInput(state);

  return {
    ...next,
    open: new Map(next.open).set(callId, { read, alone, call: read ? callOf(name, input) : null }),
  };
};

/** Whether the event holds all that the agent got. */
const isWhole = (output: string) =>
  output !== "" && output.length < RESULT_LIMIT && !output.includes(PICTURE_NOTE);

const answered = (before: State, event: Extract<AgentEvent, { _tag: "ToolResult" }>): State => {
  const { callId, output, isError } = event;

  // A second result for a call that was counted already.
  if (before.seen.includes(callId)) return newInput(before);

  const call = before.open.get(callId);

  // A result with no call: remembered, so that its call is not taken for a new one later.
  if (call === undefined) return unclear(known(callId) ? remember(before, [callId]) : before);

  const open = new Map(before.open);

  open.delete(callId);

  const state = remember({ ...before, open }, [callId]);

  if (!call.read)
    return { ...state, counts: { ...state.counts, ineligible: state.counts.ineligible + 1 } };

  return call.call === null || !call.alone || !isWhole(output)
    ? unclear(state)
    : observe(state, JSON.stringify([call.call, isError, output]));
};

/** The state after one event of the run. */
export const step = (state: State, event: AgentEvent): State => {
  if (AgentEvent.guards.ToolCall(event)) return called(state, event);

  if (AgentEvent.guards.ToolResult(event)) return answered(state, event);

  // The model no longer has what it read, so it may read it again.
  return AgentEvent.guards.Compacted(event) ? newInput(state) : state;
};
