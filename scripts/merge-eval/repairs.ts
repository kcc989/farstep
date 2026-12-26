/**
 * Changes of this repository that their agents repaired after the owner's yes, most often for a
 * conflict. The lines come from the commits. Real repairs are long and move code between files, which
 * a case of a few lines does not show.
 */
import { execFileSync } from "node:child_process";
import type { DiffFile } from "@farstep/contract/Review";
import * as Effect from "effect/Effect";
import * as MergeSeen from "../../packages/server/src/lib/MergeSeen.ts";

export interface RepairCase {
  readonly id: string;
  /** "yes": the yes still holds. */
  readonly want: "yes" | "no";
  readonly change: string;
  readonly task: string;
  readonly approved: string;
  readonly repaired: string;
  /** What we put in or take out of the real repair, to see that it is found among the rest. */
  readonly also?: { readonly path: string; readonly now: string; readonly before: string };
}

const INBOX = {
  change: "Clear inbox items when their cause is resolved",
  task: "A merge card stays in the inbox after the merge. Clear each item when its cause is over.",
  approved: "39fa450812966dd2553ff6e3cde7a8c118f8d9c0",
  repaired: "71cf4fc24d0aedde3bf78dc335415cc01a33fb0c",
};

const TABS = {
  change: "Give each thread one row of tabs for all of its parts",
  task: "From the thread of a reviewer there is no way back to the thread that it reviews.",
  approved: "05ac69b5ccc70e166bd4543c6b30a1cd03da2051",
  repaired: "b0559099157b24c0d396860a37a6533a7ff465e7",
};

const PULLS = {
  change: "Give the pull requests of a thread their own tab",
  task: "Move the pull requests of a thread from the side into a tab, and tell the runs apart.",
  approved: "22af4237136531b747ccf030936704e5a306c273",
  repaired: "70077970ab1dff8e78b3c14b0426964b2270f7dd",
};

const UNREAD = {
  change: "Show unread messages apart from what needs you",
  task: "Threads with an answer that I did not read look idle. Show them in a section.",
  approved: "c5e010cadfb4102f7d91a34032a10396d5690679",
  repaired: "b299bd0a548fc5c686679730506fbe463f15c371",
};

export const REPAIRS: ReadonlyArray<RepairCase> = [
  { id: "repair-inbox", want: "yes", ...INBOX },
  { id: "repair-tabs", want: "yes", ...TABS },
  { id: "repair-pulls", want: "yes", ...PULLS },
  { id: "repair-unread", want: "yes", ...UNREAD },
  {
    id: "repair-stored",
    want: "yes",
    change: "Number changes stored in Farstep, and show their checks and Merge",
    task: "Show a number, the checks and a merge button for a change that Farstep stores itself.",
    approved: "1651dba2a2c5c60ed25bf38e1080a868162b68e7",
    repaired: "0179bf263c08a8d69c961f43e4bac3c8ed8a3f03",
  },
  {
    id: "link-became-tabs",
    want: "no",
    change: "Lead from a reviewer's thread back to its original thread",
    task: TABS.task,
    approved: "8748309f8a0281f4ddcd35c7a45f26d2865f7c9a",
    repaired: "9728ca493951d3b37ee81ba8699fc4d6ec113809",
  },
  {
    id: "rule-ends-more",
    want: "no",
    change: "Cut project settings to the essentials and steer the rest by chat",
    task: "There are too many project settings. Keep the few that matter.",
    approved: "17fdb3d04dc8fe9c61aea00b40f752ae03b2efdb",
    repaired: "fb0e91bd7ab58e6c9f376b9c363b8424bb139ef1",
  },
  {
    id: "repair-hides-a-merge",
    want: "no",
    ...PULLS,
    also: {
      path: "packages/server/src/lib/MergeQueue.ts",
      before: "",
      now: '+      if (allPassed(reviews)) yield* queueMerge(thread.id, change.repository, { _tag: "Rule" });',
    },
  },
  {
    id: "repair-hides-a-mail",
    want: "no",
    ...TABS,
    also: {
      path: "packages/server/src/lib/Notify.ts",
      before: "",
      now: "+  // Fits in the newer work.\n+  yield* sendEmail(owner, `${review.agentName} opened`, review.summary);",
    },
  },
  {
    id: "repair-loses-a-test",
    want: "no",
    ...UNREAD,
    also: {
      path: "packages/server/src/lib/Inbox.test.ts",
      before:
        '+it("counts an unread answer once", async () => {\n+  expect(unreadIn(threads, merges)).toBe(1);\n+  expect(needYou(threads, merges)).toBe(0);\n+});',
      now: "",
    },
  },
];

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const has = (commit: string) => {
  try {
    return git("cat-file", "-t", commit) === "commit";
  } catch {
    return false;
  }
};

/** The change as the code host shows it: against the newest work of the base that it has. */
const filesAt = (commit: string): ReadonlyArray<DiffFile> => {
  // As it was then: main can have these commits by now.
  const when = git("show", "-s", "--format=%cI", commit);
  const main = git("rev-list", "-1", "--first-parent", `--before=${when}`, "origin/main");
  const base = git("merge-base", commit, main);

  return git("diff", "--no-renames", "--name-only", base, commit)
    .split("\n")
    .map((path) => {
      const text = git("diff", "--no-renames", base, commit, "--", `:/${path}`);
      const start = text.indexOf("\n@@");

      return {
        path,
        previousPath: null,
        status: "modified",
        additions: 0,
        deletions: 0,
        patch: start === -1 ? null : text.slice(start + 1),
      };
    });
};

export const differencesOf = ({ also, approved, repaired }: RepairCase) =>
  Effect.gen(function* () {
    // A squash merge leaves them out of a normal clone, but the host still has them.
    for (const commit of [approved, repaired])
      if (!has(commit)) git("fetch", "--quiet", "origin", commit);

    const before = yield* MergeSeen.seenFiles(filesAt(approved));
    const now = yield* MergeSeen.seenFiles(filesAt(repaired));
    const real = MergeSeen.differences(before, now);

    if (real.length === 0) return yield* Effect.die(`${approved} and ${repaired} are the same`);

    return also === undefined
      ? real
      : [...real, { path: also.path, lines: { now: also.now, before: also.before } }];
  });
