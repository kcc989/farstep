import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import * as Git from "./Git.ts";
import { appendTo } from "./Memory.ts";
import * as MemoryRepo from "./MemoryRepo.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

type Read = "log" | "readFile" | "list" | "readTree";

interface State {
  broken: Read | null;
  pushes: number;
}

const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(RuntimeContext, testContext)));

const COMMIT = { hash: "b".repeat(40), treeHash: "c".repeat(40) };

/** Artifacts with one file, or empty. The read named in `broken` fails; `pushes` counts writes. */
const setup = (file: string | null) => {
  const state: State = { broken: null, pushes: 0 };

  const answer = <A>(read: Read, value: A) =>
    Effect.suspend(() =>
      state.broken === read
        ? Effect.fail(Object.assign(new Error("Artifacts is away"), { code: "INTERNAL_ERROR" }))
        : Effect.succeed(value),
    );

  const repo = {
    raw: {
      readTree: () =>
        state.broken === "list"
          ? Promise.reject(new Error("Artifacts is away"))
          : Promise.resolve(
              file === null ? null : { entries: [{ type: "blob", path: "MEMORY.md" }] },
            ),
    },
    log: () => answer("log", file === null ? [] : [COMMIT]),
    readFile: () => answer("readFile", file === null ? null : new Blob([file])),
    readTree: () =>
      answer("readTree", [{ name: "MEMORY.md", mode: "100644", hash: "a".repeat(40) }]),
    info: () => Effect.succeed({ remote: "https://git.test/general" }),
    createToken: () => Effect.succeed({ id: "t", plaintext: "t" }),
    revokeToken: () => Effect.succeed(true),
  };

  vi.stubGlobal("fetch", () => {
    state.pushes += 1;

    return Promise.resolve(
      new Response(new Blob([Git.pktLine("unpack ok\n"), Git.pktLine("ok refs/heads/main\n")])),
    );
  });

  // SAFETY: the calls above are all that MemoryRepo makes of a client.
  const client = { get: () => Effect.succeed(repo) } as never;

  return { state, open: () => run(MemoryRepo.open(client, null, Effect.succeed([]))) };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("starts an empty memory, and never one that it could not read", async () => {
  const empty = setup(null);

  await empty.open();
  expect(empty.state.pushes).toBe(1);

  const full = setup("- Short replies\n");

  full.state.broken = "log";
  await expect(full.open()).rejects.toThrow("Artifacts is away");
  expect(full.state.pushes).toBe(0);
});

it("writes nothing when a read inside a change fails", async () => {
  const { open, state } = setup("- Short replies\n");
  const repo = await open();

  const append = () =>
    run(
      repo.change(
        ["MEMORY.md"],
        (current) =>
          Effect.map(repo.list, () => [
            {
              path: "MEMORY.md",
              content: appendTo(current.get("MEMORY.md") ?? null, "- No emoji"),
            },
          ]),
        "append to MEMORY.md",
        MemoryRepo.OWNER,
      ),
    );

  for (const read of ["log", "readFile", "list", "readTree"] as const) {
    state.broken = read;
    await expect(append()).rejects.toThrow("Artifacts is away");
  }

  expect(state.pushes).toBe(0);

  state.broken = null;
  await append();
  expect(state.pushes).toBe(1);
});
