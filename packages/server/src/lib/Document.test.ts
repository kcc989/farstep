import { describe, expect, it } from "vitest";
import { commentsOf, readText, waitingComments } from "./Document.ts";

const comment = (text: string, sentAt: number | null) => ({
  quote: "Ship it.",
  text,
  version: 1,
  at: 1,
  sentAt,
});

const listed = JSON.stringify({
  items: [
    { key: "comment/a", value: comment("Too soon", null), at: 1 },
    { key: "comment/b", value: comment("Name the owner", 5), at: 2 },
    { key: "comment/c", value: { not: "a comment" }, at: 3 },
  ],
  next: null,
});

describe("document comments", () => {
  it("reads the comments of a list answer and skips other values", () => {
    expect(commentsOf(listed).map((item) => item.key)).toEqual(["comment/a", "comment/b"]);
    expect(waitingComments(listed).map((item) => item.key)).toEqual(["comment/a"]);
    expect(commentsOf("not json")).toEqual([]);
  });

  it("gives an agent the text, then the comments", () => {
    const text = readText("# Plan", commentsOf(listed));

    expect(text).toContain("# Plan\n\n---\nComments of the owner (2):");
    expect(text).toContain('- comment/a (not sent to you yet): on "Ship it.": Too soon');
    expect(text).toContain('- comment/b: on "Ship it.": Name the owner');
    expect(readText("# Plan", [])).toBe("# Plan");
  });
});
