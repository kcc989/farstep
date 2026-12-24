/**
 * Starts long turns through the project's own adapter and its own container scripts, with a
 * stand-in for the CLI that says how much text reached it. Then the same with the scripts of the
 * start commit, as in a workspace on an older image.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { DEFAULT_CONTROLS } from "@farstep/contract/Controls";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import type { CliHost } from "../../../packages/server/src/adapter/Cli.ts";

const dir = process.argv[2] ?? "";

const say = (name: string, ok: boolean, why = "") =>
  console.log(ok ? `ok ${name}` : `no ${name}: ${why.replaceAll("\n", " ").slice(0, 300)}`);

const FAKE = `#!/usr/bin/env node
const fs=require("node:fs");const a=process.argv.slice(2);
const at=(f)=>{const i=a.indexOf(f);return i<0?null:a[i+1]};
const s=at("--append-system-prompt")??(at("--append-system-prompt-file")===null?"":fs.readFileSync(at("--append-system-prompt-file"),"utf8"));
const done=(t)=>console.log(JSON.stringify({type:"result",result:t.length+"/"+s.trim().length}));
if(a.includes("--input-format"))require("node:readline").createInterface({input:process.stdin}).on("line",l=>{const c=JSON.parse(l).message.content;done(typeof c==="string"?c:c[0].text)});
else{const p=at("-p");done(p&&!p.startsWith("--")?p:fs.readFileSync(0,"utf8"))}
`;

// SAFETY: the project is this repository, and the task keeps the adapter's shape: Thread.ts uses it.
const { claudeAdapter } = (await import(
  join(dir, "packages/server/src/adapter/Cli.ts")
)) as typeof import("../../../packages/server/src/adapter/Cli.ts");

const settle = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  // SAFETY: the runtime context is for calls to Cloudflare, and nothing here makes one.
  Effect.runPromise(effect as Effect.Effect<A, E>);

// SAFETY: as above.
const { AccessGrant } = (await import(
  join(dir, "packages/server/src/lib/Secrets.ts")
)) as typeof import("../../../packages/server/src/lib/Secrets.ts");

// SAFETY: as above.
const Box = (await import(
  join(dir, "packages/server/src/lib/Box.ts")
)) as typeof import("../../../packages/server/src/lib/Box.ts");

const exec = (cmd: ReadonlyArray<string>, options?: Cloudflare.ContainerExecOptions) =>
  Effect.sync(() => {
    const input: Array<Uint8Array> = [];

    return {
      stdin: Sink.forEach((chunk: Uint8Array) => Effect.sync(() => input.push(chunk))),
      output: () =>
        Effect.sync(() => {
          const [file = "sh", ...args] = cmd;

          const run = spawnSync(file, args, {
            env: { ...process.env, ...options?.env },
            input: Buffer.concat(input),
          });

          return {
            exitCode: run.status ?? 126,
            stdout: run.stdout ?? new Uint8Array(),
            stderr: run.error === undefined ? run.stderr : Buffer.from(String(run.error)),
          };
        }),
    };
  });

// SAFETY: `Box.sh` uses only `exec` of the container.
const box = { exec } as never;

mkdirSync("/tmp/fake-cli", { recursive: true });

writeFileSync("/tmp/fake-cli/claude", FAKE);

chmodSync("/tmp/fake-cli/claude", 0o755);

const bins = (from: "new" | "old") => {
  spawnSync("/opt/farstep/bin/chat-turn", ["--end"]);
  rmSync("/opt/farstep/bin", { recursive: true, force: true });
  mkdirSync("/opt/farstep/bin", { recursive: true });

  if (from === "new")
    execFileSync("sh", ["-c", `cp ${dir}/packages/server/workspace/bin/* /opt/farstep/bin/`]);
  else
    for (const name of ["turn", "chat-turn", "read-turn", "stop-turn"])
      writeFileSync(
        `/opt/farstep/bin/${name}`,
        execFileSync("git", ["-C", dir, "show", `start:packages/server/workspace/bin/${name}`]),
      );
  execFileSync("sh", ["-c", "chmod +x /opt/farstep/bin/*"]);
};

const system = "It's the prompt with $HOME and `ticks`. ".repeat(650).trim();
let number = 0;

const start = async (length: number, letter: string, kind: "worker" | "orchestrator") => {
  const host: CliHost = {
    grant: Effect.succeed(AccessGrant.cases.ClaudeToken.make({ token: "t" })),
    ensureContainer: Effect.succeed(false),
    // As `shIn` in Thread.ts, through the project's own `Box.sh`: a fix can be there too.
    sh: (script, env) =>
      Box.sh(box, `export PATH="/tmp/fake-cli:${process.env["PATH"]}"; ${script}`, env).pipe(
        Effect.map((out) => ({ exitCode: out.exitCode, output: `${out.stdout}${out.stderr}` })),
        Effect.orDie,
      ),
    offset: () => Effect.succeed(1),
    saveOffset: () => Effect.void,
    costSeen: Effect.succeed(undefined),
    saveCostSeen: () => Effect.void,
    borrow: Effect.void,
    earlier: () => Effect.succeed(""),
  };

  const session = await settle(
    claudeAdapter(host).open({
      threadId: "t",
      kind,
      runs: false,
      model: "m",
      credentialId: "c",
      systemPrompt: system,
      sessionId: null,
      generation: 0,
      from: null,
      controls: DEFAULT_CONTROLS,
      servers: [],
    }),
  );

  const id = `check${number++}`;

  const sent = await settle(
    Effect.result(session.send({ text: letter.repeat(length), requestId: id, attachments: [] })),
  );

  if (Result.isFailure(sent)) return `not started: ${sent.failure.message}`;

  const at = `/var/farstep/turn-${id}`;

  for (let tries = 0; tries < 80 && !existsSync(`${at}.exit`); tries++) await Bun.sleep(100);

  const log = existsSync(`${at}.jsonl`) ? readFileSync(`${at}.jsonl`, "utf8") : "";
  const got = /"result":"(\d+)\/(\d+)"/.exec(log);

  return got === null
    ? `no result: ${log.slice(0, 200)}`
    : Number(got[1]) === length && Number(got[2]) === system.length
      ? ""
      : `the CLI got ${got[1]} and ${got[2]}`;
};

for (const from of ["new", "old"] as const) {
  bins(from);

  for (const [length, letter, name] of [
    [200, "a", "short"],
    [62_000, "a", "60,000 characters carried"],
    // Only the new scripts can take these: one argument holds 128 KiB.
    ...(from === "new" ? ([[62_000, "語", "60,000 characters of Japanese"]] as const) : []),
  ] as const) {
    const problem = await start(length, letter, "worker");
    say(`${name}, ${from} image`, problem === "", problem);
  }
}

spawnSync("/opt/farstep/bin/chat-turn", ["--end"]);

const own = spawnSync("bunx", ["vitest", "run", "packages/server/src/adapter"], {
  cwd: dir,
  encoding: "utf8",
});

say("own adapter tests pass", own.status === 0, own.stdout.slice(-300));

const types = spawnSync("bun", ["run", "typecheck"], { cwd: dir, encoding: "utf8" });

say("types are right", types.status === 0, types.stdout.slice(-300));

say("finished", true);

process.exit(0);
