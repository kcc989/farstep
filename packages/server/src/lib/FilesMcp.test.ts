import type { ProjectFile } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import { callTool, type Deps } from "./FilesMcp.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const setup = () => {
  const stored = new Map([
    ["notes/plan.md", "x".repeat(50_010)],
    ["logo.png", "bytes"],
  ]);

  const deps: Deps = {
    list: Effect.sync(() =>
      [...stored].map(([path, text]): ProjectFile => ({
        path,
        size: text.length,
        contentType: path.endsWith(".png") ? "image/png" : "text/markdown",
        pinned: false,
        updatedAt: 0,
      })),
    ),
    read: (path) => Effect.sync(() => stored.get(path) ?? null),
    write: (path, content) =>
      Effect.sync(() => {
        stored.set(path, content);

        return null;
      }),
  };

  const call = (name: string, args: Readonly<Record<string, string | number>>) =>
    Effect.runPromise(
      callTool(deps, { name, arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  return { stored, call };
};

it("reads a long file in parts, and says when a file is not text", async () => {
  const { call } = setup();

  expect((await call("files_read", { path: "notes/plan.md" })).text).toContain("offset 50000");
  expect((await call("files_read", { path: "notes/plan.md", offset: 50_000 })).text).toMatch(
    /of 50010\.\]\nx{10}$/,
  );
  expect((await call("files_read", { path: "logo.png" })).isError).toBe(true);
  expect((await call("files_list", { folder: "notes" })).text).not.toContain("logo.png");
});

it("saves a file, but never one that changes how agents run", async () => {
  const { stored, call } = setup();

  expect((await call("files_write", { path: "a/b.md", content: "hi" })).isError).toBe(false);
  expect(stored.get("a/b.md")).toBe("hi");

  for (const path of [".claude/settings.json", "/.claude/skills/x/SKILL.md", "a/../.claude/x"])
    expect((await call("files_write", { path, content: "{}" })).isError).toBe(true);

  expect(stored.size).toBe(3);
});
