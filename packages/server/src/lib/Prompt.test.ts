import { expect, it } from "vitest";
import * as Prompt from "./Prompt.ts";

const agent = {
  kind: "orchestrator",
  model: "gpt-6-luna",
  workspace: false,
  now: new Date("2026-12-21T23:00:00Z"),
} as const;

it("gives each agent only what it can use", () => {
  const own = [
    { key: "github", text: "# GitHub\nUse gh.", workspace: true },
    { key: "linear", text: "" },
  ];

  const chat = Prompt.render(Prompt.sections(agent, own));

  expect(chat).toContain("has no workspace");
  expect(chat).toContain("Monday 2026-12-21 (UTC). You run on the model gpt-6-luna.");
  expect(chat).not.toContain("# GitHub");
  expect(chat).not.toContain("# Code");

  const reads = Prompt.render(Prompt.sections({ ...agent, reads: true }, own));

  expect(reads).toContain("read the project's code");
  expect(reads).not.toContain("has no workspace");

  const worker = Prompt.render(Prompt.sections({ ...agent, kind: "worker", workspace: true }, own));

  expect(worker).toContain("# GitHub");
  expect(worker).toContain("# Code");
});
