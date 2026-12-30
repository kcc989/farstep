import { Entry } from "@farstep/contract/Thread";
import { describe, expect, it } from "vitest";
import * as History from "./History.ts";
import { memorySql } from "./TestSql.ts";

const open = () => {
  const sql = memorySql();

  History.migrate(sql);

  return sql;
};

const user = (id: number, text: string) =>
  Entry.cases.User.make({ id: String(id), at: 1_000 * id, text });

const result = (id: number, output: string) =>
  Entry.cases.ToolResult.make({ id: String(id), at: 0, callId: "c", output, isError: false });

const asked = (id: number) =>
  Entry.cases.Approval.make({
    id: String(id),
    at: 0,
    approvalId: `a${id}`,
    tool: "Bash",
    input: "ls",
  });

const done = (id: number, of: number) =>
  Entry.cases.ApprovalDone.make({
    id: String(id),
    at: 0,
    approvalId: `a${of}`,
    decision: "once",
  });

const call = (id: number, name: string) =>
  Entry.cases.ToolCall.make({ id: String(id), at: 0, callId: `c${id}`, name, input: "{}" });

const END = 1_000;

describe("the events of a thread", () => {
  it("takes no change and no removal", () => {
    const sql = open();

    History.append(sql, user(1, "Use Postgres"));

    expect(() => sql.exec("UPDATE events SET text = 'x'")).toThrow("append-only");
    expect(() => sql.exec("DELETE FROM events")).toThrow("append-only");
  });

  it("keeps all of a long result, also the part that the transcript leaves out", () => {
    const sql = open();
    const whole = `${"é".repeat(700_000)}needle`;

    History.append(sql, result(1, "short"), whole);

    expect(History.search(sql, "needle", END)).toContain("Event 1");
    expect(History.read(sql, 1, 36)).toContain("needle");
    expect(History.read(sql, 1, 37)).toBe("Event 1 has 36 pages.");
  });

  it("keeps what a rewind took back, but does not find it", () => {
    const sql = open();

    History.append(sql, user(1, "Use Postgres"));
    History.append(sql, user(2, "Use Mongo database"));
    History.rewind(sql, 2, 0);
    History.append(sql, user(3, "Use Redis for the cache"));

    expect(History.search(sql, "mongo", END)).not.toContain("Event 2");
    expect(History.search(sql, "postgres", END)).toContain("Event 1");
    expect(History.search(sql, "redis", END)).toContain("Event 3");
    expect(sql.exec("SELECT id FROM events").toArray()).toHaveLength(4);
  });

  it("names the open questions, the tasks and the last message above a part", () => {
    const sql = open();

    for (const entry of [
      user(1, "Start"),
      asked(2),
      done(3, 2),
      asked(4),
      call(5, "TaskCreate"),
      call(6, "Bash"),
      asked(7),
      user(8, "Go on"),
      done(9, 7),
    ])
      History.append(sql, entry);

    expect(History.neededAbove(sql, 8)).toEqual([1, 4, 5, 7]);
  });
});
