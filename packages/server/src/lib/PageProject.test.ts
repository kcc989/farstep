import { PageProject } from "@farstep/contract/Artifact";
import { IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { checkable, checksOf, pageProject } from "./PageProject.ts";

const thread = (id: string, more: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("p"),
  kind: "worker",
  title: id,
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 1,
  ...more,
});

const change = {
  repository: "notes",
  branch: "b",
  base: "main",
  head: "abc",
  commits: 1,
  files: 1,
  insertions: 1,
  deletions: 0,
  state: "open" as const,
};

const pull = "https://github.com/acme/app/pull/3";

const threads = [
  thread("chat", { kind: "orchestrator" }),
  thread("stored", { change }),
  thread("pull", { prUrl: pull }),
  thread("closed", { prUrl: pull, state: "Resolved" }),
];

describe("what a page reads about its project", () => {
  it("asks for the checks of open changes only", () => {
    expect(checkable(threads)).toEqual({
      stored: [{ threadId: "stored", commit: { repository: "notes", sha: "abc" } }],
      pulls: ["pull"],
    });
  });

  it("puts a failed check before one that still runs", () => {
    const check = (state: "pending" | "failure") => ({ name: state, state, seconds: null });

    expect(checksOf([check("pending"), check("failure")]).state).toBe("failure");
    expect(checksOf([]).state).toBe("none");
  });

  it("gives threads and issues in the contract's shape, without the chat", () => {
    const issue = {
      id: IssueId.make("i"),
      number: 1,
      title: "Slow list",
      body: "private text",
      state: "open" as const,
      threadId: ThreadId.make("stored"),
      createdAt: 1,
      updatedAt: 1,
    };

    const page = pageProject(
      "App",
      threads,
      [issue],
      new Map([["pull", checksOf([{ name: "Tests", state: "success", seconds: 3 }])]]),
    );

    expect(Schema.is(PageProject)(page)).toBe(true);
    expect(page.threads.map((item) => item.id)).toEqual(["stored", "pull", "closed"]);
    expect(page.threads[1]?.change).toMatchObject({
      repository: "acme/app",
      url: pull,
      checks: { state: "success" },
    });
    expect(page.issues[0]?.status).toBe("In progress");
    expect(JSON.stringify(page)).not.toContain("private text");
  });
});
