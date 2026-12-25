import type { Environment } from "@farstep/contract/Environment";
import { EnvironmentId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { DEFAULT_MERGE_RULE, DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { DEFAULT_POLICY } from "@farstep/contract/Network";
import { VERIFIER } from "@farstep/contract/ReviewAgent";
import { type ThreadChange, type ThreadSummary, withChanges } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { askMethod, askReviewer, askRule } from "./ProjectRules.ts";
import { type Now, type Open, overOf } from "./Settled.ts";

const change: ThreadChange = {
  repository: "acme/app",
  branch: "farstep/fix",
  base: "main",
  head: "a1",
  commits: 1,
  files: 1,
  insertions: 1,
  deletions: 0,
  state: "open",
  url: null,
};

const threadWith = (
  state: ThreadChange["state"],
  thread: ThreadSummary["state"] = "ReadyForReview",
): ThreadSummary =>
  withChanges(
    {
      id: ThreadId.make("thr_a"),
      projectId: ProjectId.make("prj_1"),
      kind: "worker",
      title: "Fix it",
      state: thread,
      waitingReason: null,
      reauthUrl: null,
      branch: null,
      prUrl: null,
      model: null,
      report: null,
      updatedAt: 0,
    },
    [{ ...change, state }],
  );

const environment: Environment = {
  ...DEFAULT_POLICY,
  id: EnvironmentId.make("env_1"),
  name: "Main",
  image: "",
  size: "basic",
  setupScript: "",
  envVars: "",
  network: "limited",
  allowedHosts: [],
  secrets: [],
};

const NOW: Now = {
  chat: { id: ThreadId.make("thr_chat"), kind: "orchestrator" },
  threads: [threadWith("open")],
  environment,
  grant: null,
  project: {
    rules: DEFAULT_MERGE_RULES,
    mergeMethod: "auto",
    reviewAgents: [VERIFIER],
    runNotes: [],
    learning: true,
  },
  at: 1000,
};

const OPEN: Open = { id: "1", tool: null, input: "", question: "", merge: null, secret: null };

const end = (open: Partial<Open>, now: Partial<Now> = {}) =>
  overOf([{ ...OPEN, ...open }], { ...NOW, ...now })[0];

it("ends the question to merge a change that merged, closed or is gone", () => {
  const card = { merge: { threadId: "thr_a", repository: "acme/app", head: "a1" } };

  const as = (...is: Parameters<typeof threadWith>) => end(card, { threads: [threadWith(...is)] });

  expect(as("open")).toBeUndefined();
  expect(as("merged")).toMatchObject({ done: true, tell: null });
  expect(as("closed")).toMatchObject({ done: false });
  expect(as("open", "Resolved")).toMatchObject({ done: false });
  expect(end(card, { threads: [] })).toMatchObject({ done: false });

  // Another thread that asked goes on.
  const chat = { id: ThreadId.make("thr_b"), kind: "worker" as const };
  const threads = [threadWith("merged")];

  expect(end(card, { chat, threads })?.tell).toContain("The change was merged.");
});

it("ends a question about the settings when they say it already", () => {
  const hosts = {
    tool: "mcp__project__network_request",
    input: JSON.stringify({ hosts: ["api.acme.com"], environment: "Main" }),
  };

  const allowed = { ...environment, allowedHosts: ["api.acme.com"] };

  expect(end(hosts)).toBeUndefined();
  expect(end(hosts, { environment: allowed })).toMatchObject({ done: true });

  const settings = {
    tool: "mcp__project__settings_update",
    input: JSON.stringify({
      environment: "Main",
      addHosts: ["api.acme.com"],
      setVariables: { MODE: "a b" },
    }),
  };

  expect(end(settings, { environment: allowed })).toBeUndefined();
  expect(end(settings, { environment: { ...allowed, envVars: "MODE='a b'" } })).toMatchObject({
    done: true,
  });

  const secret = { secret: { name: "KEY", host: "api.acme.com" } };

  const secrets = [
    { name: "KEY", host: "api.acme.com", header: "authorization", template: "Bearer {value}" },
  ];

  expect(end(secret)).toBeUndefined();
  expect(end(secret, { environment: { ...environment, secrets } })).toMatchObject({ done: true });
});

it("ends a question about merges or reviewers when the person did it in the settings", () => {
  const { project } = NOW;

  const ask = (asked: { readonly input: string } | string, now: Partial<Now["project"]>) =>
    end(
      { tool: "mcp__project__settings_update", input: Object(asked).input },
      { project: { ...project, ...now } },
    );

  const rule = askRule(DEFAULT_MERGE_RULES, [], { mode: "auto" }, "");
  const rules = { project: { ...DEFAULT_MERGE_RULE, mode: "auto" as const }, repositories: {} };

  expect(ask(rule, {})).toBeUndefined();
  expect(ask(rule, { rules })).toMatchObject({ done: true });

  const off = askReviewer([VERIFIER], { name: "Verifier", enabled: false }, "", () => "new");

  expect(ask(off, {})).toBeUndefined();
  expect(ask(off, { reviewAgents: [{ ...VERIFIER, enabled: false }] })).toMatchObject({
    done: true,
  });

  const squash = askMethod("auto", "squash", "");

  expect(ask(squash, {})).toBeUndefined();
  expect(ask(squash, { mergeMethod: "squash" })).toMatchObject({ done: true });
});

const until = (at: number, allPaths = false) => ({
  tool: "mcp__project__merge_grant",
  input: JSON.stringify({ until: new Date(at).toISOString(), allPaths }),
});

it("ends a question for a time to merge when it is over or given", () => {
  const grant = { until: 5000, allPaths: false, by: null, at: 0 };

  expect(end(until(3000))).toBeUndefined();
  expect(end(until(900))).toMatchObject({ done: false });
  expect(end(until(3000), { grant })).toMatchObject({ done: true });
  expect(end(until(3000, true), { grant })).toBeUndefined();
});

it("leaves every other question open", () => {
  expect(end({ question: "Which color?" })).toBeUndefined();
  expect(end({ tool: "bash", input: "{}" })).toBeUndefined();
});
