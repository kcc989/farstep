import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "farstep-end-"));
const script = join(dir, "end-turn");

// Outside the package, as in the image: here Node reads a file with no extension as a module.
copyFileSync(new URL("../../workspace/bin/end-turn", import.meta.url), script);

interface Call {
  readonly tool_name?: string;
  readonly tool_input?: {
    readonly last?: boolean;
    readonly question?: boolean;
    readonly outcome?: string;
  };
  readonly transcript_path?: string;
}

interface Settings {
  readonly hooks?: { readonly Stop: ReadonlyArray<string> };
  readonly enabledPlugins?: Readonly<Record<string, boolean>>;
}

/** What Claude Code writes in its conversation when a goal is set, judged or cleared. */
const status = (met: boolean) =>
  JSON.stringify({ type: "attachment", attachment: { type: "goal_status", met } });

/** Whether the turn ends after the call. */
const ends = (call: Call = {}, settings: Settings = {}) => {
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(settings));

  const run = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir },
    input: JSON.stringify({
      cwd: dir,
      tool_name: "mcp__project__work_report",
      tool_input: {},
      ...call,
    }),
  });

  expect(run.status).toBe(0);

  return run.stdout.includes('"continue":false');
};

it("ends a turn after its report", () => {
  expect(ends()).toBe(true);
});

it("ends a turn after another call when the agent says so, with or without words to the owner", () => {
  const call = { tool_name: "mcp__project__start_thread" };

  expect(ends({ ...call, tool_input: { last: true } })).toBe(true);
  expect(ends({ ...call, tool_input: {} })).toBe(false);
});

it("leaves the end of finished work to /goal until the goal is met", () => {
  const transcript_path = join(dir, "conversation.jsonl");

  const endsWith = (outcome: string, ...lines: ReadonlyArray<string>) => {
    writeFileSync(transcript_path, `${lines.join("\n")}\n{"type":"user"}\n`);

    return ends({ transcript_path, tool_input: { outcome } });
  };

  expect(endsWith("done", status(false))).toBe(false);
  expect(endsWith("blocked", status(false))).toBe(true);
  expect(endsWith("done", status(false), status(true))).toBe(true);
});

it("leaves the turn to a project that has a Stop hook or plugins", () => {
  expect(ends({}, { hooks: { Stop: [] } })).toBe(false);
  expect(ends({}, { enabledPlugins: { "checks@acme": true } })).toBe(false);
});
