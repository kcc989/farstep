import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import type { ArtifactBlock } from "./Artifacts.ts";
import { callTool, type Deps } from "./ArtifactsMcp.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

it("saves a whole page, and tells an agent whose call was cut off to write a shorter one", async () => {
  const saved: Array<ArtifactBlock> = [];
  const unused = Effect.die("not used");

  const deps: Deps = {
    kind: Effect.succeed("chat"),
    page: () => unused,
    write: (block) =>
      Effect.sync(() => {
        saved.push(block);

        return { ok: true, text: "Saved." };
      }),
    writeDocument: () => unused,
    reply: () => unused,
    edit: () => unused,
    open: () => unused,
    use: () => unused,
    run: () => unused,
    tab: () => unused,
  };

  const write = (
    args: Partial<Pick<ArtifactBlock, "title" | "html">> & { artifact?: string; tools?: string },
  ) =>
    Effect.runPromise(
      callTool(deps, { name: "page_write", arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  expect((await write({})).text).toContain("cut off");
  expect((await write({ title: "Books", artifact: "books" })).text).toContain("cut off");
  expect(saved).toEqual([]);

  const done = await write({
    title: "Books",
    artifact: "books",
    html: "<p>Hi</p>",
    tools: "Lore/search",
  });

  expect(done.isError).toBe(false);
  expect(saved).toEqual([
    { id: "books", title: "Books", html: "<p>Hi</p>", tools: [{ server: "Lore", tool: "search" }] },
  ]);
});
