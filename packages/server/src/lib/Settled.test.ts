import { VERIFIER } from "@farstep/contract/AgentFile";
import { MESSAGE_PROJECT, RUN_DEPLOY } from "@farstep/contract/Controls";
import type { Environment } from "@farstep/contract/Environment";
import { EnvironmentId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { DEFAULT_POLICY } from "@farstep/contract/Network";
import { type ThreadChange, type ThreadSummary, withChanges } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { type Now, ofReply, type Open, overOf } from "./Settled.ts";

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
    threadLimit: 10,
    reviewAgents: [VERIFIER],
    runNotes: [],
    learning: true,
    defaults: { threadModel: "claude-opus-5-6", threadEffort: null, chatModel: null },
  },
  messages: { on: true, allowed: [], off: [] },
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

const inChat = (id: string, kind: "worker" | "orchestrator") =>
  ofReply({ id: ThreadId.make(id), kind }, "thr_a").tell;

it("tells only another thread that a reply ended its question to merge", () => {
  expect(inChat("thr_chat", "orchestrator")).toBeNull();
  expect(inChat("thr_a", "worker")).toBeNull();
  expect(inChat("thr_b", "worker")).toContain("do not call change_merge");
});

it("ends the question to run a failed deploy again when a newer one of that repository ended", () => {
  const card = { tool: RUN_DEPLOY, input: JSON.stringify({ repository: "notes", run: "p2" }) };

  expect(end(card)).toBeUndefined();
  expect(end(card, { deploy: { repository: "shop", live: true } })).toBeUndefined();
  expect(end(card, { deploy: { repository: "notes", live: true } })).toMatchObject({ done: true });
});

it("leaves every other question open", () => {
  expect(end({ question: "Which color?" })).toBeUndefined();
  expect(end({ tool: "bash", input: "{}" })).toBeUndefined();
});

it("ends the question to message a project when the owner chose for the two elsewhere", () => {
  const card = { tool: MESSAGE_PROJECT, input: JSON.stringify({ project: "prj_b", text: "Hi" }) };

  const as = (messages: Partial<Now["messages"]>) =>
    end(card, { messages: { ...NOW.messages, ...messages } });

  expect(as({})).toBeUndefined();
  expect(as({ allowed: ["prj_c"], off: ["prj_c"] })).toBeUndefined();
  expect(as({ allowed: ["prj_b"] })).toMatchObject({ done: true });
  expect(as({ off: ["prj_b"] })).toMatchObject({ done: false });
  expect(as({ on: false })).toMatchObject({ done: false });
});
