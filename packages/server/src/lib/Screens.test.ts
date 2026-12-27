import { expect, it } from "vitest";
import { placeOf, sourceOf } from "./Extensions.ts";
import { fits } from "./ReviewAgents.ts";
import { mayRead, SCREEN_DIR, screensOf } from "./Screens.ts";

const read = (keys: string) =>
  screensOf({
    source: "acme/media",
    commit: "c1",
    files: [{ path: `${SCREEN_DIR}/view.html`, hash: "", text: `<!--\n${keys}\n-->\n<p>Hi</p>` }],
  });

const may = (keys: string, path: string, opened = false) => {
  const [screen] = read(keys).screens;

  return screen !== undefined && mayRead(screen, path, opened);
};

it("lets a screen read only the files that the owner said yes to", () => {
  const all = "tab: All\nfiles: [**]";

  expect(may(all, "assets/chair.glb")).toBe(true);
  expect(may("tab: Some\nfiles: [assets/**]", "notes/plan.md")).toBe(false);
  // No pattern is no file, and not all of them.
  expect(may("tab: None", "assets/chair.glb")).toBe(false);

  // What people sent in a chat, settings, and ways around both.
  for (const path of [
    "attachments/thr_1/a.png",
    "/attachments/thr_1/a.png",
    "assets/../attachments/thr_1/a.png",
    ".claude/settings.json",
    "assets/.env",
  ])
    expect(may(all, path)).toBe(false);

  const viewer = "opens: [.glb]";

  expect(may(viewer, "attachments/thr_1/Chair.GLB", true)).toBe(true);
  expect(may(viewer, "attachments/thr_1/Chair.GLB")).toBe(false);
  expect(may(viewer, "attachments/thr_1/plan.md", true)).toBe(false);
});

it("refuses code that could change after the yes", () => {
  expect(read("tab: A\npackages: [three@0.188.0, @scope/a@1.2.3]").problem).toBeNull();

  for (const loose of ["three", "three@latest", "three@^0.188.0", "three@0.188", "../a@1.0.0"])
    expect(read(`tab: A\npackages: [${loose}]`).problem).toContain("exact version");
});

it("ends soon with a pattern that is made to take for ever", () => {
  const path = `${"a/".repeat(200)}b`;

  expect(fits([`${"**/".repeat(60)}c`], [path])).toBe(false);
  expect(fits([`${"*a".repeat(60)}c`], ["a".repeat(400)])).toBe(false);

  // The same matcher says which checks and merge rules cover a change.
  for (const [glob, file, isNamed] of [
    ["web/**", "web/src/a.ts", true],
    ["web/**", "website/a.ts", false],
    ["*.css", "web/src/a.css", true],
    ["./*.css", "web/src/a.css", false],
    ["web/**/a.ts", "web/a.ts", true],
    ["web/**/a.ts", "web/x/y/a.ts", true],
    ["web/**/a.ts", "web/xa.ts", false],
    ["web/*/a.?s", "web/x/a.ts", true],
    ["web/*/a.?s", "web/x/y/a.ts", false],
    ["a.c", "abc", false],
  ] as const)
    expect([glob, file, fits([glob], [file])]).toEqual([glob, file, isNamed]);
});

it("refuses keys that a person cannot read on the card", () => {
  expect(read("tab: A\nfiles: [assets/\u202E**]").problem).toContain("does not show");
  expect(read(`tab: A\nfiles: [${"*/".repeat(11)}a]`).problem).toContain("too long");
});

it("reads an extension from a folder of a repository, and from nowhere else", () => {
  const source = sourceOf("https://github.com/acme/tools/extensions/media");

  expect(source).toBe("acme/tools/extensions/media");
  expect(placeOf(source ?? "")).toEqual({ slug: "acme/tools", folder: "extensions/media/" });

  for (const wrong of ["acme/tools/../other", "acme/tools/tree/main/a", "https://acme.dev/a/b"])
    expect(sourceOf(wrong)).toBeNull();
});
