import { describe, expect, it } from "vitest";
import { decide, Decision, fresh, MARKER, MAX_CI_ROUNDS, type Input } from "./AutoFix.ts";

const tagOf = Decision.$match({
  Stop: () => "Stop",
  Wait: () => "Wait",
  GiveUp: () => "GiveUp",
  Fix: () => "Fix",
});

const isFix = Decision.$is("Fix");

const URL = "https://github.com/acme/app/pull/7";
const seen = fresh(Date.parse("2026-12-20T10:00:00Z"));

const run = (conclusion: string | null) => ({
  name: "ci",
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  html_url: null,
  output: { title: null, summary: null },
});

const input = (patch: Partial<Input> = {}): Input => ({
  pull: { state: "open", merged: false, head: { sha: "abc1234" } },
  runs: [run("success")],
  reviewComments: [],
  issueComments: [],
  reviews: [],
  ...patch,
});

const person = { login: "casey", type: "User" };

describe("AutoFix.decide", () => {
  it("fixes a failed run once per commit and gives up after the limit", () => {
    const first = decide(input({ runs: [run("failure")] }), seen, URL);

    expect(tagOf(first)).toBe("Fix");

    if (!isFix(first)) return;

    expect(tagOf(decide(input({ runs: [run("failure")] }), first.seen, URL))).toBe("Wait");
    expect(tagOf(decide(input({ runs: [run(null)] }), seen, URL))).toBe("Wait");
    expect(
      tagOf(decide(input({ runs: [run("failure")] }), { ...seen, rounds: MAX_CI_ROUNDS }, URL)),
    ).toBe("GiveUp");
  });

  it("takes new comments from people, not its own or old ones", () => {
    const decision = decide(
      input({
        reviewComments: [
          {
            user: person,
            body: "rename this",
            path: "a.ts",
            line: 3,
            created_at: "2026-12-20T11:00:00Z",
          },
          {
            user: person,
            body: `done ${MARKER}`,
            path: "a.ts",
            line: 3,
            created_at: "2026-12-20T11:01:00Z",
          },
        ],
        issueComments: [
          {
            user: { login: "deploy", type: "Bot" },
            body: "preview",
            created_at: "2026-12-20T11:02:00Z",
          },
          { user: person, body: "stale remark", created_at: "2026-12-20T09:00:00Z" },
        ],
      }),
      seen,
      URL,
    );

    if (!isFix(decision)) throw new Error("expected a fix");

    expect(decision.prompt).toContain("rename this");
    expect(decision.prompt).not.toContain("preview");
    expect(decision.prompt).not.toContain("stale remark");
    expect(decision.seen.since).toBe("2026-12-20T11:00:00Z");
  });

  it("stops when the pull request merges", () => {
    const pull = { state: "closed", merged: true, head: { sha: "x" } };

    expect(decide(input({ pull }), seen, URL)).toEqual(Decision.Stop({ reason: "merged" }));
  });
});
