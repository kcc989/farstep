import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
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

it("leaves the merge to GitHub when the checks still run", async () => {
  expect(await mergeWith({ merge: 405 }).done).toBe("waiting");
});

it("says why GitHub refused", async () => {
  await expect(mergeWith({ merge: 405, later: "Auto merge is off" }).done).rejects.toThrow(
    /Checks are not done.*Auto merge is off/,
  );
});

it("does not merge later a commit that nobody approved", async () => {
  const { asked, done } = mergeWith({ merge: 409, head: "b".repeat(40) });

  await expect(done).rejects.toThrow("Checks are not done");
  expect(asked).not.toContain("POST /graphql");
});

it("finds the pull requests of a branch that ended", async () => {
  const row = (number: number, merged: string | null) => ({
    html_url: `https://github.com/acme/app/pull/${number}`,
    merged_at: merged,
    head: { sha: HEAD },
    base: { ref: "main" },
  });

  const host = GitHubHost.make((method, path) =>
    Effect.succeed(
      method === "GET" && path.includes("state=closed&head=acme%3Afarstep%2Fsearch&")
        ? { status: 200, text: JSON.stringify([row(3, "2026-12-24T10:00:00Z"), row(5, null)]) }
        : { status: 404, text: "{}" },
    ),
  );

  const found = await Effect.runPromise(
    host
      .ended("acme/app", "farstep/search")
      .pipe(Effect.provideService(RuntimeContext, testContext)),
  );

  expect(found).toMatchObject([
    { url: "https://github.com/acme/app/pull/3", state: "merged", head: HEAD, base: "main" },
    { url: "https://github.com/acme/app/pull/5", state: "closed" },
  ]);
});
