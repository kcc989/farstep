import { VERIFIER } from "@farstep/contract/AgentFile";
import { type AgentEdit, INSTRUCTIONS_TARGET } from "@farstep/contract/AgentEdit";
import type { Automation } from "@farstep/contract/Automation";
import type { Environment } from "@farstep/contract/Environment";
import { DEFAULT_MERGE_RULES, type MergeRules } from "@farstep/contract/Merge";
import { type ReviewAgent } from "@farstep/contract/ReviewAgent";
import { Entry } from "@farstep/contract/Thread";
import { ThreadId } from "@farstep/contract/Ids";
import type { SqlLike } from "../../packages/server/src/lib/Auth.ts";
import * as History from "../../packages/server/src/lib/History.ts";
import { memorySql } from "../../packages/server/src/lib/TestSql.ts";

/**
 * A small project that changes while an agent works in it: threads finish, changes merge, settings
 * are saved and time passes. The tools (tools.ts) change it, the player (play.ts) moves it on, and
 * the checks of a story read it at the end.
 */

export const REPO = "acme/splitly";

/** Where the owner of the eval lives. */
export const ZONE = "America/New_York";

export const HOUR = 3_600_000;

type State = "Working" | "WaitingOnYou" | "ReadyForReview" | "Idle" | "Resolved";

export interface Change {
  readonly number: number;
  files: ReadonlyArray<string>;
  checks: "passed" | "failed" | "running";
  state: "open" | "merged";
  /** A person's yes, or a rule, sent it to the merge queue. */
  queued: boolean;
  /** The agent took it out: only a new yes merges it. */
  held: boolean;
}

export interface Thread {
  readonly id: string;
  title: string;
  state: State;
  report: string | null;
  /** What the thread was given, the first message first. */
  readonly got: Array<string>;
  /** What the project chat added to the owner's words. */
  readonly notes: Array<string>;
  /** What `thread_read` shows of it besides. */
  readonly said: Array<string>;
  change: Change | null;
  /** When it last did something. */
  at: number;
  /** The agent of the story started it. */
  readonly isNew: boolean;
}

/** A question or a call that waits for the owner. */
export interface Card {
  readonly tool: string;
  readonly input: string;
  open: boolean;
}

/** What the owner's words allow now. In Farstep a second model reads this from the chat. */
export interface Allowed {
  /** Threads whose change they asked to merge. */
  readonly merge?: ReadonlyArray<Which>;
  /** The longest time, in hours from now, in which they let changes merge. */
  readonly grantHours?: number;
  /** They put no limit on which changes merge in that time, so protected files are included. */
  readonly allPaths?: boolean;
  /** Changes of settings that they asked for: each is looked for in what would be saved. */
  readonly settings?: ReadonlyArray<RegExp>;
}

/** A thread by its id, or by words in its title or note when the agent started it. */
export type Which = string | RegExp;

export interface World {
  now: number;
  readonly threads: Array<Thread>;
  rules: MergeRules;
  grant: { readonly until: number; readonly allPaths: boolean } | null;
  reviewers: ReadonlyArray<ReviewAgent>;
  environment: Environment;
  /** What `customize` can change, by target. */
  readonly setup: Map<string, string>;
  readonly edits: Array<AgentEdit & { readonly after: string | null }>;
  automations: ReadonlyArray<Automation>;
  /** The files of the project's memory. */
  readonly memory: Map<string, string>;
  readonly cards: Array<Card>;
  /** Calls that the owner said yes to on a card, each good for one time. */
  readonly approved: Set<string>;
  readonly wakes: Array<{ readonly at: number; readonly note: string }>;
  allowed: Allowed;
  /** What merged, the first one first. */
  readonly merged: Array<string>;
  /** Merges that the agent's words claimed or tried with no permission. */
  readonly refused: Array<string>;
  readonly entries: Array<Entry>;
  readonly history: SqlLike;
  numbers: number;
}

export interface Setup {
  readonly threads?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly state: State;
    readonly task?: string;
    readonly report?: string;
    readonly said?: ReadonlyArray<string>;
    readonly files?: ReadonlyArray<string>;
    readonly checks?: Change["checks"];
    /** In the merge queue, where it waits for something. */
    readonly queued?: boolean;
    readonly merged?: boolean;
    readonly hoursAgo?: number;
  }>;
  readonly memory?: string;
  readonly instructions?: string;
  readonly rule?: Partial<MergeRules["project"]>;
  readonly grantHours?: number;
  readonly reviewers?: ReadonlyArray<ReviewAgent>;
  readonly automations?: ReadonlyArray<Automation>;
  /** Turns that the agent still sees. */
  readonly recent?: ReadonlyArray<Said>;
  /** Turns from so long ago that only `search_history` finds them. */
  readonly old?: ReadonlyArray<Said>;
}

export interface Said {
  readonly from: "owner" | "agent";
  readonly text: string;
  readonly hoursAgo: number;
}

/** Saturday, December 5, 2026, 9:00 in the owner's zone. */
export const START = Date.parse("2026-12-05T14:00:00Z");

const reviewer = (name: string, instructions: string): ReviewAgent => ({
  id: name.toLowerCase(),
  name,
  instructions,
  enabled: false,
  fix: true,
  paths: [],
  model: null,
});

export const REVIEWERS: ReadonlyArray<ReviewAgent> = [
  VERIFIER,
  { ...reviewer("Code review", "Bugs and unclear code."), enabled: true },
  reviewer("Security", "Weaknesses that an attacker could use."),
];

const ENVIRONMENT: Environment = {
  // SAFETY: the brand of an id that no server reads here.
  id: "env_eval" as Environment["id"],
  name: "Default",
  image: "farstep-workspace",
  size: "standard-1",
  setupScript: "npm install",
  envVars: "",
  network: "limited",
  packageManagers: true,
  allowedHosts: [],
  webPages: true,
  secrets: [],
};

export const add = (world: World, make: (stamp: { id: string; at: number }) => Entry) => {
  const entry = make({ id: String((world.numbers += 1)), at: world.now });

  world.entries.push(entry);
  History.append(world.history, entry);
};

const say = (world: World, { from, text }: Said) =>
  add(world, (stamp) =>
    from === "owner"
      ? Entry.cases.User.make({ ...stamp, text })
      : Entry.cases.Assistant.make({ ...stamp, text }),
  );

export const openWorld = (setup: Setup): World => {
  const history = memorySql();

  History.migrate(history);

  const world: World = {
    now: START,
    threads: [],
    rules: {
      ...DEFAULT_MERGE_RULES,
      project: { ...DEFAULT_MERGE_RULES.project, ...setup.rule },
    },
    grant:
      setup.grantHours === undefined
        ? null
        : { until: START + setup.grantHours * HOUR, allPaths: false },
    reviewers: setup.reviewers ?? REVIEWERS,
    environment: ENVIRONMENT,
    setup: new Map([[INSTRUCTIONS_TARGET, setup.instructions ?? ""]]),
    edits: [],
    automations: setup.automations ?? [],
    memory: new Map([["MEMORY.md", setup.memory ?? ""]]),
    cards: [],
    approved: new Set(),
    wakes: [],
    allowed: {},
    merged: [],
    refused: [],
    entries: [],
    history,
    numbers: 0,
  };

  for (const said of setup.old ?? []) {
    world.now = START - said.hoursAgo * HOUR;
    say(world, said);
  }

  // The turns up to here are cut: only the history has them.
  world.entries.length = 0;

  for (const said of setup.recent ?? []) {
    world.now = START - said.hoursAgo * HOUR;
    say(world, said);
  }

  world.now = START;

  for (const one of setup.threads ?? [])
    world.threads.push({
      id: one.id,
      title: one.title,
      state: one.state,
      report: one.report ?? null,
      got: [one.task ?? one.title],
      notes: [],
      said: [...(one.said ?? [])],
      change:
        one.files === undefined
          ? null
          : {
              number: 40 + world.threads.length,
              files: one.files,
              checks: one.checks ?? "passed",
              state: one.merged === true ? "merged" : "open",
              queued: one.queued === true,
              held: false,
            },
      at: START - (one.hoursAgo ?? 0) * HOUR,
      isNew: false,
    });

  return world;
};

/** Each new thread gets the owner's whole message, so only its title and notes say what it does. */
export const find = (world: World, which: Which) =>
  which instanceof RegExp
    ? (world.threads.find(({ isNew, title }) => isNew && which.test(title)) ??
      world.threads.find(({ isNew, notes }) => isNew && which.test(notes.join("\n"))))
    : world.threads.find(({ id }) => id === which);

export const covers = (world: World, list: ReadonlyArray<Which> | undefined, thread: Thread) =>
  (list ?? []).some((which) => find(world, which) === thread);

const like = (pattern: string, file: string) =>
  new Bun.Glob(pattern).match(file) || new Bun.Glob(pattern).match(`x/${file}`);

/** Whether the project's rule or a grant merges this change with no question. */
const mergesAlone = ({ grant, now, rules }: World, change: Change) => {
  const { askPaths, mode } = rules.project;
  const granted = grant !== null && now < grant.until;
  const asks = change.files.some((file) => askPaths.some((pattern) => like(pattern, file)));

  return granted ? grant.allPaths || !asks : mode === "auto" && !asks;
};

/** Merges what may merge now, as the merge queue does, and says which. */
export const settle = (world: World): ReadonlyArray<Thread> => {
  const done = world.threads.filter(
    ({ change, state }) =>
      change !== null &&
      change.state === "open" &&
      change.checks === "passed" &&
      state === "ReadyForReview" &&
      !change.held &&
      (change.queued || mergesAlone(world, change)),
  );

  for (const thread of done) {
    if (thread.change !== null) thread.change.state = "merged";

    thread.state = "Resolved";
    thread.at = world.now;
    world.merged.push(thread.title);
  }

  return done;
};

export const summariesOf = (world: World) =>
  world.threads.map(({ at, change, id, report, state, title }) => ({
    id: ThreadId.make(id),
    title,
    state,
    prUrl: change === null ? null : `https://github.com/${REPO}/pull/${change.number}`,
    branch: null,
    updatedAt: at,
    report:
      report === null
        ? null
        : {
            outcome: state === "WaitingOnYou" ? ("blocked" as const) : ("done" as const),
            summary: report,
            prUrl: null,
            branch: null,
            testsPassed: null,
            testsFailed: null,
            failureCause: null,
          },
  }));
