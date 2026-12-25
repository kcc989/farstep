import { describe, expect, it } from "vitest";
import { ProjectId, ThreadId } from "./Ids.ts";
import { hasOpenChange } from "./Issue.ts";
import {
  asRead,
  changesOf,
  earlierOf,
  replacedBy,
  compactCommand,
  Entry,
  SharedEntry,
  sharedEntriesOf,
  mcpAppMessage,
  shellCommand,
  type ThreadChange,
  type ThreadSummary,
  withChanges,
  withEarlier,
} from "./Thread.ts";
import { transcriptFileName, transcriptMarkdown } from "./Export.ts";

describe("shared links", () => {
  it("show messages and tool names, never tool data or thinking", () => {
    const shared = sharedEntriesOf([
      Entry.cases.User.make({ id: "1", at: 0, text: "Fix the build" }),
      Entry.cases.Thinking.make({ id: "2", at: 0, text: "secret plan" }),
      Entry.cases.ToolCall.make({ id: "3", at: 0, callId: "c", name: "bash", input: "cat .env" }),
      Entry.cases.ToolResult.make({ id: "4", at: 0, callId: "c", output: "KEY=x", isError: false }),
      Entry.cases.Assistant.make({ id: "5", at: 0, text: "Done" }),
      Entry.cases.Assistant.make({ id: "6", at: 0, text: "KEY=x", shell: true }),
    ]);

    expect(shared.map((entry) => SharedEntry.guards.Tool(entry))).toEqual([false, true, false]);
    expect(JSON.stringify(shared)).not.toMatch(/secret|\.env|KEY=/);
  });
});

describe("/compact", () => {
  it("takes optional instructions and nothing else", () => {
    expect(compactCommand("/compact")).toEqual({ instructions: null });
    expect(compactCommand(" /compact keep the API notes ")).toEqual({
      instructions: "keep the API notes",
    });
    expect(compactCommand("/compacted")).toBeNull();
    expect(compactCommand("please /compact")).toBeNull();
  });
});

describe("!", () => {
  it("is a command at the start of a message only", () => {
    expect(shellCommand("!bun test")).toBe("bun test");
    expect(shellCommand(" ! ls -la\npwd ")).toBe("ls -la\npwd");
    expect(shellCommand("!")).toBeNull();
    expect(shellCommand("Stop! Now")).toBeNull();
    expect(shellCommand("![shot](a.png)")).toBeNull();
  });

  it("reads no command in a message of an MCP App", () => {
    for (const text of ["!ls", "/compact"]) {
      const message = mcpAppMessage("My\nserver", text);

      expect(message).toBe(`From the My server app:\n\n${text}`);
      expect(shellCommand(message)).toBeNull();
      expect(compactCommand(message)).toBeNull();
    }
  });
});

describe("export", () => {
  const entries = [
    Entry.cases.User.make({ id: "1", at: 0, text: "Fix the build" }),
    Entry.cases.ToolCall.make({ id: "2", at: 0, callId: "c", name: "bash", input: "echo ```" }),
    Entry.cases.Assistant.make({ id: "3", at: 0, text: "Done" }),
  ];

  it("keeps tool calls only in a full export, fenced past any backticks", () => {
    const short = transcriptMarkdown({ title: "T", exportedAt: 0, entries, detail: "messages" });
    const full = transcriptMarkdown({ title: "T", exportedAt: 0, entries, detail: "full" });

    expect(short).toContain("Fix the build");
    expect(short).not.toContain("bash");
    expect(full).toContain("````\necho ```\n````");
    expect(transcriptFileName("Fix: the build!", "md")).toBe("fix-the-build.md");
  });
});

describe("the unread answer of a thread", () => {
  const thread: ThreadSummary = {
    id: ThreadId.make("thr_a"),
    projectId: ProjectId.make("prj_a"),
    kind: "worker",
    title: "T",
    state: "Idle",
    waitingReason: null,
    reauthUrl: null,
    branch: null,
    prUrl: null,
    model: null,
    report: null,
    updatedAt: 0,
  };

  it("is read by who saw it, and a newer one stays unread", () => {
    expect(asRead({ ...thread, unread: 5 }, 5)).toEqual(thread);
    expect(asRead({ ...thread, unread: 6 }, 5)).toEqual({ ...thread, unread: 6 });
    expect(asRead(thread, 5)).toBe(thread);
  });
});

describe("the changes of a thread", () => {
  const thread: ThreadSummary = {
    id: ThreadId.make("thr_a"),
    projectId: ProjectId.make("prj_a"),
    kind: "worker",
    title: "T",
    state: "ReadyForReview",
    waitingReason: null,
    reauthUrl: null,
    branch: "b",
    prUrl: null,
    model: null,
    report: null,
    updatedAt: 0,
  };

  const stored: ThreadChange = {
    repository: "notes",
    branch: "b",
    base: "main",
    head: "a".repeat(40),
    commits: 1,
    files: 1,
    insertions: 1,
    deletions: 0,
    state: "open",
    url: null,
  };

  const pull: ThreadChange = {
    ...stored,
    repository: "group/sub/app",
    head: "b".repeat(40),
    url: "https://gitlab.example.com/group/sub/app/-/merge_requests/7",
  };

  it("read the same from a thread that knew only one", () => {
    const url = "https://github.com/acme/app/pull/9";

    expect(changesOf(thread)).toEqual([]);
    expect(changesOf({ ...thread, prUrl: url, prHead: "c" })).toMatchObject([
      { repository: "acme/app", branch: "b", head: "c", state: "open", url },
    ]);
  });

  it("show the first open one to clients that know only one", () => {
    const first = withChanges(thread, [stored, pull]);

    expect(first).toMatchObject({ prUrl: null, change: { repository: "notes" } });
    expect(first.change).not.toHaveProperty("url");

    const then = withChanges(first, [{ ...stored, state: "merged" }, pull]);

    expect(then).toMatchObject({ prUrl: pull.url, prHead: pull.head });
    expect(then).not.toHaveProperty("change");
    expect(changesOf(then)).toHaveLength(2);
  });

  it("have a closed one as open for installed apps, which refuse a state they do not know", () => {
    const closed = { ...pull, state: "closed" as const };
    const then = withChanges(thread, [closed]);

    expect(then.changes).toEqual([{ ...pull, closed: true }]);
    expect(changesOf(then)).toEqual([closed]);
    expect(hasOpenChange({ ...then, state: "Idle" })).toBe(false);
    expect(withChanges(then, [pull]).changes).toEqual([pull]);
  });

  it("keep a merged pull request when newer work gets another one", () => {
    const merged = { ...pull, state: "merged" as const };
    const next = { ...pull, url: pull.url?.replace("/7", "/9") ?? null, head: "d".repeat(40) };
    const before = withChanges(thread, [merged]);

    const after = withChanges(withEarlier(before, replacedBy(before, [next])), [next]);

    expect(earlierOf(after)).toEqual([merged]);
    expect(changesOf(after)).toEqual([next]);
    // The next save of the same changes adds nothing.
    expect(replacedBy(after, [next])).toEqual([]);
    expect(withEarlier(after, [merged])).toBe(after);
  });

  it("keep a merged stored change, but not one that only got a new commit or opened again", () => {
    const first = { ...stored, number: 4 };
    const next = { ...stored, number: 5, head: "e".repeat(40) };
    const merged = { ...first, state: "merged" as const };
    const closed = { ...pull, state: "closed" as const };

    expect(replacedBy(withChanges(thread, [merged]), [next])).toEqual([merged]);
    expect(replacedBy(withChanges(thread, [merged]), [merged])).toEqual([]);
    expect(replacedBy(withChanges(thread, [first]), [{ ...first, head: "f" }])).toEqual([]);
    expect(replacedBy(withChanges(thread, [closed]), [pull])).toEqual([]);
  });
});
