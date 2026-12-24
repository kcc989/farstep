import { expect, it } from "vitest";
import * as Prompt from "./Prompt.ts";

const agent = {
  kind: "orchestrator",
  model: "gpt-6-luna",
  workspace: false,
  now: new Date("2026-12-21T23:00:00Z"),
} as const;

const threads = (...lines: ReadonlyArray<string>) => ({
  key: "threads",
  text: `# Worker threads\n${lines.join("\n") || "(none yet)"}`,
  list: true,
});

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

it("tells a running conversation only what changed", () => {
  const before = [
    { key: "role", text: "# Your role\nA" },
    { key: "controls", text: "# Controls\nNo web." },
    threads('- t1 "One" [Working]: no report yet', '- t2 "Two" [Idle]: done', "- t3 gone soon"),
  ];

  expect(Prompt.changes(before, before)).toBe("");

  const update = Prompt.changes(before, [
    { key: "role", text: "# Your role\nA" },
    threads('- t1 "One" [Idle]: shipped', '- t2 "Two" [Idle]: done', '- t4 "Four" [Working]'),
  ]);

  expect(update).toBe(
    [
      "<farstep-update>",
      "# Worker threads",
      "(only the lines that changed; the others stand)",
      '- t1 "One" [Idle]: shipped',
      '- t4 "Four" [Working]',
      "No longer listed: t3",
      "",
      "# Controls",
      "This section no longer applies.",
      "</farstep-update>",
      "",
      "",
    ].join("\n"),
  );
});

it("sends the first threads of a project to a chat that started with none", () => {
  expect(Prompt.changes([threads()], [threads('- t1 "One" [Working]')])).toContain('- t1 "One"');
});

const nowOf = (timeZone: string | null) =>
  Prompt.sections(
    {
      kind: "worker",
      model: "m",
      workspace: true,
      now: new Date("2026-12-23T01:30:00Z"),
      timeZone,
    },
    [],
  ).at(-1)?.text;

it("gives the date of the person's own zone", () => {
  expect(nowOf("America/Los_Angeles")).toContain("Tuesday 2026-12-22 in the owner's time zone");
  expect(nowOf(null)).toContain("Wednesday 2026-12-23 (UTC)");
});
