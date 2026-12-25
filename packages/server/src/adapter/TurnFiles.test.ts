import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { resolveControls } from "@farstep/contract/Controls";
import { AccessGrant } from "../lib/Secrets.ts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { afterAll, expect, it } from "vitest";
import { AgentEvent, type TurnInput } from "./Adapter.ts";
import { claudeAdapter, type CliHost } from "./Cli.ts";

/* The adapter with the real scripts of the workspace, and a CLI that says all it was told. */

const FAKE = `#!${process.execPath}
const heard = [];
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  heard.push(JSON.parse(raw).message.content[0].text);
  const result = heard.join(", ");
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result }) + "\\n");
});
`;

const dir = mkdtempSync(join(tmpdir(), "farstep-files-"));
const bin = join(dir, "bin");
const env = { ...process.env, FARSTEP_TURN_DIR: dir, PATH: `${bin}:${process.env["PATH"]}` };

mkdirSync(bin);

for (const name of ["chat-turn", "read-turn", "stop-turn"]) {
  copyFileSync(new URL(`../../workspace/bin/${name}`, import.meta.url), join(bin, name));
  chmodSync(join(bin, name), 0o755);
}

writeFileSync(join(bin, "claude"), FAKE, { mode: 0o755 });

writeFileSync(join(dir, "cwd"), dir);

afterAll(() => {
  execFileSync(join(bin, "chat-turn"), ["--end"], { env });
});

const makeHost = () => {
  const offsets = new Map<string, number>();

  const host: CliHost = {
    grant: Effect.succeed(AccessGrant.cases.ClaudeToken.make({ token: "t" })),
    ensureContainer: Effect.succeed(false),
    sh: (script, more) =>
      Effect.sync(() => {
        const here = script.replaceAll("/var/farstep", dir).replaceAll("/opt/farstep/bin", bin);

        const out = spawnSync("sh", ["-c", here], { env: { ...env, ...more }, encoding: "utf8" });

        return { exitCode: out.status ?? 1, output: `${out.stdout}${out.stderr}` };
      }),
    offset: (id) => Effect.sync(() => offsets.get(id) ?? 1),
    saveOffset: (id, line) => Effect.sync(() => void offsets.set(id, line)),
    costSeen: Effect.succeed(undefined),
    saveCostSeen: () => Effect.void,
    earlier: () => Effect.succeed(""),
  };

  return host;
};

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

// Ids of Farstep's own messages name a repository, so they have a slash.
it.each(["review:thr_1:verify:acme/app:1", "ci:acme/app#9:1766592000000", "plain"])(
  "runs a turn with the id %s, and finds it again",
  async (requestId) => {
    const input: TurnInput = { requestId, text: `work on ${requestId}`, attachments: [] };

    const turn = Effect.gen(function* () {
      const host = makeHost();

      const open = claudeAdapter(host).open({
        threadId: "thr_1",
        kind: "worker",
        runs: false,
        model: "m",
        credentialId: "c",
        systemPrompt: "",
        sessionId: null,
        generation: 0,
        from: null,
        controls: resolveControls(),
        servers: [],
      });

      const first = yield* open;

      yield* first.send(input);

      const events = yield* Stream.runCollect(first.stream);

      // Another object takes the turn over: it reads the same log and starts nothing.
      const second = yield* open;

      yield* second.resume(input);

      return { events: [...events], again: [...(yield* Stream.runCollect(second.stream))] };
    });

    const { events, again } = await Effect.runPromise(
      turn.pipe(Effect.provideService(RuntimeContext, testContext)),
    );

    for (const seen of [events, again])
      expect(seen.filter(AgentEvent.guards.TurnEnded)).toMatchObject([{ error: null }]);
  },
  20_000,
);

/** One turn of a new conversation, and what the CLI wrote in it. */
const say = (text: string, generation: number) =>
  Effect.gen(function* () {
    const session = yield* claudeAdapter(makeHost()).open({
      threadId: "thr_1",
      kind: "worker",
      runs: false,
      model: "m",
      credentialId: "c",
      systemPrompt: "",
      sessionId: null,
      generation,
      from: null,
      controls: resolveControls(),
      servers: [],
    });

    yield* session.send({ requestId: `new-${generation}`, text, attachments: [] });
    yield* Stream.runDrain(session.stream);

    return readFileSync(join(dir, `turn-new-${generation}.jsonl`), "utf8");
  }).pipe(Effect.provideService(RuntimeContext, testContext), Effect.runPromise);

it("starts a new conversation without what the open process heard before", async () => {
  expect(await say("taken back", 0)).toContain("taken back");

  // A rewind to the first message: the thread has no session to copy.
  const after = await say("other way", 1);

  expect(after).toContain("other way");
  expect(after).not.toContain("taken back");
}, 20_000);
