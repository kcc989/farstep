import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { type ThreadSummary, withChanges } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { type After, MergeResult } from "./MergeQueue.ts";
import { type Deps, type Followed, make, type Merging, NO_CHECKS_MS } from "./MergeTicket.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const threadAt = (
  head: string,
  state: ThreadSummary["state"],
  url: string | null = null,
): ThreadSummary =>
  withChanges(
    {
      id: ThreadId.make("thr_a"),
      projectId: ProjectId.make("prj_a"),
      kind: "worker",
      title: "Add x",
      state,
      waitingReason: null,
      reauthUrl: null,
      branch: "farstep/x",
      prUrl: null,
      model: null,
      report: null,
      updatedAt: 1,
    },
    [
      {
        repository: "notes",
        branch: "farstep/x",
        base: "main",
        head,
        commits: 1,
        files: 1,
        insertions: 1,
        deletions: 0,
        state: "open",
        url,
      },
    ],
  );

const TICKET = { id: "t1", repository: "notes", head: "a1", needsChecks: true };

interface World {
  now: number;
  thread: ThreadSummary;
  busy: boolean;
  follow: Array<Followed>;
  checks: After | null;
  may: string | null | undefined;
  merge: Merging;
  told: boolean;
  /** Why the host still merges it by itself, when it does not stop. */
  stays: string | null;
}

const nameOf = MergeResult.match({
  Merged: () => "Merged",
  Conflict: () => "Conflict",
  ChecksFailed: () => "ChecksFailed",
  NoChecks: () => "NoChecks",
  Moved: () => "Moved",
  Busy: () => "Busy",
  Stopped: () => "Stopped",
  Refused: () => "Refused",
});

/** A thread with an open change at `a1`. The test changes what each step of the merge finds. */
const setup = () => {
  const stored = new Map<string, unknown>();
  const merged: Array<string> = [];
  const ended: Array<string> = [];
  const refused: Array<string> = [];
  let hostWaits = false;

  const world: World = {
    now: 1_000_000,
    thread: threadAt("a1", "ReadyForReview"),
    busy: false,
    follow: [],
    checks: { state: "success", text: "" },
    may: null,
    merge: { state: "merged", commit: "m1" },
    told: true,
    stays: null,
  };

  const deps: Deps = {
    kv: {
      get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
        // SAFETY: each key is read with the schema that wrote it.
        Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
      put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
      remove: (key) => Effect.sync(() => void stored.delete(key)),
    },
    now: () => world.now,
    thread: Effect.sync(() => ({ summary: world.thread, busy: world.busy })),
    follow: () =>
      Effect.sync(() => {
        const found = world.follow.shift() ?? { state: "current" as const };

        if (found.state === "updated") world.thread = threadAt(found.head, "Landing");

        return found;
      }),
    checks: () => Effect.sync(() => world.checks),
    mayMerge: () => Effect.sync(() => world.may),
    merge: (_change, { head }) =>
      Effect.sync(() => {
        if (world.merge.state === "merged") merged.push(head);

        hostWaits = world.merge.state === "waiting";

        return world.merge;
      }),
    notLater: () =>
      Effect.sync(() => {
        if (world.stays === null) hostWaits = false;

        return world.stays;
      }),
    ended: (_ticket, _head, result) =>
      Effect.sync(() => {
        if (world.told) ended.push(nameOf(result));

        return world.told;
      }),
    showLanding: (on) =>
      Effect.sync(() => {
        world.thread = { ...world.thread, state: on ? "Landing" : "ReadyForReview" };
      }),
    finish: () =>
      Effect.sync(() => {
        world.thread = { ...world.thread, state: "Resolved" };
      }),
    refused: (reason) =>
      Effect.sync(() => {
        refused.push(reason);
        world.thread = { ...world.thread, state: "WaitingOnYou" };
      }),
    later: () => Effect.void,
  };

  const queued = make(deps);

  return {
    world,
    merged,
    ended,
    refused,
    hostWaits: () => hostWaits,
    take: (asIs = false) => run(queued.take({ ...TICKET, asIs })),
    takeDirect: () => run(queued.take({ ...TICKET, needsChecks: false, direct: true })),
    look: () => run(queued.look),
  };
};

it("merges only the commit that its checks tested on the newest base", async () => {
  const { world, merged, ended, take, look } = setup();

  world.follow = [
    { state: "updated", head: "b2" },
    { state: "updated", head: "c3" },
  ];
  world.checks = { state: "pending", text: "" };

  expect(await take()).toBe(true);
  expect(await take()).toBe(false);
  await look();
  await look();
  expect(merged).toEqual([]);

  // The checks of b2 pass, and the base has newer work again.
  world.checks = { state: "success", text: "" };
  await look();
  expect(merged).toEqual([]);

  await look();
  expect({ merged, ended, state: world.thread.state }).toEqual({
    merged: ["c3"],
    ended: ["Merged"],
    state: "Resolved",
  });
});

it("does not merge when nothing allows it any more, or a turn came between", async () => {
  const stopped = setup();

  await stopped.take();
  stopped.world.may = "The grant is over.";
  await stopped.look();
  expect(stopped).toMatchObject({ merged: [], ended: ["Stopped"] });
  expect(stopped.world.thread.state).toBe("ReadyForReview");

  const busy = setup();

  await busy.take();
  busy.world.busy = true;
  busy.world.thread = threadAt("a1", "Working");
  await busy.look();
  expect(busy).toMatchObject({ merged: [], ended: ["Busy"] });
  expect(busy.world.thread.state).toBe("Working");

  // With no answer from the project it waits.
  const silent = setup();

  await silent.take();
  silent.world.may = undefined;
  await silent.look();
  expect(silent).toMatchObject({ merged: [], ended: [] });
});

it("says why a change does not merge", async () => {
  const failing = setup();

  await failing.take();
  failing.world.checks = { state: "failure", text: "- test failed" };
  await failing.look();
  expect(failing.ended).toEqual(["ChecksFailed"]);

  const bare = setup();

  // It pushed a moment ago: its checks can still show up.
  bare.world.thread = {
    ...threadAt("a1", "ReadyForReview", "https://github.com/a/notes/pull/1"),
    updatedAt: bare.world.now,
  };
  await bare.take();
  bare.world.checks = { state: "none", text: "" };
  await bare.look();
  expect(bare.ended).toEqual([]);
  bare.world.now += NO_CHECKS_MS;
  await bare.look();
  expect(bare).toMatchObject({ merged: [], ended: ["NoChecks"] });

  const refused = setup();

  await refused.take();
  refused.world.merge = { state: "refused", reason: "A review is missing." };

  for (let tries = 1; tries < 5; tries += 1) await refused.look();

  expect(refused.ended).toEqual([]);
  await refused.look();
  expect(refused.ended).toEqual(["Refused"]);
  expect(refused.world.thread.state).toBe("WaitingOnYou");
});

it("tells the end again until the project takes it, and merges once", async () => {
  const { world, merged, ended, take, look } = setup();

  await take();
  world.told = false;
  await look();
  await look();
  expect({ merged, ended }).toEqual({ merged: ["a1"], ended: [] });

  world.told = true;
  await look();
  expect({ merged, ended }).toEqual({ merged: ["a1"], ended: ["Merged"] });
});

it("merges what a person said yes to when its checks pass, without newer work of the base", async () => {
  const { world, merged, takeDirect, look } = setup();

  world.follow = [{ state: "updated", head: "b2" }];
  world.checks = { state: "pending", text: "" };
  await takeDirect();
  await look();
  expect(merged).toEqual([]);

  world.checks = { state: "success", text: "" };
  await look();
  expect(merged).toEqual(["a1"]);
});

it("ends the host's own later merge when the change leaves the queue", async () => {
  const out = setup();

  await out.take(true);
  out.world.merge = { state: "waiting" };
  await out.look();
  expect(out.hostWaits()).toBe(true);
  out.world.may = "It is not in the merge queue now.";
  await out.look();
  expect(out.hostWaits()).toBe(false);
  expect(out).toMatchObject({ ended: ["Stopped"], refused: [] });

  const stays = setup();

  await stays.take(true);
  stays.world.merge = { state: "waiting" };
  await stays.look();
  stays.world.stays = "GitHub can still merge it.";
  stays.world.busy = true;
  await stays.look();
  expect(stays).toMatchObject({ ended: ["Busy"], refused: ["GitHub can still merge it."] });
});
