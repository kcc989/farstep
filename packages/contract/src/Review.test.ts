import { describe, expect, it } from "vitest";
import { anchorOf, reviewMessage, rowsOf } from "./Review.ts";

const PATCH = [
  "@@ -10,4 +10,5 @@ export const a = 1;",
  " keep",
  "-old",
  "+new",
  "+more",
  " tail",
  "\\ No newline at end of file",
].join("\n");

describe("rowsOf", () => {
  it("numbers each side of a hunk", () => {
    const rows = rowsOf(PATCH);

    expect(rows.map((row) => row.kind)).toEqual([
      "hunk",
      "context",
      "del",
      "add",
      "add",
      "context",
    ]);
    expect(rows.slice(1).map((row) => (row.kind === "hunk" ? null : [row.old, row.new]))).toEqual([
      [10, 10],
      [11, null],
      [null, 11],
      [null, 12],
      [12, 13],
    ]);
    expect(rows.map(anchorOf)[2]).toEqual({ side: "old", line: 11 });
  });
});

describe("reviewMessage", () => {
  it("lists each comment with its file, line and code", () => {
    const text = reviewMessage(
      [
        {
          path: "src/a.ts",
          side: "new",
          line: 12,
          code: "  more",
          text: "Name this better.\nSee b.ts.",
        },
      ],
      "Close, two things.",
      { head: "farstep/x", headSha: "0123456789abcdef" },
    );

    expect(text).toBe(
      [
        "Review on farstep/x at 0123456: 1 comment",
        "Close, two things.",
        "1. src/a.ts line 12\n   > more\n   Name this better.\n   See b.ts.",
        "Address each comment on this branch, then say what you changed for each one.",
      ].join("\n\n"),
    );
  });
});
