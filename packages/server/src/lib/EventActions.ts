import {
  type Automation,
  DEFAULT_MAX_PER_DAY,
  type ProjectEvent,
  Trigger,
} from "@farstep/contract/Automation";
import { CI_FILE, type Check } from "@farstep/contract/Checks";
import { AutomationId, type ThreadId } from "@farstep/contract/Ids";
import type { Repository } from "@farstep/contract/Project";
import { changesOf, type ThreadChange, type ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type Call,
  CALL_LIMIT,
  CHECK_STATES,
  type ListAnswer,
  type RunAnswer,
} from "./ActionCalls.ts";
import type { RunRequest } from "./ActionCalls.ts";
import type { AgentFiles } from "./AgentFiles.ts";
import type * as Kv from "./Kv.ts";

/**
 * The actions of `.farstep/ci.ts` that listen to events of the project. Each one is an automation
 * that the file makes (`Automation.file`), so the log, the limits and the switch are the same. This
 * part keeps them in step with the file, runs the code, and keeps the checks that it sets.
 *
 * A check only makes a merge stricter: a passed one says nothing, a failed or pending one holds it.
 */

export const ACTIONS_LIMIT = 20;

const NAME_LIMIT = 60;
const TEXT_LIMIT = 4000;

/** These come for each commit of a change, so a merge waits for the actions that listen to them. */
const FOR_COMMITS = ["change.opened", "change.updated"];

const FAILED_TO_RUN = "Farstep could not run the code.";

/** The last commit of a change that an action ran for. */
const Done = Schema.Struct({ sha: Schema.String, error: Schema.NullOr(Schema.String) });

const StoredCheck = Schema.Struct({
  action: Schema.String,
  name: Schema.String,
  state: Schema.Literals(CHECK_STATES),
  text: Schema.String,
});

const Synced = Schema.Struct({ hash: Schema.String, problem: Schema.NullOr(Schema.String) });

/** One thing that a change has to show, in the words of the check list. */
const ActionCheck = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["pending", "success", "failure"]),
  text: Schema.String,
});

export type ActionCheck = typeof ActionCheck.Type;

export const ActionChecks = Schema.Array(ActionCheck);

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly now: () => number;
  readonly repositories: Effect.Effect<ReadonlyArray<Repository>, never, RuntimeContext>;
  readonly files: Pick<AgentFiles, "refresh" | "code">;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  /** The events that the code listens to. Null: it cannot be asked now. */
  readonly read: (source: string) => Effect.Effect<ListAnswer | null, never, RuntimeContext>;
  readonly run: (request: RunRequest) => Effect.Effect<RunAnswer | null, never, RuntimeContext>;
  readonly automations: {
    readonly list: Effect.Effect<ReadonlyArray<Automation>, never, RuntimeContext>;
    /** Make the automations of one file these, and keep what the owner turned off. */
    readonly ofFile: (
      repository: string,
      wanted: ReadonlyArray<Automation>,
    ) => Effect.Effect<void, never, RuntimeContext>;
    /** Run one for a commit that no event told it of. */
    readonly ask: (
      id: AutomationId,
      thread: ThreadSummary,
      change: ThreadChange,
    ) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** An action is done with a commit: a merge or an author can wait for that. */
  readonly settled: (
    thread: ThreadSummary,
    change: ThreadChange,
    failed: ActionCheck | null,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const eventOf = (automation: Automation) =>
  Trigger.match(automation.on, { Schedule: () => "", Event: ({ event }) => event });

/** Names a change for as long as it lives, as its events do. */
const lineOf = (change: ThreadChange) => change.url ?? `${change.repository}:${change.branch}`;

const openChange = (thread: ThreadSummary, repository: string) =>
  changesOf(thread).find(
    (change) => change.state === "open" && same(change.repository, repository),
  );

const doneKey = (line: string, action: string) => `action-done:${line}:${action}`;
const checksKey = (line: string) => `action-check:${line}:`;
const syncedKey = (slug: string) => `action-file:${slug.toLowerCase()}`;

const STATE = { pending: "pending", passed: "success", failed: "failure" } as const;

export const make = (deps: Deps) => {
  const { kv } = deps;
  const askedAt = new Map<string, number>();

  const problemOf = (repository: string) =>
    kv
      .get(Synced, syncedKey(repository))
      .pipe(Effect.map((found) => Option.getOrNull(found)?.problem ?? null));

  const automationsOf = (
    repository: Repository,
    actions: ListAnswer["actions"],
  ): ReadonlyArray<Automation> =>
    actions.flatMap(({ name, on, outside }) =>
      on.map((event): Automation => ({
        id: AutomationId.make(`code:${repository.slug.toLowerCase()}:${name}:${event}`),
        title: name,
        prompt: `The action "${name}" of ${CI_FILE} in ${repository.slug}.`,
        on: Trigger.cases.Event.make({
          event,
          where: outside ? [{ fact: "from", like: "*" }] : [],
        }),
        target: "thread",
        maxPerDay: DEFAULT_MAX_PER_DAY,
        enabled: true,
        by: "agent",
        createdAt: deps.now(),
        runs: 0,
        lastRunAt: null,
        lastThreadId: null,
        lastError: null,
        file: CI_FILE,
        repository: repository.slug,
      })),
    );

  /** Read the files again, and make the automations that they ask for. */
  const refresh = Effect.gen(function* () {
    yield* deps.files.refresh;

    for (const repository of yield* deps.repositories) {
      const file = yield* deps.files.code(repository.slug);
      const before = Option.getOrNull(yield* kv.get(Synced, syncedKey(repository.slug)));
      const hash = file?.hash ?? "";

      if (hash === (before?.hash ?? "")) continue;

      const answer =
        file === null
          ? { actions: [], problem: null }
          : file.text === null
            ? { actions: [], problem: "it is too long" }
            : yield* deps.read(file.text);

      // Not now: the actions from before stay.
      if (answer === null) continue;

      const problem =
        answer.actions.length > ACTIONS_LIMIT
          ? `it has more than ${ACTIONS_LIMIT} actions on events`
          : answer.problem;

      // One wrong letter must not take the checks of the file away.
      if (problem === null)
        yield* deps.automations.ofFile(repository.slug, automationsOf(repository, answer.actions));

      yield* kv.put(Synced, syncedKey(repository.slug), { hash, problem });
    }
  });

  const actionsOn = (repository: string) =>
    deps.automations.list.pipe(
      Effect.map((all) =>
        all.filter(
          (item) =>
            item.enabled && item.repository !== undefined && same(item.repository, repository),
        ),
      ),
    );

  /** All that the code says about an open change now, with what still has to run. */
  const checksOn = (thread: ThreadSummary, change: ThreadChange) =>
    Effect.gen(function* () {
      const problem = yield* problemOf(change.repository);
      const on = yield* actionsOn(change.repository);
      const line = lineOf(change);
      const names = new Set(on.map(({ title }) => title));

      const out: Array<ActionCheck> =
        problem === null
          ? []
          : [{ name: CI_FILE, state: "failure", text: `${CI_FILE} cannot be used: ${problem}` }];

      for (const [, check] of yield* kv.list(StoredCheck, checksKey(line)))
        if (names.has(check.action))
          out.push({ name: check.name, state: STATE[check.state], text: check.text });

      for (const name of names) {
        const listens = on.filter(
          (item) => item.title === name && FOR_COMMITS.includes(eventOf(item)),
        );

        const [first] = listens;

        if (first === undefined || (change.head ?? "") === "") continue;

        const done = Option.getOrNull(yield* kv.get(Done, doneKey(line, name)));
        const each = listens.some((item) => eventOf(item) === "change.updated");

        if (done === null || (each && done.sha !== change.head)) {
          out.push({ name, state: "pending", text: "" });

          // The event starts it. This is for a change that was open before the action came.
          const key = `${first.id}:${change.head}`;

          if (deps.now() - (askedAt.get(key) ?? 0) > 60_000) {
            askedAt.set(key, deps.now());
            yield* deps.automations.ask(first.id, thread, change);
          }
        } else if (done.error !== null) out.push({ name, state: "failure", text: done.error });
      }

      return out;
    });

  /** Do one call. A string is why it was not done. */
  const setCheck = (
    automation: Automation,
    event: ProjectEvent,
    call: Extract<Call, { _tag: "Check" }>,
  ) =>
    Effect.gen(function* () {
      const repository = automation.repository ?? "";
      const thread = (yield* deps.threads).find(({ id }) => id === event.threadId);
      const change = thread === undefined ? undefined : openChange(thread, repository);

      if (change === undefined) return "Only an open change of a thread can have a check.";

      const commit = event.facts["commit"] ?? "";

      // News of an older commit. The newest one has its own.
      if (commit !== "" && commit !== change.head) return null;

      const name = call.name.trim().slice(0, NAME_LIMIT);

      if (name === "") return "A check needs a name.";

      yield* kv.put(StoredCheck, `${checksKey(lineOf(change))}${automation.title}:${name}`, {
        action: automation.title,
        name,
        state: call.state,
        text: (call.text ?? "").slice(0, TEXT_LIMIT),
      });

      return null;
    });

  return {
    refresh,
    setCheck,

    /** Whether a file of one repository hears of this event: not of those of another repository. */
    hears: (automation: Automation, event: Pick<ProjectEvent, "facts">) => {
      const about = event.facts["repository"] ?? "";

      return (
        automation.repository === undefined || about === "" || same(about, automation.repository)
      );
    },

    /** Run the code of one automation. Null: this commit had its run already. */
    run: (automation: Automation, event: ProjectEvent) =>
      Effect.gen(function* () {
        const slug = automation.repository ?? "";
        const repository = (yield* deps.repositories).find((item) => same(item.slug, slug));
        const file = yield* deps.files.code(slug);

        if (repository === undefined || file === null || file.text === null) return null;

        const thread = (yield* deps.threads).find(({ id }) => id === event.threadId);
        const change = thread === undefined ? undefined : openChange(thread, slug);
        const forCommit = FOR_COMMITS.includes(event.name) && change !== undefined;
        const key = forCommit ? doneKey(lineOf(change), automation.title) : "";

        if (forCommit) {
          const done = Option.getOrNull(yield* kv.get(Done, key));

          if (done !== null && done.sha === event.facts["commit"]) return null;
        }

        const answer = yield* deps.run({
          source: file.text,
          action: automation.title,
          happened: {
            event: event.name,
            title: event.title,
            text: event.text,
            url: event.url,
            thread: event.threadId,
            facts: event.facts,
            repository: repository.slug,
            defaultBranch: repository.defaultBranch,
          },
        });

        const problem =
          answer === null
            ? FAILED_TO_RUN
            : answer.calls.length > CALL_LIMIT
              ? `It made ${answer.calls.length} calls. ${CALL_LIMIT} is the limit.`
              : answer.problem;

        return {
          calls: problem === null ? (answer?.calls ?? []) : [],
          problem,
          /** It can run again for the same event. */
          again: answer === null,
        };
      }),

    /** After its calls are done: what a merge and the author hear of it. */
    ended: (automation: Automation, event: ProjectEvent, error: string | null) =>
      Effect.gen(function* () {
        const thread = (yield* deps.threads).find(({ id }) => id === event.threadId);

        const change =
          thread === undefined ? undefined : openChange(thread, automation.repository ?? "");

        if (thread === undefined || change === undefined) return;

        const commit = event.facts["commit"] ?? "";

        if (FOR_COMMITS.includes(event.name))
          yield* kv.put(Done, doneKey(lineOf(change), automation.title), {
            sha: commit || (change.head ?? ""),
            error,
          });

        if (commit !== "" && commit !== change.head) return;

        const failed = (yield* checksOn(thread, change)).find((item) => item.state === "failure");

        yield* deps.settled(thread, change, failed ?? null);
      }),

    /** A change ended: its branch can hold another one later. */
    forget: (event: Pick<ProjectEvent, "facts" | "url">) =>
      Effect.gen(function* () {
        const line = event.url ?? `${event.facts["repository"]}:${event.facts["branch"]}`;

        for (const [key] of yield* kv.list(StoredCheck, checksKey(line))) yield* kv.remove(key);

        for (const [key] of yield* kv.list(Done, doneKey(line, ""))) yield* kv.remove(key);
      }),

    /** What stands against a merge with no person. */
    standing: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const thread = (yield* deps.threads).find(({ id }) => id === threadId);
        const change = thread === undefined ? undefined : openChange(thread, repository);

        if (thread === undefined || change === undefined) return { running: false, problem: null };

        yield* refresh;

        const checks = yield* checksOn(thread, change);
        const failed = checks.find(({ state }) => state === "failure");

        return {
          running: checks.some(({ state }) => state === "pending"),
          problem:
            failed === undefined
              ? null
              : `The check "${failed.name}" failed${failed.text === "" ? "." : `: ${failed.text}`}`,
        };
      }),

    /** What the code says about the change whose newest commit is `sha`. */
    checks: (repository: string, sha: string) =>
      Effect.gen(function* () {
        for (const thread of yield* deps.threads) {
          const change = openChange(thread, repository);

          if (change !== undefined && change.head === sha) return yield* checksOn(thread, change);
        }

        return [];
      }),
  };
};

export type EventActions = ReturnType<typeof make>;

type State = "none" | "pending" | "success" | "failure";

/** The checks of a commit with those of the code. A passed one alone is not "the checks passed". */
export const withActions = <
  C extends { readonly state: State; readonly checks: ReadonlyArray<Check> },
>(
  ci: C,
  actions: ReadonlyArray<ActionCheck>,
) => {
  const has = (state: ActionCheck["state"]) => actions.some((item) => item.state === state);

  const state: State =
    ci.state === "failure" || has("failure") ? "failure" : has("pending") ? "pending" : ci.state;

  return {
    ...ci,
    state,
    checks: [
      ...ci.checks,
      ...actions.map((item): Check => ({ name: item.name, state: item.state, seconds: null })),
    ],
  };
};
