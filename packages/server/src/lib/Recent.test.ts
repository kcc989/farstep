import { Entry } from "@farstep/contract/Thread";
import { ThreadId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";
import { beforeMessage, carried, recentOf } from "./Recent.ts";

const owner = (text: string) => Entry.cases.User.make({ id: "", at: 0, text });

const agent = (text: string) => Entry.cases.Assistant.make({ id: "", at: 0, text });

describe("the recent conversation of a turn in a new context", () => {
  it("is empty before the first message", () => {
    expect(recentOf([])).toBe("");
  });

  it("keeps the messages in order and leaves the tool steps out", () => {
    const text = recentOf([
      owner("Start a thread for the login bug"),
      Entry.cases.ToolCall.make({ id: "", at: 0, callId: "c1", name: "memory_view", input: "{}" }),
      Entry.cases.ToolResult.make({ id: "", at: 0, callId: "c1", output: "big", isError: false }),
      agent("Started it."),
    ]);

    expect(text).toMatch(/^<recent-conversation>\n/);
    expect(text).toContain("Owner: Start a thread for the login bug\n\nYou: Started it.");
    expect(text).not.toContain("memory_view");
    expect(text).not.toContain("left out");
  });

  it("keeps whole entries from the newest back, within the limit", () => {
    const entries = Array.from({ length: 50 }, (_, index) =>
      owner(`message ${index} ${"x".repeat(80)}`),
    );

    const text = recentOf(entries, 1_000);

    expect(text).toContain("(Older turns left out.)");
    expect(text).toContain("message 49 ");
    expect(text).not.toContain("message 30 ");
    // Each line kept is whole.
    expect(text.match(/Owner: message \d+ x{80}/g)?.length).toBeGreaterThan(5);
  });

  it("leaves out the message of the turn, also one from a thread", () => {
    const news = Entry.cases.Message.make({
      id: "",
      at: 0,
      direction: "in",
      threadId: ThreadId.make("thr_a"),
      title: "Search",
      text: "Which index?",
    });

    expect(beforeMessage([owner("a"), owner("b")], "b")).toEqual([owner("a")]);
    expect(beforeMessage([owner("a"), news], 'From "Search":\n\nWhich index?')).toEqual([
      owner("a"),
    ]);
    expect(beforeMessage([owner("a")], "new")).toEqual([owner("a")]);
  });

  it("cuts only the newest entry when it alone is too long", () => {
    const text = recentOf([owner("old"), agent("y".repeat(5_000))], 1_000);

    expect(text).toContain("y".repeat(1_000));
    expect(text).not.toContain("y".repeat(1_001));
    expect(text).not.toContain("Owner: old");
  });
});

const result = (output: string) =>
  Entry.cases.ToolResult.make({ id: "", at: 0, callId: "c", output, isError: false });

describe("the conversation for a session that has not seen it", () => {
  it("gives all of a short one", () => {
    expect(carried([owner("Fix the login"), result("ok"), agent("Done.")])).toBe(
      "Owner: Fix the login\n\nTool result: ok\n\nYou: Done.",
    );
  });

  it("keeps the requests, the last answer and the end of the last result behind much output", () => {
    const text = carried(
      [
        owner("Fix the login"),
        agent("I start."),
        owner("Keep the old cookie too"),
        agent("I found the cause."),
        ...Array.from({ length: 200 }, (_, n) => result(`step ${n} ${"x".repeat(400)}`)),
        result(`${"y".repeat(9_000)} 3 tests failed`),
      ],
      12_000,
    );

    for (const part of ["Fix the login", "old cookie", "found the cause", "3 tests failed"])
      expect(text).toContain(part);

    expect(text).toContain("step 199 ");
    expect(text).not.toContain("step 1 ");
    expect(text).toMatch(/\(\d+ entries left out here\.\)/);
    expect(text.length).toBeLessThan(12_600);
  });

  it("does not lose the first request to one long message", () => {
    const text = carried(
      [owner("Fix the login"), agent("Yes."), owner(`log ${"z".repeat(50_000)} end`)],
      12_000,
    );

    expect(text).toContain("Fix the login");
    expect(text).toContain("z end");
  });
});
