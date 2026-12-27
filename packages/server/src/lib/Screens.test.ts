import { expect, it } from "vitest";
import { placeOf, sourceOf } from "./Extensions.ts";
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

it("reads an extension from a folder of a repository, and from nowhere else", () => {
  const source = sourceOf("https://github.com/acme/tools/extensions/media");

  expect(source).toBe("acme/tools/extensions/media");
  expect(placeOf(source ?? "")).toEqual({ slug: "acme/tools", folder: "extensions/media/" });

  for (const wrong of ["acme/tools/../other", "acme/tools/tree/main/a", "https://acme.dev/a/b"])
    expect(sourceOf(wrong)).toBeNull();
});
