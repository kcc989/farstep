import { describe, expect, it } from "vitest";
import { apart, groupSteps, stepNameOf, stepsLive, stepsSummary } from "./Steps.ts";

describe("steps summary", () => {
  it("names each kind of step once, in order", () => {
    expect(stepsSummary(["WebSearch", "WebSearch", "WebFetch"])).toBe(
      "Searched the web, read a page",
    );
    expect(stepsSummary(["Bash", "Edit", "Bash", "mcp__linear__list_issues"])).toBe(
      "Ran 2 commands, edited a file, used a tool",
    );
    expect(stepsSummary([])).toBe("Thought");
  });

  it("says what runs now", () => {
    expect(stepsLive(["WebSearch", "web_fetch"], true)).toBe("Reading a page");
    expect(stepsLive(["WebSearch", "web_fetch"], false)).toBe("Thinking");
  });

  it("folds a run of commands into one row and keeps each search", () => {
    const names = ["Bash", "Bash", "WebSearch", "WebSearch", "Bash"].map((name) => ({ name }));

    expect(groupSteps(names).map((group) => `${group.kind}:${group.steps.length}`)).toEqual([
      "command:2",
      "search:1",
      "search:1",
      "command:1",
    ]);
  });
});

describe("browser steps", () => {
  it("reads a browser shell command as a browser step", () => {
    const open = { name: "Bash", input: '{"command":"browser open https://example.com"}' };
    const other = { name: "Bash", input: '{"command":"ls"}' };

    expect(stepNameOf(open)).toBe("browser");
    expect(stepNameOf(other)).toBe("Bash");
    expect(stepsSummary([open, open, other].map(stepNameOf))).toBe(
      "Used the browser 2 times, ran a command",
    );
  });
});

describe("apart", () => {
  it("puts the calls of a subagent under the call that started it, and loses none", () => {
    const a = { callId: "a" };
    const b = { callId: "b", parent: "a" };
    const c = { callId: "c", parent: "b" };
    const lost = { callId: "d", parent: "gone" };

    expect(apart([a, b, c, lost])).toEqual({
      main: [a, lost],
      inside: new Map([
        ["a", [b]],
        ["b", [c]],
      ]),
    });
  });
});
