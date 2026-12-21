import { expect, it } from "vitest";
import { filesOfPatch } from "./Diff.ts";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " one",
  "-two",
  "+2",
  "+three",
  "diff --git a/old.md b/new.md",
  "similarity index 100%",
  "rename from old.md",
  "rename to new.md",
  "diff --git a/logo.png b/logo.png",
  "new file mode 100644",
  "Binary files /dev/null and b/logo.png differ",
  "",
].join("\n");

it("splits git diff text into files", () => {
  expect(filesOfPatch(PATCH)).toEqual([
    {
      path: "src/a.ts",
      previousPath: null,
      status: "modified",
      additions: 2,
      deletions: 1,
      patch: "@@ -1,2 +1,3 @@\n one\n-two\n+2\n+three",
    },
    {
      path: "new.md",
      previousPath: "old.md",
      status: "renamed",
      additions: 0,
      deletions: 0,
      patch: null,
    },
    {
      path: "logo.png",
      previousPath: null,
      status: "added",
      additions: 0,
      deletions: 0,
      patch: null,
    },
  ]);
});
