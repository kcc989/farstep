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

  it("does not find the turn that asks, or an earlier search", () => {
    const sql = open();

    History.append(sql, user(1, "Use Postgres"));
    History.append(
      sql,
      Entry.cases.ToolCall.make({
        id: "2",
        at: 0,
        callId: "c",
        name: "mcp__project__search_history",
        input: '{"query":"postgres"}',
      }),
    );
    History.append(sql, result(3, "Event 1: postgres"));
    History.append(sql, user(4, "Why postgres?"));

    const found = History.search(sql, "postgres", 4);

    expect(found.match(/^Event \d+/gm)).toEqual(["Event 1"]);
  });
});
