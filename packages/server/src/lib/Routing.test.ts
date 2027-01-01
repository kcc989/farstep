import { expect, it } from "vitest";
import { ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  currentPath,
  replyPath,
  forwardedText,
  noteProblem,
  NOTE_LIMIT,
  routeKey,
  reserveWorker,
} from "./Routing.ts";

it("allows independent messages, stops circular replies and lets the owner continue", () => {
  const owner = { requestId: "owner" };
  const start = currentPath([owner]);

  for (let i = 0; i < 10; i++) {
    expect(replyPath(start, "a", "b")).toEqual(["a"]);
    expect(replyPath(start, "a", `other-${i}`)).toEqual(["a"]);
  }

  for (const ring of [
    ["a", "b"],
    ["a", "project", "b"],
  ]) {
    let path = start;
    let sender = "a";

    for (const target of Array.from({ length: 6 }, () => ring)
      .flat()
      .slice(1)) {
      const next = replyPath(path, sender, target);

      if (next === null) throw new Error("stopped too early");
      path = currentPath([{ requestId: `relay:${path.length}`, replyPath: next }]);
      sender = target;
    }

    const turn = { requestId: "relay:last", replyPath: path };
    expect(replyPath(currentPath([turn, { requestId: "ci:update" }]), "b", "a")).toBeNull();
    expect(replyPath(path, "b", "other")).not.toBeNull();

    for (const input of [owner, { requestId: "route:owner", forwarded: { note: "" } }]) {
      expect(replyPath(currentPath([turn, input]), "b", "a")).toEqual(["b"]);
    }
  }
});

it("resumes a reserved assignment on a reworded retry and still starts distinct work", () => {
  const saved = new Map<string, ThreadId>();
  let created = 0;

  const start = (event: string, part: number, title: string) =>
    Effect.runSync(
      reserveWorker(
        {
          get: (_, key) => Effect.succeed(Option.fromUndefinedOr(saved.get(key))),
          put: (_, key, id) => Effect.sync(() => void saved.set(key, id)),
        },
        routeKey(event, part, [title]),
        () => ThreadId.make(`thr_${++created}`),
      ),
    );

  const first = start("e1", 1, "Export records");
  expect(start("e1", 1, "Export all data")).toBe(first);
  expect(created).toBe(1);
  expect(start("e1", 2, "Import records")).not.toBe(first);
  expect(start("e2", 1, "Export records")).not.toBe(first);
});

it("passes a person's words on unchanged, and holds the note short", () => {
  expect(forwardedText("Fix the header", { note: "" })).toBe("Fix the header");
  expect(forwardedText("Yes", { note: "They mean PR 12." })).toMatch(/^Yes\n\n<project-chat-note>/);
  expect(noteProblem("", true)).toBeNull();
  expect(noteProblem("They mean the second of the two asks.", true)).toBeNull();
  expect(noteProblem("x".repeat(NOTE_LIMIT + 1), true)).toContain("one short sentence");
  // A thread's question is answered in the note alone, which can be long.
  expect(noteProblem("x".repeat(2000), false)).toBeNull();
  expect(noteProblem("", false)).not.toBeNull();
});
