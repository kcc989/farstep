import { describe, expect, it } from "vitest";
import { anchorOf, rowsOf } from "./Review.ts";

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
