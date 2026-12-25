import type { Review } from "@farstep/contract/ReviewAgent";
import { ThreadId } from "@farstep/contract/Ids";
import type * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import {
  cardOf,
  deploysCard,
  hostsCard,
  type Merge,
  mergeCard,
  settingsCard,
} from "./ApprovalCards.ts";

const card = (tool: string, input: Schema.Json, stopped = false) =>
  cardOf({ tool, input: JSON.stringify(input), stopped, page: false });

const text = (value: Schema.Json) => JSON.stringify(value);

it("shows a command word for word, with all else that the call sets", () => {
  const asked = card("bash", {
    command: "rm -rf dist",
    description: "Clean the build",
    run_in_background: true,
  });

  expect(asked).toMatchObject({ code: "rm -rf dist", covered: true });
  expect(asked.facts).toMatchObject([
    { label: "The agent says", text: "Clean the build" },
    { label: "Run in background", text: "true" },
  ]);
});

it("says that it does not show all of an input", () => {
  expect(card("mcp__ops__run", { target: "production" }).covered).toBe(true);
  expect(card("mcp__ops__run", { target: { name: "production" } }).covered).toBe(false);
  expect(card("mcp__ops__run", { text: "a".repeat(400) }).covered).toBe(false);
  expect(card("bash", { command: "ls", options: { root: true } }).covered).toBe(false);
  expect(card("bash", { command: "ls", description: "a".repeat(400) }).covered).toBe(false);
  expect(card("edit", { file_path: "a.ts", content: "b\n".repeat(400) }).covered).toBe(false);

  expect(
    card("mcp__ops__run", Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`k${n}`, n])))
      .covered,
  ).toBe(false);

  expect(cardOf({ tool: "bash", input: "not JSON", stopped: false, page: false })).toMatchObject({
    code: null,
    covered: false,
  });
});

it("never recommends a call, and offers no yes for all calls after a stop", () => {
  const stopped = card("bash", { command: "ls" }, true);

  expect(text(stopped)).not.toContain("recommended");
  expect(stopped.always?.label).toBe("Allow commands like this");
  expect(card("bash", { command: "ls" }).always?.label).toBe("Allow all commands in this chat");
  expect(card("mcp__project__settings_update", { environment: "Main" }).always).toBeNull();
});

it("says whose an address is, and warns when anyone can have one like it", () => {
  const hosts = [
    "results.actions.githubusercontent.com",
    "a.blob.core.windows.net",
    "github.com.a.dev",
  ];

  const { facts, question } = hostsCard({ hosts, environment: null }, "The files are there.");

  expect(question).toBe("Let agents reach 3 addresses?");
  expect(facts.map((item) => item.text)).toEqual([
    "The files are there.",
    "Belongs to GitHub.",
    expect.stringContaining("Anyone can get such an address"),
    "Farstep does not know who this belongs to.",
  ]);
});

it("asks about what a change of the environment does, and why", () => {
  const environment = { name: "Main", setupScript: "" };
  const script = "#!/bin/bash\n".repeat(60);
  const asked = settingsCard(environment, { setupScript: script }, "New threads start sooner.");

  expect(asked).toMatchObject({
    question: "Run a setup script when a workspace starts?",
    code: script,
    covered: true,
  });
  expect(asked.facts[0]?.text).toBe("New threads start sooner.");
  expect(text(asked.facts)).not.toContain("/bin/bash");

  const several = settingsCard(
    { ...environment, setupScript: "ls" },
    { setupScript: "", network: "full", addHosts: ["a.dev"], setVariables: { MODE: "fast" } },
    "Why",
  );

  expect(several.question).toBe("Change how the workspaces of agents are set up?");
  expect(several.facts.map(({ label }) => label)).toEqual([
    "The agent says",
    "Setup script",
    "Network access",
    "Allow a.dev",
    "MODE",
  ]);
});

it("names the account and the cost before a project deploys", () => {
  const on = deploysCard(true, "Acme", "People can open the app.");

  expect(on).toMatchObject({ question: "Let this project deploy to “Acme”?", always: null });
  expect(on.once.says).toContain("bill");
  expect(on.facts[0]?.text).toBe("People can open the app.");
  expect(deploysCard(false, null, "Why").once.says).toContain("What is live stays live");
});

const SHA = "4815883f05ad6bce69cdda4d5e29b8bcc5fd736e";

const review = (over: Partial<Review>): Review => ({
  id: "r",
  agentId: "code-review",
  agentName: "Code review",
  threadId: ThreadId.make("thr_a"),
  reviewerId: ThreadId.make("thr_r"),
  repository: "acme/app",
  head: SHA,
  state: "done",
  summary: "",
  problem: null,
  findings: [],
  rounds: 0,
  startedAt: 0,
  endedAt: null,
  ...over,
});

const merge = (over: Partial<Merge>) =>
  mergeCard(
    {
      title: "Move Plugins",
      link: null,
      base: "main",
      commit: SHA,
      checks: "success",
      reviews: [review({})],
      reviewable: true,
      queued: true,
      changed: null,
      forGoal: false,
      ...over,
    },
    1000,
  );

it("recommends a merge only when a review found nothing in this commit", () => {
  expect(merge({}).once.recommended).toBe(true);

  for (const over of [
    { reviews: [] },
    { reviews: [review({ state: "failed" })] },
    { reviews: [review({ state: "running" })] },
    { reviews: [review({ head: "other" })] },
    { checks: "none" as const },
    { checks: "pending" as const },
  ])
    expect(merge(over).once.recommended).toBeUndefined();
});

it("tells of a missing review only when the project has a review agent on", () => {
  expect(merge({ reviews: [] }).facts[1]?.text).toBe("No review ran");
  expect(merge({ reviews: [], reviewable: false }).facts).toHaveLength(1);
});

it("says what is different since an earlier yes", () => {
  expect(merge({ changed: "It adds a page." }).facts[0]?.text).toBe(
    "Since your yes: It adds a page.",
  );
});

it("says that a review crashed, and that a merge waits for its checks", () => {
  expect(merge({ reviews: [review({ state: "failed" })] }).facts[1]).toMatchObject({
    tone: "bad",
    text: "Code review did not finish, so it says nothing about this change",
  });

  expect(merge({ checks: "pending" }).once.label).toBe("Merge it when the checks pass");
  // With no thread it merges at once, also while checks run.
  expect(merge({ checks: "pending", queued: false }).once).toEqual({
    label: "Merge it",
    says: "Commit 4815883 goes into main now.",
  });
});

it("offers to stop asking only for the change of a goal", () => {
  expect(merge({}).always).toBeNull();
  expect(merge({ forGoal: true }).always?.label).toContain("this goal");
});
