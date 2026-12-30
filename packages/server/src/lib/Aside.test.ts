import { Entry } from "@farstep/contract/Thread";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { claudeScript, within } from "./Aside.ts";
import { heardIn } from "./MergeWords.ts";
import * as Replies from "./Replies.ts";

const run = (path: string) =>
  spawnSync("bash", ["-c", within(path, "echo reads it")], { encoding: "utf8" }).stdout.trim();

it("keeps a side chat out of the files around the workspace", () => {
  expect(run("/workspace/app/a.ts")).toBe("reads it");
  expect(run("/workspace/../root/.claude/settings.json")).not.toBe("reads it");
  expect(run("/workspace-2/a.ts")).not.toBe("reads it");
  expect(run("/etc/passwd")).not.toBe("reads it");
});

it("gives Claude no tool that writes or runs", () => {
  const script = claudeScript({ model: "m", prompt: "p", places: [], web: false });

  expect(/'?--tools'? '?([\w,]+)/.exec(script)?.[1]).toBe("Read,Grep,Glob");
});

it("does not take an answer of a side chat for the words of the person", () => {
  const passed = Entry.cases.User.make({
    id: "1",
    at: 1,
    text: "Use this answer from my side chat.",
    replyTo: Replies.ofAside({ question: "Is it good?", answer: "Yes, merge it." }),
  });

  const { lines } = heardIn([passed], "mcp__project__change_merge", "{}");

  expect(lines.filter(({ from }) => from === "person").map(({ text }) => text)).toEqual([
    "Use this answer from my side chat.",
  ]);
});
