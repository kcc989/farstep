import type { DiffFile } from "@farstep/contract/Review";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { type Compared, differences, parse, seenFiles, substantial } from "./MergeSeen.ts";

const file = (path: string, patch: string | null): DiffFile => ({
  path,
  previousPath: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch,
});

const between = async (before: ReadonlyArray<DiffFile>, now: ReadonlyArray<DiffFile>) =>
  differences(await Effect.runPromise(seenFiles(before)), await Effect.runPromise(seenFiles(now)));

it("sees only the lines of the change, not the ones around it", async () => {
  const before = file("a.ts", "@@ -1,2 +1,2 @@\n old\n-x\n+y");

  expect(await between([before], [file("a.ts", "@@ -9,2 +9,2 @@\n new\n-x\n+y")])).toEqual([]);
  expect(
    await between(
      [before, file("b.ts", "+gone")],
      [file("a.ts", "@@ -1 +1 @@\n-x\n+y\n+y"), file("c.ts", "+c")],
    ),
  ).toEqual([
    { path: "a.ts", lines: { now: "+y", before: "" } },
    { path: "c.ts", lines: { now: "+c", before: "" } },
    { path: "b.ts", lines: { now: "", before: "+gone" } },
  ]);
});

it("reads one line of an answer", () => {
  expect(parse("SAME")).toEqual({ reason: null });
  expect(parse("ASK: It adds a page.")).toEqual({ reason: "It adds a page." });
  expect(parse("It is the same, I think")).toBeNull();
});

const down = (compared: Compared) =>
  Effect.runPromise(substantial(() => Effect.fail("down"), compared));

const lines = (now: string) => [{ path: "a.ts", lines: { now, before: "" } }];

it("asks when it cannot compare, and asks no model when nothing is different", async () => {
  const same: Compared = { change: "T", task: "", differences: [], messages: [] };

  expect(await down(same)).toBeNull();
  expect(await down({ ...same, messages: ["Wait."] })).toContain("could not compare");
  expect(await down({ ...same, differences: lines("+a") })).toContain("could not compare");
  expect(await down({ ...same, differences: lines("+a".repeat(30_000)) })).toContain("too many");
  expect(await down({ ...same, differences: [{ path: "a.png", lines: null }] })).toContain("a.png");
});
