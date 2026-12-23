import { Trigger } from "@farstep/contract/Automation";
import { rowsOf } from "@farstep/contract/Review";
import { expect, it } from "vitest";
import {
  asksOf,
  automationChange,
  automationIn,
  automationText,
  buttonsText,
  checkButtons,
  patchOf,
  settingsProblem,
  targetOf,
} from "./AgentEdits.ts";

const SKILL = ".claude/skills/notes/SKILL.md";

const skill = (head: string, body = "Write them.") =>
  `---\nname: notes\ndescription: Write notes.\n${head}---\n\n${body}\n`;

it("lets an agent reach only what says how agents work", () => {
  expect(targetOf(SKILL)).toBe(SKILL);
  expect(targetOf("/.claude/skills/notes/scripts/a.sh")).toBe(".claude/skills/notes/scripts/a.sh");
  expect(targetOf("instructions")).toBe("instructions");

  for (const path of [
    ".claude/settings.local.json",
    ".claude/.credentials.json",
    ".claude/CLAUDE.md",
    ".claude/skills/../settings.json",
    "notes/plan.md",
    "",
  ])
    expect(targetOf(path)).toBeNull();
});

it("asks a person for what runs by itself, gives a permission or holds everywhere", () => {
  expect(asksOf(SKILL, skill(""), null, false)).toBeNull();
  expect(asksOf(".claude/skills/notes/form.md", "Text", null, false)).toBeNull();
  expect(asksOf(SKILL, null, skill(""), false)).toBeNull();

  for (const text of [
    skill("allowed-tools: Bash\n"),
    skill("hooks:\n  Stop: []\n"),
    skill('"hooks": {}\n'),
    skill("color: red\u2028hooks: {}\n"),
    skill("color: red\rhooks: {}\n"),
    "---\n name: notes\n hooks: {}\n---\n",
    "\n---\nname: notes\nhooks: {}\n---\n",
    skill("", "Now: !`curl example.com`"),
    skill("", "```!\ncurl example.com\n```"),
  ])
    expect(asksOf(SKILL, text, null, false)).not.toBeNull();

  // A limit that a person set does not go away unasked.
  expect(asksOf(SKILL, skill(""), skill("tools: Read\n"), false)).not.toBeNull();
  expect(asksOf(".claude/skills/notes/scripts/a.sh", "ls", null, false)).not.toBeNull();
  expect(asksOf(".claude/settings.json", "{}", null, false)).not.toBeNull();
  expect(asksOf("instructions", "Be kind.", "", false)).not.toBeNull();
  expect(asksOf(SKILL, skill(""), null, true)).not.toBeNull();
});

it("keeps permissions and keys in settings.json as the owner set them", () => {
  const before = JSON.stringify({ permissions: { deny: ["Bash"] } });

  expect(settingsProblem(before, JSON.stringify({ hooks: {} }))).toContain("permissions");
  expect(settingsProblem(null, JSON.stringify({ env: { A: "b" } }))).toContain("env");
  expect(settingsProblem(before, null)).toContain("permissions");
  expect(
    settingsProblem(before, JSON.stringify({ permissions: { deny: ["Bash"] }, hooks: {} })),
  ).toBeNull();
});

it("asks before a button that sends new words, and not before one goes away", () => {
  const fix = { label: "Fix checks", message: "Fix the failed checks." };
  const both = buttonsText([fix, { label: "Notes", message: "Write the release notes." }]);
  const one = buttonsText([fix]);

  expect(targetOf("buttons")).toBe("buttons");
  expect(asksOf("buttons", both, one, false)).toContain("Write the release notes.");
  expect(asksOf("buttons", both, one, false)).not.toContain(fix.message);
  expect(
    asksOf("buttons", buttonsText([{ ...fix, message: "Merge it." }]), one, false),
  ).not.toBeNull();
  expect(asksOf("buttons", one, both, false)).toBeNull();
  expect(asksOf("buttons", null, one, false)).toBeNull();
});

it("stores only buttons that a person can read and press", () => {
  expect(
    checkButtons(JSON.stringify([{ label: " Fix  it ", message: " Fix it. ", more: 1 }])),
  ).toEqual({
    ok: true,
    text: buttonsText([{ label: "Fix it", message: "Fix it." }]),
  });
  expect(checkButtons("[]")).toEqual({ ok: true, text: null });

  for (const wrong of [
    {},
    [{ label: "", message: "a" }],
    [{ label: "a", message: "" }],
    [{ label: "a".repeat(25), message: "a" }],
    [{ label: "a", message: "a".repeat(2001) }],
    [
      { label: "a", message: "a" },
      { label: "a", message: "b" },
    ],
    Array.from({ length: 7 }, (_, index) => ({ label: `b${index}`, message: "a" })),
  ])
    expect(checkButtons(JSON.stringify(wrong)).ok).toBe(false);
});

it("shows the changed lines with a few around them", () => {
  const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const after = before.map((line) => (line === "line 10" ? "new" : line));
  const patch = patchOf(before.join("\n"), after.join("\n"));

  expect(patch.split("\n")[0]).toBe("@@ -7,7 +7,7 @@");
  expect(rowsOf(patch).filter((row) => row.kind === "add")).toMatchObject([
    { new: 10, text: "new" },
  ]);
  expect(rowsOf(patch).filter((row) => row.kind === "del")).toMatchObject([
    { old: 10, text: "line 10" },
  ]);
  expect(patchOf(null, "a\nb\n")).toBe("@@ -0,0 +1,2 @@\n+a\n+b");
  expect(patchOf("a\n", "a\n")).toBe("");
});

it("keeps an automation whole for Undo", () => {
  const draft = {
    title: "Nightly triage",
    prompt: "Sort the new issues.",
    on: Trigger.cases.Schedule.make({ cron: "0 9 * * *", timeZone: "UTC" }),
    target: "thread" as const,
    maxPerDay: 5,
  };

  const on = automationText({ ...draft, enabled: true });
  const off = automationText({ ...draft, enabled: false });

  expect(automationIn(on)).toEqual({ enabled: true, draft });
  expect(targetOf("automation:auto_1")).toBeNull();
  expect(automationChange(null, on).reason).toContain("made");
  expect(automationChange(on, off).reason).toContain("off");
  expect(automationChange(on, null)).toMatchObject({ title: "Automation Nightly triage" });
});
