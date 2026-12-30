import {
  type Automation,
  DEFAULT_MAX_PER_DAY,
  type ProjectEvent,
  Trigger,
} from "@farstep/contract/Automation";
import { CI_FILE, type Check } from "@farstep/contract/Checks";
import { AutomationId, type ThreadId } from "@farstep/contract/Ids";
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
import type { AgentFiles, CodeFile } from "./AgentFiles.ts";
import { originOf } from "./Automations.ts";
import { ACTIONS_LIMIT } from "./Extensions.ts";
import type * as Kv from "./Kv.ts";

/**
 * The actions of `.farstep/ci.ts` that listen to events of the project. Each one is an automation
 * that the file makes (`Automation.file`), so the log, the limits and the switch are the same. This
 * part keeps them in step with the file, runs the code, and keeps the checks that it sets.
 *
 * A check only makes a merge stricter: a passed one says nothing, a failed or pending one holds it.
 */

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
  readonly files: Pick<AgentFiles, "refresh" | "codes">;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  /** The events that the code listens to. Null: it cannot be asked now. */
  readonly read: (source: string) => Effect.Effect<ListAnswer | null, never, RuntimeContext>;
  readonly run: (request: RunRequest) => Effect.Effect<RunAnswer | null, never, RuntimeContext>;
  readonly automations: {
    readonly list: Effect.Effect<ReadonlyArray<Automation>, never, RuntimeContext>;
    /** Make the automations of one file these, and keep what the owner turned off. */
    readonly ofFile: (
      origin: string,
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

/**
 * What the code says of a commit that is not the newest one its thread knows. A webhook can tell of
 * a commit before the thread has it, so this waits until the thread is there.
 */
const EARLY = "action-early:";
const earlyDone = (line: string, sha = "") => `${EARLY}done:${line}:${sha}`;
const earlyChecks = (line: string, sha = "") => `${EARLY}check:${line}:${sha}`;
const syncedKey = (origin: string) => `action-file:${origin}`;

const originOfCode = ({ extension, repository }: CodeFile) =>
  originOf(extension === null ? { repository: repository?.slug ?? "" } : { extension });

/** Where the owner finds the file. */
const fileOf = ({ extension }: CodeFile) =>
  extension === null ? CI_FILE : `${extension}/${CI_FILE}`;

/** Two files can have an action of the same name, and each has checks of its own. */
const nameOf = ({ extension, title }: Automation) =>
  extension === undefined ? title : `${title} (${extension})`;

/** The repository that an event is about, for the code of one automation. */
const aboutOf = (automation: Automation, event: Pick<ProjectEvent, "facts">) =>
  automation.repository ?? event.facts["repository"] ?? "";

const STATE = { pending: "pending", passed: "success", failed: "failure" } as const;

export const make = (deps: Deps) => {
  const { kv } = deps;
  const askedAt = new Map<string, number>();

  /** The files whose code hears of a repository, with what is wrong with each. */
  const problemsOn = (repository: string) =>
    Effect.gen(function* () {
      const codes = (yield* deps.files.codes).filter(
        (code) => code.repository === null || same(code.repository.slug, repository),
      );

      const all = yield* Effect.forEach(codes, (code) =>
        kv.get(Synced, syncedKey(originOfCode(code))).pipe(
          Effect.map((found) => ({
            file: fileOf(code),
            problem: Option.getOrNull(found)?.problem ?? null,
          })),
        ),
      );

      return all.filter(({ problem }) => problem !== null);
    });

  const automationsOf = (
    code: CodeFile,
    actions: ListAnswer["actions"],
  ): ReadonlyArray<Automation> =>
    actions.flatMap(({ name, on, outside }) =>
      on.map((event): Automation => ({
        id: AutomationId.make(`code:${originOfCode(code)}:${name}:${event}`),
        title: name,
        prompt: `The action "${name}" of ${fileOf(code)}${code.repository === null ? "" : ` in ${code.repository.slug}`}.`,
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
        file: fileOf(code),
        ...(code.repository === null ? undefined : { repository: code.repository.slug }),
        ...(code.extension === null ? undefined : { extension: code.extension }),
      })),
    );

  /** Read the files again, and make the automations that they ask for. */
  const refresh = Effect.gen(function* () {
    yield* deps.files.refresh;

    const codes = yield* deps.files.codes;
    const origins = new Set(codes.map(originOfCode));

    // The repository left the project, or the extension was removed.
    for (const automation of yield* deps.automations.list) {
      const origin = originOf(automation);

      if (automation.file === undefined || origins.has(origin)) continue;

      yield* deps.automations.ofFile(origin, []);
      yield* kv.remove(syncedKey(origin));
    }

    for (const code of codes) {
      const { file } = code;
      const origin = originOfCode(code);
      const before = Option.getOrNull(yield* kv.get(Synced, syncedKey(origin)));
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
        yield* deps.automations.ofFile(origin, automationsOf(code, answer.actions));

      yield* kv.put(Synced, syncedKey(origin), { hash, problem });
    }
  });

  const actionsOn = (repository: string) =>
    deps.automations.list.pipe(
      Effect.map((all) =>
        all.filter(
          (item) =>
            item.enabled &&
            (item.extension !== undefined ||
              (item.repository !== undefined && same(item.repository, repository))),
        ),
      ),
    );

  /**
   * Whether the change has the commit of an event as its newest one. An action that runs only when
   * a change opens says something about the change, whatever its commit: nothing runs it again.
   */
  const isNow = (automation: Automation, event: ProjectEvent, change: ThreadChange) =>
    Effect.gen(function* () {
      const commit = event.facts["commit"] ?? "";

      if (commit === "" || commit === change.head) return true;

      if (event.name !== "change.opened" || (change.head ?? "") === "") return false;

      return !(yield* actionsOn(change.repository)).some(
        (item) => nameOf(item) === nameOf(automation) && eventOf(item) === "change.updated",
      );
    });

  /** The thread knows its newest commit now: what came early for it counts. */
  const takeEarly = (change: ThreadChange) =>
    Effect.gen(function* () {
      const line = lineOf(change);
      const sha = change.head ?? "";

      if (sha === "") return;

      const checks = `${earlyChecks(line, sha)}:`;
      const done = `${earlyDone(line, sha)}:`;

      // The checks first: once an action is done, nobody waits for them.
      for (const [key, check] of yield* kv.list(StoredCheck, checks)) {
        yield* kv.put(StoredCheck, `${checksKey(line)}${key.slice(checks.length)}`, check);
        yield* kv.remove(key);
      }

      for (const [key, value] of yield* kv.list(Done, done)) {
        yield* kv.put(Done, doneKey(line, key.slice(done.length)), value);
        yield* kv.remove(key);
      }
    });

  /** All that the code says about an open change now, with what still has to run. */
  const checksOn = (thread: ThreadSummary, change: ThreadChange) =>
    Effect.gen(function* () {
      yield* takeEarly(change);

      const on = yield* actionsOn(change.repository);
      const line = lineOf(change);
      const names = new Set(on.map(nameOf));

      const out = (yield* problemsOn(change.repository)).map(({ file, problem }): ActionCheck => ({
        name: file,
        state: "failure",
        text: `${file} cannot be used: ${problem}`,
      }));

      for (const [, check] of yield* kv.list(StoredCheck, checksKey(line)))
        if (names.has(check.action))
          out.push({ name: check.name, state: STATE[check.state], text: check.text });

      for (const name of names) {
        const listens = on.filter(
          (item) => nameOf(item) === name && FOR_COMMITS.includes(eventOf(item)),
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
      const thread = (yield* deps.threads).find(({ id }) => id === event.threadId);

      const change =
        thread === undefined ? undefined : openChange(thread, aboutOf(automation, event));

      if (change === undefined) return "Only an open change of a thread can have a check.";

      const name = call.name.trim().slice(0, NAME_LIMIT);

      if (name === "") return "A check needs a name.";

      const { extension } = automation;
      const line = lineOf(change);

      const place = (yield* isNow(automation, event, change))
        ? checksKey(line)
        : `${earlyChecks(line, event.facts["commit"])}:`;

      yield* kv.put(StoredCheck, `${place}${nameOf(automation)}:${name}`, {
        action: nameOf(automation),
        name: extension === undefined ? name : `${name} (${extension})`,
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
        const slug = aboutOf(automation, event);
        const codes = yield* deps.files.codes;
        const origin = originOf(automation);
        const file = codes.find((code) => originOfCode(code) === origin)?.file ?? null;

        const repository =
          codes.find((code) => same(code.repository?.slug ?? "", slug))?.repository ?? null;

        // The code of an extension also hears of what is about no repository.
        if (file === null || file.text === null || (repository === null && slug !== ""))
          return null;

        const thread = (yield* deps.threads).find(({ id }) => id === event.threadId);
        const change = thread === undefined ? undefined : openChange(thread, slug);
        const forCommit = FOR_COMMITS.includes(event.name) && change !== undefined;
        const key = forCommit ? doneKey(lineOf(change), nameOf(automation)) : "";

        if (forCommit) {
          yield* takeEarly(change);

          const commit = event.facts["commit"] ?? "";
          const early = `${earlyDone(lineOf(change), commit)}:${nameOf(automation)}`;
          const done = Option.getOrNull(yield* kv.get(Done, key));

          if ((done !== null && done.sha === commit) || Option.isSome(yield* kv.get(Done, early)))
            return null;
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
            repository: repository?.slug ?? "",
            defaultBranch: repository?.defaultBranch ?? "",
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
          thread === undefined ? undefined : openChange(thread, aboutOf(automation, event));

        if (thread === undefined || change === undefined) return;

        const commit = event.facts["commit"] ?? "";
        const line = lineOf(change);
        const now = yield* isNow(automation, event, change);

        if (FOR_COMMITS.includes(event.name))
          yield* kv.put(
            Done,
            now
              ? doneKey(line, nameOf(automation))
              : `${earlyDone(line, commit)}:${nameOf(automation)}`,
            { sha: commit || (change.head ?? ""), error },
          );

        if (!now) return;

        const failed = (yield* checksOn(thread, change)).find((item) => item.state === "failure");

        yield* deps.settled(thread, change, failed ?? null);
      }),

    /** A change ended: its branch can hold another one later. */
    forget: (event: Pick<ProjectEvent, "facts" | "url">) =>
      Effect.gen(function* () {
        const line = event.url ?? `${event.facts["repository"]}:${event.facts["branch"]}`;

        for (const prefix of [checksKey(line), earlyChecks(line)])
          for (const [key] of yield* kv.list(StoredCheck, prefix)) yield* kv.remove(key);

        for (const prefix of [doneKey(line, ""), earlyDone(line)])
          for (const [key] of yield* kv.list(Done, prefix)) yield* kv.remove(key);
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
  C extends {
    readonly state: State;
    readonly waits?: boolean;
    readonly checks: ReadonlyArray<Check>;
  },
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
    waits: ci.waits === true && !has("pending"),
    checks: [
      ...ci.checks,
      ...actions.map((item): Check => ({ name: item.name, state: item.state, seconds: null })),
    ],
  };
};
