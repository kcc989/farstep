import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as AutoFix from "./AutoFix.ts";
import * as GitHubHost from "./GitHubHost.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const HEAD = "a".repeat(40);

interface Setup {
  /** GitHub's answer to the merge. */
  readonly merge: number;
  /** GitHub's answer to "merge it later"; null when it agrees. */
  readonly later?: string;
  readonly head?: string;
}

const mergeWith = ({ merge, later, head = HEAD }: Setup) => {
  const asked: Array<string> = [];

  const host = GitHubHost.make((method, path) => {
    asked.push(`${method} ${path}`);

    if (path.endsWith("/merge"))
      return Effect.succeed({ status: merge, text: `{"message":"Checks are not done"}` });

    if (path === "/graphql")
      return Effect.succeed({
        status: 200,
        text: JSON.stringify(later === undefined ? {} : { errors: [{ message: later }] }),
      });

    if (path.endsWith("/pulls/7"))
      return Effect.succeed({
        status: 200,
        text: JSON.stringify({
          number: 7,
          node_id: "PR_7",
          title: "Add search",
          body: null,
          state: "open",
          merged: false,
          html_url: "https://github.com/acme/app/pull/7",
          user: null,
          head: { sha: head, ref: "farstep/add search", repo: { full_name: "acme/app" } },
          base: { ref: "main" },
        }),
      });

    return Effect.succeed({ status: 404, text: `{"message":"Not Found"}` });
  });

  const done = Effect.runPromise(
    host.pull("acme/app", 7).pipe(
      Effect.flatMap((pull) => host.merge(pull, "auto", HEAD)),
      Effect.provideService(RuntimeContext, testContext),
    ),
  );

  return { asked, done };
};

it("merges and removes the branch", async () => {
  const { asked, done } = mergeWith({ merge: 200 });

  expect(await done).toBe("merged");
  expect(asked.at(-1)).toBe("DELETE /repos/acme/app/git/refs/heads/farstep/add%20search");
});

it("does not merge later a commit that nobody approved", async () => {
  const { asked, done } = mergeWith({ merge: 409, head: "b".repeat(40) });

  await expect(done).rejects.toThrow("Checks are not done");
  expect(asked).not.toContain("POST /graphql");
});

it("gives the comments of a review the time when it was sent, and none twice after an update", async () => {
  const user = { login: "casey", type: "User" };
  const by = { user, author_association: "MEMBER" };
  const line = { ...by, body: "rename this", path: "a.ts", created_at: "2026-12-20T10:00:00Z" };

  const reviews = Array.from({ length: 101 }, (_, id) => ({
    ...by,
    id,
    body: "",
    state: "COMMENTED",
    submitted_at: id === 100 ? "2026-12-20T10:30:00Z" : "2026-12-20T09:00:00Z",
  }));

  const host = GitHubHost.make((_method, path) => {
    const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? "1");

    const rows = path.includes("/reviews")
      ? reviews.slice((page - 1) * 100, page * 100)
      : path.includes("/pulls/7/comments")
        ? [
            { ...line, pull_request_review_id: 100 },
            // Its review ended after the reviews were read: the next look has both.
            { ...line, body: "too early", pull_request_review_id: 101 },
          ]
        : [];

    return Effect.succeed({ status: 200, text: JSON.stringify(rows) });
  });

  // Another comment was handled between the draft and the end of the review.
  const since = "2026-12-20T10:10:00Z";

  const remarks = await Effect.runPromise(
    host.remarks("acme/app", 7, since).pipe(Effect.provideService(RuntimeContext, testContext)),
  );

  const look = (seen: AutoFix.Seen) =>
    AutoFix.decide({ pull: { state: "open", head: HEAD }, checks: [], remarks }, seen, "url");

  const now = { since, failedSha: null, rounds: 0, bySent: true };
  const first = look(now);

  if (!AutoFix.Decision.$is("Fix")(first)) throw new Error("expected a fix");

  expect(first.seen.since).toBe("2026-12-20T10:30:00Z");
  expect(first.prompt).toContain("rename this");
  expect(first.prompt).not.toContain("too early");

  const isWait = AutoFix.Decision.$is("Wait");

  expect(isWait(look(first.seen))).toBe(true);

  // An older version handled it, and kept the time of the draft.
  const updated = look({ since: line.created_at, failedSha: null, rounds: 0 });

  expect(isWait(updated) && updated.seen).toMatchObject({ since: first.seen.since, bySent: true });
});
