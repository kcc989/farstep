import type { EventDraft } from "@farstep/contract/Automation";
import type { Goal, GoalAction, GoalDraft } from "@farstep/contract/Goal";
import { GoalId, IssueId, type ProjectId, type ThreadId } from "@farstep/contract/Ids";
import type { Issue } from "@farstep/contract/Issue";
import type { Run } from "@farstep/contract/Run";
import type { Author, ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Goals from "./Goals.ts";
import type * as Kv from "./Kv.ts";

/**
 * The goals of one project: their records and the steps between them. Goals.next decides;
 * a durable job runs `advance` a moment after something changed.
 */

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list">;
  readonly now: () => number;
  readonly newId: () => string;
  readonly projectId: Effect.Effect<ProjectId, never, RuntimeContext>;
  readonly issues: Effect.Effect<ReadonlyArray<Issue>, never, RuntimeContext>;
  readonly closeIssue: (id: IssueId) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  /** A new thread for an issue. Null when the issue is gone. */
  readonly startIssue: (
    id: IssueId,
    author: Author | undefined,
  ) => Effect.Effect<ThreadId | null, never, RuntimeContext>;
  /** A thread that judges the criteria and gives its results to `submit`. */
  readonly startCheck: (
    task: string,
    requestId: string,
    author: Author | undefined,
  ) => Effect.Effect<ThreadId, never, RuntimeContext>;
  /** A turn of the project chat's agent. */
  readonly plan: (
    requestId: string,
    task: string,
    notice: string,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** A line in the project chat, once for each id. */
  readonly say: (text: string, id: string) => Effect.Effect<void, never, RuntimeContext>;
  readonly notify: (
    kind: "WaitingOnYou" | "ReadyForReview",
    title: string,
    body: string,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly emit: (event: EventDraft) => Effect.Effect<void, never, RuntimeContext>;
  /** What the goal allows is different now: look at its finished changes again. */
  readonly mergesChanged: Effect.Effect<void, never, RuntimeContext>;
  readonly stopThread: (id: string) => Effect.Effect<void, never, RuntimeContext>;
  /** The thread whose change a reviewer reads, or null. */
  readonly reviewedBy: (reviewer: string) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Run `advance` after this time. A second call with the same name takes the first one's place. */
  readonly later: (
    name: "changed" | "look",
    afterMs: number,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

/** A thread tells of the end of a turn in several calls: this waits for all of them. */
const SETTLE_MS = 3000;

/** How often to look at a goal that works, for its time limit and for a call that was lost. */
const LOOK_MS = 10 * 60_000;

/** Steps of one pass; the next pass goes on where it stopped. */
const STEPS = 25;

const key = (id: string) => `goal:${id}`;

const refused = (reason: string) => ({ ok: false as const, reason });

const requestOf = (goal: Goals.Stored) => `goal:${goal.id}:${goal.turns + 1}`;

export const make = (deps: Deps) => {
  const { kv } = deps;

  const read = (id: string) => kv.get(Goals.Stored, key(id)).pipe(Effect.map(Option.getOrNull));

  /** The goal on show: the newest one, until a person puts it away. */
  const current = kv.list(Goals.Stored, "goal:").pipe(
    Effect.map((rows) => {
      const last = rows
        .map(([, goal]) => goal)
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .at(-1);

      return last === undefined || last.dismissed ? null : last;
    }),
  );

  /** Read, change and save, with nothing but storage between. Null: the change does not apply. */
  const change = (id: string, next: (goal: Goals.Stored) => Goals.Stored | null) =>
    Effect.gen(function* () {
      const goal = yield* read(id);
      const changed = goal === null ? null : next(goal);

      if (changed === null) return null;

      const now = deps.now();
      const saved = { ...Goals.halted(changed, now), updatedAt: now };

      yield* kv.put(Goals.Stored, key(id), saved);

      return saved;
    });

  /** As `change`, while the goal is active: a person may pause it at any moment. */
  const whileActive = (id: string, next: (goal: Goals.Stored) => Goals.Stored) =>
    change(id, (goal) => (goal.state === "active" ? next(goal) : null));

  const viewOf = (goal: Goals.Stored) =>
    Effect.gen(function* () {
      return Goals.view(goal, yield* deps.issues, yield* deps.threads, deps.now());
    });

  const nudge = Effect.gen(function* () {
    if ((yield* current)?.state === "active") yield* deps.later("changed", SETTLE_MS);
  });

  /** The end of a goal, or a stop that waits for a person, for the automations that listen. */
  const emit = (goal: Goals.Stored) =>
    deps.emit({
      name: goal.state === "done" ? "goal.finished" : "goal.waiting",
      key: `${goal.id}:${goal.updatedAt}`,
      title: goal.outcome.replaceAll(/\s+/g, " ").slice(0, 200),
      text: [
        goal.outcome,
        goal.reason,
        ...goal.criteria.map((item) => `- [${item.result}] ${item.text}`),
      ]
        .filter((part) => part !== null)
        .join("\n"),
      url: null,
      threadId: null,
      facts: {
        title: goal.outcome.replaceAll(/\s+/g, " ").slice(0, 200),
        reason: goal.reason ?? "",
      },
    });

  /** Tell people that it stopped by itself, or that it is met. */
  const announce = (goal: Goals.Stored) =>
    Effect.gen(function* () {
      const id = `goal:${goal.id}:${goal.state}:${goal.updatedAt}`;

      if (goal.state === "done") {
        yield* deps.say(
          `Goal met: all ${goal.criteria.length} criteria passed a check by a separate agent.`,
          id,
        );
        yield* deps.notify("ReadyForReview", "Goal met", goal.outcome.slice(0, 200));
        yield* emit(goal);
      } else if (goal.state === "paused" && goal.reason !== null) {
        yield* deps.say(`The goal is paused. ${goal.reason}`, id);
        yield* deps.notify("WaitingOnYou", "The goal is paused", goal.reason);
        yield* emit(goal);
      }
    });

  const pause = (id: string, reason: string, failures?: Goals.Stored["failures"]) =>
    whileActive(id, (goal) => ({
      ...Goals.paused(goal, reason),
      failures: failures ?? goal.failures,
    })).pipe(Effect.flatMap((saved) => (saved === null ? Effect.void : announce(saved))));

  /** Start something outside this object. When that fails, the goal says so and waits. */
  const attempt = <A>(id: string, what: string, work: Effect.Effect<A, never, RuntimeContext>) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.exit(work);

      if (Exit.isSuccess(outcome)) return outcome.value;

      yield* Effect.logWarning(`goal ${id}: ${what}`, outcome.cause);
      yield* pause(id, `Could not start ${what}.`);

      return null;
    });

  const start = (goal: Goals.Stored, issueId: string) =>
    Effect.gen(function* () {
      const saved = yield* whileActive(goal.id, (now) => ({
        ...now,
        again: now.again.filter((id) => id !== issueId),
      }));

      if (saved === null) return;

      const threadId = yield* attempt(
        goal.id,
        "the next issue",
        deps.startIssue(IssueId.make(issueId), goal.author),
      );

      if (threadId === null) return;

      // Also when it was paused meanwhile: the thread runs, and what it costs counts.
      yield* change(goal.id, (now) => ({
        ...now,
        threadIds: [...new Set([...now.threadIds, threadId])],
      }));
    });

  const plan = (goal: Goals.Stored, text: string, failures: Goals.Stored["failures"]) =>
    Effect.gen(function* () {
      const requestId = requestOf(goal);

      const saved = yield* whileActive(goal.id, (now) => ({
        ...now,
        replan: null,
        planning: { requestId, at: deps.now() },
        turns: now.turns + 1,
        failures,
      }));

      if (saved === null) return;

      yield* attempt(
        goal.id,
        "the planning",
        deps.plan(requestId, Goals.planTask(yield* viewOf(saved), text), "Planning the goal."),
      );
    });

  const check = (goal: Goals.Stored, closed: number, tries: number) =>
    Effect.gen(function* () {
      const threadId = yield* attempt(
        goal.id,
        "the check",
        deps.startCheck(Goals.checkTask(yield* viewOf(goal)), requestOf(goal), goal.author),
      );

      if (threadId === null) return;

      yield* change(goal.id, (now) => ({
        ...now,
        turns: now.turns + 1,
        check: { threadId, closed, tries },
        threadIds: [...new Set([...now.threadIds, threadId])],
      }));
    });

  /** One step. True: there may be another. */
  const step = Effect.gen(function* () {
    const goal = yield* current;

    if (goal?.state !== "active") return false;

    const issues = yield* deps.issues;
    const threads = yield* deps.threads;
    const now = deps.now();
    const clocked = Goals.clocked(goal, issues, threads, now);

    if (clocked !== goal)
      yield* change(goal.id, (latest) => ({
        ...latest,
        busySince: clocked.busySince,
        workedMs: clocked.workedMs,
      }));

    return yield* Goals.Step.match(Goals.next(clocked, issues, threads, now), {
      Wait: () => Effect.succeed(false),
      PlanningLost: () =>
        change(goal.id, (latest) => ({ ...latest, planning: null })).pipe(Effect.as(true)),
      Close: ({ issueId }) => deps.closeIssue(IssueId.make(issueId)).pipe(Effect.as(true)),
      Start: ({ issueId }) => start(clocked, issueId).pipe(Effect.as(true)),
      Plan: ({ text, failures }) => plan(clocked, text, failures).pipe(Effect.as(false)),
      Check: ({ closed, tries }) => check(clocked, closed, tries).pipe(Effect.as(false)),
      Pause: ({ reason, failures }) => pause(goal.id, reason, failures).pipe(Effect.as(false)),
    });
  });

  return {
    /** The goal as clients see it, or null. */
    get: Effect.gen(function* () {
      const goal = yield* current;

      return goal === null ? null : yield* viewOf(goal);
    }),

    nudge,

    /** Take steps until something runs or a person has to act. */
    advance: Effect.gen(function* () {
      let more = true;

      for (let count = 0; more && count < STEPS; count += 1) more = yield* step;

      const goal = yield* current;

      if (goal?.state === "active")
        yield* more ? deps.later("changed", 0) : deps.later("look", LOOK_MS);
    }),

    /** A person writes or changes a goal, and may start it. */
    save: (id: GoalId | null, draft: GoalDraft, begin: boolean, author?: Author) =>
      Effect.gen(function* () {
        const before = id === null ? null : yield* read(id);
        const open = yield* current;

        if (id !== null && before === null) return refused("This goal no longer exists.");

        if (before !== null && (before.state === "done" || before.state === "stopped"))
          return refused("This goal has ended. Write a new one.");

        if (id === null && (open?.state === "active" || open?.state === "paused"))
          return refused("The project works on a goal already. Stop it first, or change it.");

        const goal =
          before === null
            ? Goals.create(GoalId.make(deps.newId()), yield* deps.projectId, draft, deps.now())
            : Goals.edited(before, draft);

        const starts = begin && goal.state !== "active";

        const saved = {
          ...(starts ? Goals.started(goal, author) : goal),
          updatedAt: deps.now(),
        };

        yield* kv.put(Goals.Stored, key(saved.id), saved);

        if (starts)
          yield* deps.say("The goal started.", `${key(saved.id)}:start:${saved.updatedAt}`);

        yield* nudge;

        if (starts && saved.merges !== undefined) yield* deps.mergesChanged;

        return { ok: true as const, goal: yield* viewOf(saved) };
      }),

    /** An agent proposes a goal, in place of an older proposal. A string is why not. */
    propose: (draft: GoalDraft) =>
      Effect.gen(function* () {
        const open = yield* current;

        if (open?.state === "active" || open?.state === "paused")
          return "the project has a goal already. Only the owner can change it, on its card";

        const goal = Goals.create(
          open?.state === "proposed" ? open.id : GoalId.make(deps.newId()),
          yield* deps.projectId,
          draft,
          deps.now(),
        );

        yield* kv.put(Goals.Stored, key(goal.id), goal);

        return null;
      }),

    act: (id: GoalId, action: GoalAction, author?: Author) =>
      Effect.gen(function* () {
        const goal = yield* change(id, (now) => {
          const open = now.state === "active" || now.state === "paused";

          switch (action) {
            case "pause":
              return now.state === "active" ? Goals.paused(now, null) : null;
            case "resume":
              return now.state === "paused" ? Goals.started(now, author) : null;
            case "stop":
              return open ? { ...now, state: "stopped", reason: null } : null;
            case "finish":
              return open ? { ...now, state: "done", reason: null } : null;
            case "dismiss":
              return open ? null : { ...now, dismissed: true };
            case "ask":
              return { ...now, merges: undefined };
          }
        });

        if (goal === null) return yield* current.pipe(Effect.flatMap(orNull(viewOf)));

        if (action === "finish") yield* emit(goal);

        if (action === "stop") {
          const working = (yield* deps.threads).filter(
            (thread) => goal.threadIds.includes(thread.id) && thread.state === "Working",
          );

          yield* Effect.forEach(working, (thread) => deps.stopThread(thread.id), {
            concurrency: 4,
            discard: true,
          });
        }

        yield* nudge;

        if (action === "resume" && goal.merges !== undefined) yield* deps.mergesChanged;

        return goal.dismissed ? null : yield* viewOf(goal);
      }),

    /** The planner cannot go on without the owner. A string is why this does not apply. */
    askOwner: (reason: string) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal?.state !== "active") return "no goal is active";

        yield* pause(goal.id, reason);

        return null;
      }),

    /** Whether an issue may join the goal now: its id, or a string that says why not. */
    joining: Effect.gen(function* () {
      const goal = yield* current;

      if (goal === null || (goal.state !== "active" && goal.state !== "paused"))
        return { ok: false as const, reason: "no goal is active" };

      const count = (yield* deps.issues).filter((issue) => issue.goalId === goal.id).length;

      return count >= Goals.GOAL_ISSUE_LIMIT
        ? { ok: false as const, reason: `a goal has at most ${Goals.GOAL_ISSUE_LIMIT} issues` }
        : { ok: true as const, id: goal.id };
    }),

    /** Start an issue of the goal again, in a new thread, when there is room. False: not its issue. */
    again: (issue: Issue) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal === null || issue.goalId !== goal.id || issue.state === "closed") return false;

        if (issue.threadId !== null)
          yield* change(goal.id, (now) => ({
            ...now,
            again: [...new Set([...now.again, issue.id])],
          }));

        yield* nudge;

        return true;
      }),

    /** The checker's results. A string is why they are not taken. */
    submit: (threadId: string, verdicts: ReadonlyArray<Goals.Verdict>) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal === null || goal.check?.threadId !== threadId)
          return "This thread does not check a goal now.";

        const problem = Goals.verdictProblem(goal, verdicts);

        if (problem !== null) return problem;

        const saved = yield* change(goal.id, (now) =>
          now.state === "active" || now.state === "paused" ? Goals.judged(now, verdicts) : null,
        );

        if (saved !== null && saved.state !== goal.state) yield* announce(saved);

        yield* nudge;

        return null;
      }),

    /** A run ended somewhere in the project: count its cost, and look at what comes next. */
    runEnded: (
      run: Pick<Run, "id" | "threadId" | "threadKind" | "outcome" | "error" | "costUsd">,
    ) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal === null || goal.state === "proposed") return;

        const planned = run.id.startsWith(`${key(goal.id)}:`) && run.threadKind === "orchestrator";
        const own = goal.threadIds.includes(run.threadId);
        const reviewed = planned || own ? null : yield* deps.reviewedBy(run.threadId);
        const review = reviewed !== null && goal.threadIds.includes(reviewed);

        if (!planned && !own && !review) return;

        yield* change(goal.id, (now) => ({
          ...now,
          otherUsd: now.otherUsd + (own ? 0 : run.costUsd),
          ended: own ? { ...now.ended, [run.threadId]: run.id } : now.ended,
          planning: now.planning?.requestId === run.id ? null : now.planning,
        }));

        if (planned && run.outcome !== "completed")
          yield* pause(
            goal.id,
            `The planning stopped${run.error === null ? "" : `: ${run.error}`}.`,
          );

        yield* nudge;
      }),

    /** Whether a goal that is not finished plans the work of this thread. */
    holds: (threadId: ThreadId) =>
      Effect.map(
        current,
        (goal) =>
          goal !== null &&
          (goal.state === "active" || goal.state === "paused") &&
          goal.threadIds.includes(threadId),
      ),

    /**
     * What lets a change of this thread merge without a question: a person allowed it for the
     * goal, and the goal is active. "ask": they can still allow it. Null: it is no work of an
     * active goal.
     */
    mergesOf: (threadId: ThreadId) =>
      Effect.map(current, (goal) =>
        goal?.state === "active" && goal.threadIds.includes(threadId)
          ? (goal.merges ?? ("ask" as const))
          : null,
      ),

    /** A person allows the merges of the goal that this thread works for, until it ends. */
    allowMerges: (threadId: ThreadId, by: Author | null) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal === null || !goal.threadIds.includes(threadId)) return;

        // For a paused goal it counts from when it goes on.
        const saved = yield* change(goal.id, (now) =>
          now.state === "active" || now.state === "paused"
            ? { ...now, merges: { by, at: deps.now() } }
            : null,
        );

        if (saved !== null) yield* deps.mergesChanged;
      }),

    /** A thread is deleted: what it spent still counts. */
    threadGone: (thread: ThreadSummary) =>
      Effect.gen(function* () {
        const goal = yield* current;

        if (goal === null || !goal.threadIds.includes(thread.id)) return;

        yield* change(goal.id, (now) => ({
          ...now,
          otherUsd: now.otherUsd + (thread.spend?.costUsd ?? 0),
          threadIds: now.threadIds.filter((id) => id !== thread.id),
        }));
        yield* nudge;
      }),
  };
};

const orNull =
  (view: (goal: Goals.Stored) => Effect.Effect<Goal, never, RuntimeContext>) =>
  (goal: Goals.Stored | null) =>
    goal === null ? Effect.succeed(null) : view(goal);
