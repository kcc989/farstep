import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { entryOf } from "../packages/server/src/lib/Changelog.ts";

const FOLDER = join(import.meta.dirname, "../changelog");

/** The apps leave out a file that they cannot read, so a fault must show here. */
it("has words for the person who uses Farstep in each entry", () => {
  const wrong = readdirSync(FOLDER).filter((name) => {
    if (name === "README.md") return false;

    const change = entryOf(name, readFileSync(join(FOLDER, name), "utf8"))?.change;

    return (
      change === undefined ||
      change.title.length > 80 ||
      /#\d|\bPR\b|`|\*\*/.test(`${change.title} ${change.text ?? ""}`)
    );
  });

  expect(wrong).toEqual([]);
});
