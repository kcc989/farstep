import { changesOf, type ThreadChange, type ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Kv from "./Kv.ts";
import { type After, MergeResult, Ticket } from "./MergeQueue.ts";

/**
 * How a thread merges one change for the project's merge queue. A ticket names the change and
 * its commit. Each `look` is one job of the thread, a minute apart: bring the change up to date
 * with its base, wait for the checks of exactly that commit, ask the project once more, merge
 * that commit, and say how it ended. The ticket stays until the project knows the end.
 *
 * A `direct` ticket, which a yes or a grant of a person allowed, merges as soon as the checks of its commit
 * passed. It gets newer work of the base only when it does not merge without: each update
 * runs all checks again, and in a busy repository the base moves on before they end.
 */

const Held = Schema.Struct({
  ticket: Ticket,
  at: Schema.Number,
  /** The change was brought up to date once. */
  followed: Schema.Boolean,
  /** Newer work of the base came in this many times. */
  updates: Schema.Number,
  /** The last push of the change, by this ticket or by the thread before it. */
  pushedAt: Schema.Number,
  /** Times in a row that the host did not take the merge. */
  refusals: Schema.Number,
  /** It is in the base: only the end is not told yet. */
  merged: Schema.NullOr(Schema.Struct({ commit: Schema.NullOr(Schema.String) })),
});

type Held = typeof Held.Type;

const TICKET = "merge-ticket";

/** After this, a person looks at it. */
const GIVE_UP_MS = 2 * 60 * 60_000;

/** Checks take a moment to show up after a push. Later than this, there are none. */
export const NO_CHECKS_MS = 2 * 60_000;

/** How long until the next look: most checks end soon after the push, and some take an hour. */
const SOON_MS = 15_000;
const LATER_MS = 60_000;
const SOON_FOR_MS = 10 * 60_000;

/** A base that moves all the time would keep the change waiting for ever. */
const MAX_UPDATES = 3;

/** About a minute: a host refuses for a moment while it works out if the change can merge. */
const MAX_REFUSALS = 5;

/** A host also refuses for a moment when another merge moved the base. */
const RETRY_MS = 3_000;

/** So many refusals are not for a moment: the newest base can be what is missing. */
const FOLLOW_AFTER = 2;

/** What became of the change when the newest base was merged into it. */
export type Followed =
  | { readonly state: "current" }
  | { readonly state: "updated"; readonly head: string }
  | { readonly state: "conflict"; readonly base: string }
  /** The branch has other commits than the ticket's. */
  | { readonly state: "moved" }
  /** It did not work this time, such as a workspace that did not start. */
  | { readonly state: "later" }
  | { readonly state: "failed"; readonly reason: string };

/** One try to merge. */
export type Merging =
  | { readonly state: "merged"; readonly commit: string | null }
  | { readonly state: "conflict"; readonly base: string }
  | { readonly state: "moved" }
  /** The base got newer work at the same moment, or the host merges it itself: look again. */
  | { readonly state: "waiting" }
  | { readonly state: "refused"; readonly reason: string };

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "remove">;
  readonly now: () => number;
  /** The thread, and whether a turn runs or a message waits. */
  readonly thread: Effect.Effect<
    { readonly summary: ThreadSummary; readonly busy: boolean },
    never,
    RuntimeContext
  >;
  /** Merge the newest base into the change and push it. The thread's change shows the result. */
  readonly follow: (change: ThreadChange) => Effect.Effect<Followed, never, RuntimeContext>;
  /** The checks of a commit. Null: they could not be read now. */
  readonly checks: (
    change: ThreadChange,
    commit: string,
  ) => Effect.Effect<After | null, never, RuntimeContext>;
  /**
   * The project's word. Null: go on. A string is why not; undefined: no answer. `last`: the merge
   * goes to the host after this yes.
   */
  readonly mayMerge: (
    ticket: Ticket,
    last: boolean,
  ) => Effect.Effect<string | null | undefined, never, RuntimeContext>;
  readonly merge: (
    change: ThreadChange,
    ticket: Ticket,
  ) => Effect.Effect<Merging, never, RuntimeContext>;
  /**
   * The host must not merge it by itself later: `merge` can have asked for that when the ticket is
   * `asIs`. A string is why the host still can.
   */
  readonly notLater: (ticket: Ticket) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Tell the project how it ended. False: it did not take it. */
  readonly ended: (
    ticket: Ticket,
    head: string,
    result: MergeResult,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  /** Show the thread as merging, or as it was before. */
  readonly showLanding: (on: boolean) => Effect.Effect<void, never, RuntimeContext>;
  /** The change is in: mark it, and close the thread when that was all. */
  readonly finish: (
    change: ThreadChange,
    ticket: Ticket,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Show the owner why it did not merge. */
  readonly refused: (reason: string) => Effect.Effect<void, never, RuntimeContext>;
  /** Look again after this time. */
  readonly later: (afterMs: number) => Effect.Effect<void, never, RuntimeContext>;
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const AGAIN = "again" as const;

export const make = (deps: Deps) => {
  const { kv } = deps;

  const held = kv.get(Held, TICKET).pipe(Effect.map(Option.getOrNull));
  const save = (next: Held) => kv.put(Held, TICKET, next);

  /**
   * Whether nothing came between while the look waited for something: the same ticket, no turn,
   * and the owner did not resolve the thread.
   */
  const stands = (id: string) =>
    Effect.gen(function* () {
      const now = yield* held;
      const { summary, busy } = yield* deps.thread;

      return now?.ticket.id === id && !busy && summary.state === "Landing";
    });

  const end = (now: Held, head: string, result: MergeResult) =>
    Effect.gen(function* () {
      // Every end that comes here is one with no merge.
      const stillLater = now.ticket.asIs === true ? yield* deps.notLater(now.ticket) : null;

      if (!(yield* deps.ended(now.ticket, head, result))) return AGAIN;

      if ((yield* held)?.ticket.id !== now.ticket.id) return result;

      // First the state, then the ticket: a thread that shows a merge always has a reason to.
      const { summary, busy } = yield* deps.thread;

      if (summary.state === "Landing" && !busy) yield* deps.showLanding(false);

      yield* kv.remove(TICKET);

      const reasons = [
        ...(MergeResult.guards.Refused(result) ? [result.reason] : []),
        ...(stillLater === null ? [] : [stillLater]),
      ];

      if (reasons.length > 0) yield* deps.refused(reasons.join(" "));

      return result;
    });

  /** The next step. "again": look again after a wait. */
  const step = (now: Held): Effect.Effect<typeof AGAIN | MergeResult, never, RuntimeContext> =>
    Effect.gen(function* () {
      const { ticket } = now;
      const { summary, busy } = yield* deps.thread;

      const change = changesOf(summary).find((item) =>
        sameRepo(item.repository, ticket.repository),
      );

      const head = change?.head ?? ticket.head;

      if (now.merged !== null) {
        if (!(yield* deps.ended(ticket, ticket.head, MergeResult.cases.Merged.make(now.merged))))
          return AGAIN;

        yield* kv.remove(TICKET);

        if (change !== undefined) yield* deps.finish(change, ticket);

        return MergeResult.cases.Merged.make(now.merged);
      }

      if (summary.state === "Resolved" || change === undefined || change.state !== "open")
        return yield* end(now, head, MergeResult.cases.Stopped.make({}));

      if (busy || summary.state !== "Landing")
        return yield* end(now, head, MergeResult.cases.Busy.make({}));

      if (change.head !== ticket.head)
        return yield* end(now, head, MergeResult.cases.Moved.make({}));

      if (deps.now() - now.at > GIVE_UP_MS)
        return yield* end(
          now,
          head,
          MergeResult.cases.Refused.make({
            reason: "The change did not merge within two hours: its checks did not end.",
          }),
        );

      // It can be out of the queue, or the grant can be over: then no more work goes into it.
      const wanted = yield* deps.mayMerge(ticket, false);

      if (wanted === undefined) return AGAIN;

      if (wanted !== null) return yield* end(now, head, MergeResult.cases.Stopped.make({}));

      const follow = Effect.gen(function* () {
        const found = yield* deps.follow(change);

        switch (found.state) {
          case "current":
            return null;
          case "later":
            return AGAIN;
          case "updated":
            // The commit is another one, and the work in it is the same: the ticket goes with it.
            if ((yield* held)?.ticket.id === ticket.id)
              yield* save({
                ...now,
                ticket: { ...ticket, head: found.head },
                followed: true,
                updates: now.updates + 1,
                refusals: 0,
                pushedAt: deps.now(),
              });

            return AGAIN;
          case "conflict":
            return yield* end(now, head, MergeResult.cases.Conflict.make({ base: found.base }));
          case "moved":
            return yield* end(now, head, MergeResult.cases.Moved.make({}));
          case "failed":
            return yield* end(now, head, MergeResult.cases.Refused.make({ reason: found.reason }));
        }
      });

      const isDirect = ticket.direct === true;

      if (!now.followed && ticket.asIs !== true && !isDirect) {
        const ended = yield* follow;

        if (ended !== null) return ended;

        if (!(yield* stands(ticket.id))) return yield* step(now);

        yield* save({ ...now, followed: true });
      }

      const checks =
        ticket.asIs === true
          ? { state: "success" as const, text: "" }
          : yield* deps.checks(change, ticket.head);

      if (checks === null || checks.state === "pending") return AGAIN;

      // Newer work of the base can have the fix.
      if (checks.state === "failure" && isDirect && !now.followed) {
        const ended = yield* follow;

        if (ended !== null) return ended;
      }

      if (checks.state === "failure")
        return yield* end(now, head, MergeResult.cases.ChecksFailed.make({ text: checks.text }));

      if (checks.state === "none") {
        // A push to a repository stored in Farstep has its checks at once.
        if (change.url !== null && deps.now() - now.pushedAt < NO_CHECKS_MS) return AGAIN;

        if (ticket.needsChecks) return yield* end(now, head, MergeResult.cases.NoChecks.make({}));
      }

      // The checks took a while. What merges is what they tested, on the newest base.
      if (now.followed && ticket.asIs !== true && !isDirect && now.updates < MAX_UPDATES) {
        const ended = yield* follow;

        if (ended !== null) return ended;
      }

      const last = yield* deps.mayMerge(ticket, true);

      if (last === undefined) return AGAIN;

      if (last !== null) return yield* end(now, head, MergeResult.cases.Stopped.make({}));

      if (!(yield* stands(ticket.id))) return AGAIN;

      const merging = yield* deps.merge(change, ticket);

      switch (merging.state) {
        case "merged": {
          const done: Held = { ...now, merged: { commit: merging.commit } };

          yield* save(done);

          return yield* step(done);
        }

        case "waiting":
          return AGAIN;
        case "conflict":
          return yield* end(now, head, MergeResult.cases.Conflict.make({ base: merging.base }));
        case "moved":
          return yield* end(now, head, MergeResult.cases.Moved.make({}));
        case "refused": {
          const refusals = now.refusals + 1;

          if (refusals >= MAX_REFUSALS)
            return yield* end(
              now,
              head,
              MergeResult.cases.Refused.make({ reason: merging.reason }),
            );

          // A host refuses for a moment while it works out if the change can merge.
          yield* save({ ...now, followed: now.followed || !isDirect, refusals });

          // It conflicts with the base, or the host wants the newest base in it.
          if (
            isDirect &&
            ticket.asIs !== true &&
            refusals >= FOLLOW_AFTER &&
            now.updates < MAX_UPDATES
          )
            return (yield* follow) ?? AGAIN;

          return AGAIN;
        }
      }
    });

  return {
    /** False: a turn runs, or the thread merges already. */
    take: (ticket: Ticket) =>
      Effect.gen(function* () {
        const { summary, busy } = yield* deps.thread;

        if (busy || summary.kind !== "worker" || summary.state === "Landing") return false;

        if (summary.state === "Resolved" || (yield* held) !== null) return false;

        yield* save({
          ticket,
          at: deps.now(),
          followed: false,
          updates: 0,
          // A thread at rest pushed before it came to rest.
          pushedAt: summary.updatedAt,
          refusals: 0,
          merged: null,
        });
        yield* deps.showLanding(true);
        yield* deps.later(0);

        return true;
      }),

    /** Something changed about the ticket: look at it now. */
    lookNow: Effect.flatMap(held, (now) => (now === null ? Effect.void : deps.later(0))),

    /** One job. False: there is no ticket. */
    look: Effect.gen(function* () {
      const now = yield* held;

      if (now === null) return false;

      if ((yield* step(now)) !== AGAIN) return true;

      const still = yield* held;

      if (still?.ticket.id === now.ticket.id) {
        const waited = deps.now() - Math.max(still.at, still.pushedAt);

        const isFirstRefusal = now.refusals === 0 && still.refusals === 1;

        yield* deps.later(isFirstRefusal ? RETRY_MS : waited < SOON_FOR_MS ? SOON_MS : LATER_MS);
      }

      return true;
    }),
  };
};
