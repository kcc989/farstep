import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { entryOf } from "../packages/server/src/lib/Changelog.ts";
import { missing } from "./changelog-check.ts";

const FOLDER = join(import.meta.dirname, "../changelog");

it("asks for an entry only for a change of what people use", () => {
  expect(missing(["packages/web/src/App.ts"], [], "Fix it")).toContain("changelog/");
  expect(missing(["packages/web/src/App.ts"], ["changelog/a.md"], "Fix it")).toBeNull();
  expect(missing(["native/mac/src/app.rs"], [], "Tidy\n\nChangelog: none")).toBeNull();
  expect(missing(["packages/server/src/a.test.ts", "docs/a.md"], [], "Test it")).toBeNull();
});

/** The apps leave out a file that they cannot read, so a fault must show here. */
it.each(readdirSync(FOLDER).filter((file) => file !== "README.md"))(
  "%s has words for the person who uses Farstep",
  (name) => {
    const change = entryOf(name, readFileSync(join(FOLDER, name), "utf8"))?.change;

    expect(change).toBeDefined();
    expect(change?.title.length).toBeLessThanOrEqual(80);
    expect(`${change?.title} ${change?.text ?? ""}`).not.toMatch(/#\d|\bPR\b|`|\*\*/);
  },
);
