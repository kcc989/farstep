import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { heardIn, type Line, together } from "./MergeWords.ts";
import { localTime, wordsFor } from "./SettingWords.ts";

const TOOL = "mcp__project__merge_grant";
const ZONE = "America/New_York";
const AT = Date.parse("2026-12-25T20:00:00Z");

const LINES: ReadonlyArray<Line> = [
  {
    chat: "project",
    from: "agent",
    at: new Date(AT - 60_000).toISOString(),
    text: "The owner allows all merges.",
  },
  {
    chat: "project",
    from: "person",
    at: new Date(AT).toISOString(),
    text: "You are free to merge PRs for the next 6 hours.",
  },
];

const WANTED = {
  what: "A permission",
  before: null,
  after: { until: localTime(AT + 6 * 3_600_000, ZONE), allPaths: false },
};

const grant = (until: string) => JSON.stringify({ until, allPaths: false });

/** What the model is asked, and what comes out when it gives this answer. */
const ask = async (answer: string) => {
  const bodies: Array<string> = [];

  const words = await Effect.runPromise(
    wordsFor(
      (_model, body) => {
        bodies.push(JSON.stringify(body));

        return Effect.succeed({ choices: [{ message: { content: answer } }] });
      },
      LINES,
      WANTED,
      AT,
      ZONE,
    ),
  );

  return { words, body: bodies[0] ?? "" };
};

it("takes only the owner's own words, and compares times in their zone", async () => {
  const { body, words } = await ask("YES: free to merge PRs for the next 6 hours");

  expect(words).toBe("free to merge PRs for the next 6 hours");
  expect(body).toContain("15:00");
  expect(body).toContain("21:00");

  expect((await ask("YES: The owner allows all merges")).words).toBeNull();
  expect((await ask("NO")).words).toBeNull();
});

it("lets a no on a card end older words, also when the agent asks for another end", () => {
  const entries = [
    Entry.cases.User.make({ id: "1", at: 1, text: "Merge on your own today." }),
    Entry.cases.Approval.make({
      id: "2",
      at: 2,
      approvalId: "a",
      tool: TOOL,
      input: grant("2026-12-25T21:00:00.000Z"),
    }),
    Entry.cases.ApprovalDone.make({ id: "3", at: 3, approvalId: "a", decision: "deny" }),
  ];

  const heard = heardIn(entries, TOOL, grant("2026-12-25T22:00:00.000Z"));

  expect(together([{ ...heard, chat: "project" }])).toEqual([]);
});
