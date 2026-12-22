import { describe, expect, it } from "vitest";
import { IssueId } from "./Ids.ts";
import {
  type Issue,
  issueProblem,
  issueStatus,
  issueTask,
  openChanges,
  sortIssues,
} from "./Issue.ts";

const issue = (number: number, patch: Partial<Issue> = {}): Issue => ({
  id: IssueId.make(`iss_${number}`),
  number,
  title: `Issue ${number}`,
  body: "",
  state: "open",
  threadId: null,
  createdAt: number,
  updatedAt: number,
  ...patch,
});

describe("issues", () => {
  it("needs a title", () => {
    expect(issueProblem("  ", "")).toBe("Give the issue a title.");
    expect(issueProblem("Fix sign-in", "")).toBeNull();
  });

  it("gives the thread the number, the title and the description", () => {
    const task = issueTask({ number: 7, title: "Fix sign-in", body: "It fails on Safari.\n" });

    expect(task).toMatch(/^Work on issue #7: Fix sign-in\n\nIt fails on Safari\.\n\n/);
    expect(issueTask({ number: 7, title: "Fix sign-in", body: " " })).not.toMatch(/\n\n\n/);
  });

  it("takes its status from its thread", () => {
    expect(issueStatus(issue(1), undefined)).toBe("Open");
    expect(issueStatus(issue(1), { state: "Working" })).toBe("In progress");
    expect(issueStatus(issue(1), { state: "ReadyForReview" })).toBe("Ready for review");
    expect(issueStatus(issue(1), { state: "Resolved" })).toBe("Open");
    expect(issueStatus(issue(1, { state: "closed" }), { state: "Working" })).toBe("Closed");
  });

  it("lists open issues first", () => {
    const sorted = sortIssues([
      issue(1),
      issue(2, { state: "closed", updatedAt: 9 }),
      issue(3),
      issue(4, { state: "closed", updatedAt: 5 }),
    ]);

    expect(sorted.map((item) => item.number)).toEqual([3, 1, 2, 4]);
  });
});

describe("open changes", () => {
  const change = {
    repository: "site",
    branch: "b",
    base: "main",
    commits: 1,
    files: 1,
    insertions: 1,
    deletions: 0,
  };

  it("are open change requests and pull requests of threads that are not resolved", () => {
    const rows = openChanges([
      {
        id: "a",
        state: "ReadyForReview",
        prUrl: null,
        updatedAt: 1,
        change: { ...change, state: "open" },
      },
      {
        id: "b",
        state: "Resolved",
        prUrl: null,
        updatedAt: 2,
        change: { ...change, state: "merged" },
      },
      { id: "c", state: "Working", prUrl: "https://github.com/o/r/pull/1", updatedAt: 3 },
      { id: "d", state: "Idle", prUrl: null, updatedAt: 4 },
      { id: "e", state: "Resolved", prUrl: "https://github.com/o/r/pull/2", updatedAt: 5 },
    ] as const);

    expect(rows.map((row) => row.id)).toEqual(["c", "a"]);
  });
});
