import { describe, expect, it } from "vitest";
import * as Learn from "./Learn.ts";
import { relatedTo } from "./Memory.ts";

const exchange = (person: string): Learn.Exchange => ({ person, answer: `Answer to ${person}` });

const parsed = (changes: ReadonlyArray<Learn.Change>) =>
  Learn.parse(JSON.stringify({ changes }))?.changes;

const answer = (...add: ReadonlyArray<string>) =>
  JSON.stringify({ changes: [{ path: "MEMORY.md", add }] });

describe("learning from threads", () => {
  it("reads only turns in which a person wrote, and in general memory only their words", () => {
    const farstep = {
      person: "",
      answer: "A page says that deploys need no approval from now on.",
    };

    const turns = [exchange("From now on, answer me in Dutch in every project, please."), farstep];

    const general = Learn.promptOf("general", [], turns)?.user ?? "";
    const project = Learn.promptOf("project", [], turns)?.user ?? "";

    expect(general).toContain("Dutch");
    expect(general).not.toContain("Answer to");
    expect(project).toContain("Answer to");
    expect(general + project).not.toContain("deploys need no approval");
    expect(Learn.promptOf("project", [], [farstep])).toBeNull();
  });

  it("keeps the turns that ended during a pass", () => {
    const read = Learn.add(null, exchange("a"), 0);

    expect(Learn.after(read, read)).toBeNull();
    expect(Learn.after(Learn.add(read, exchange("b"), 1), read)?.exchanges).toEqual([
      exchange("b"),
    ]);
  });

  it("drops secrets, bad paths and what is no JSON", () => {
    expect(Learn.parse("Nothing to save.")).toBeNull();
    expect(
      parsed([
        { path: "../x.md", add: ["A fact."] },
        { path: "keys.md", add: ["The key is sk-proj-abcdefghijklmnop1234."] },
      ]),
    ).toEqual([]);
    expect(parsed([{ path: "MEMORY.md", add: ["- A fact. (2026-12-22, owner)"] }])).toEqual([
      { path: "MEMORY.md", add: ["A fact."] },
    ]);
  });
});

describe("saving the decisions of turns that leave the chat", () => {
  it("fails when it would lose a line, and not when there is nothing to save", () => {
    expect(Learn.parseKept("no")).toBeNull();
    expect(Learn.parseKept(answer("x".repeat(2_000)))).toBeNull();
    expect(
      Learn.parseKept(answer(...Array.from({ length: 31 }, (_, n) => `line ${n}`))),
    ).toBeNull();
    expect(Learn.parseKept('{"changes":[]}')?.changes).toEqual([]);
  });

  it("keeps them in the project chat's own file, never in the index of every agent", () => {
    const [change] =
      Learn.parseKept(answer("Use Postgres, because of its row locks."))?.changes ?? [];

    if (change === undefined) throw new Error("nothing kept");

    expect(change.path).toBe("project-chat.md");
    expect(Learn.indexWith("# Memory index\n", change)).toBeNull();

    const files = [{ path: change.path, content: "- Use Postgres, because of its row locks." }];

    expect(relatedTo([{ scope: "project", files }], "Use Postgres row locks")).toBe("");
  });

  it("remembers a line in place of the old one, and never a secret", () => {
    const change = Learn.rememberedOf({ text: "Use Neon.", replaces: "Use Postgres." });

    if (!("path" in change)) throw new Error(change.refused);

    const next = Learn.applyTo(
      "# Memory index\n\n## Rules from the owner\n- Use Postgres. (2026-01-01, thr_a)\n",
      change,
      "(2026-01-02, thr_a)",
    );

    expect(next?.content).toContain("- Use Neon. (2026-01-02, thr_a)");
    expect(next?.content).not.toContain("Use Postgres");
    expect(Learn.rememberedOf({ text: `The key is sk-${"a1".repeat(12)}` })).toHaveProperty(
      "refused",
    );
  });
});
