import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "farstep-end-"));
const script = join(dir, "end-turn");

// Outside the package, as in the image: here Node reads a file with no extension as a module.
copyFileSync(new URL("../../workspace/bin/end-turn", import.meta.url), script);

interface Block {
  readonly type: string;
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
}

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

const said = (id: string, block: Block) =>
  JSON.stringify({ type: "assistant", message: { id, content: [block] } });

const REPORT = { type: "tool_use", id: "call_1", name: "mcp__project__work_report" };

const TEXT = { type: "text", text: "Both bugs are fixed." };

/** What Claude Code writes in its conversation when a goal is set, judged or cleared. */
const status = (met: boolean) =>
  JSON.stringify({ type: "attachment", attachment: { type: "goal_status", met } });

/** Whether the turn ends after the call, with these lines of the CLI before it. */
const ends = (lines: ReadonlyArray<string>, call: Call = {}, settings: Settings = {}) => {
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "turn-1.jsonl"), `${lines.join("\n")}\n`);

  const run = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir, FARSTEP_TURN_DIR: dir },
    input: JSON.stringify({
      cwd: dir,
      tool_name: REPORT.name,
      tool_use_id: "call_1",
      tool_input: {},
      ...call,
    }),
  });

  expect(run.status).toBe(0);

  return run.stdout.includes('"continue":false');
};

it("ends a turn after its report", () => {
  expect(ends([said("m1", REPORT)])).toBe(true);
});

it("ends a turn after another call only when the agent says so and has told the owner", () => {
  const call = { tool_name: "mcp__project__thread_start", tool_input: { last: true } };
  const lines = [said("m1", TEXT), said("m1", REPORT)];

  expect(ends(lines, call)).toBe(true);
  expect(ends(lines, { ...call, tool_input: {} })).toBe(false);
  expect(ends([said("m1", TEXT), said("m2", REPORT)], call)).toBe(false);
});

it("ends a turn that only passed on a question, with no words to the owner", () => {
  const call = { tool_name: "mcp__project__thread_message" };
  const lines = [said("m1", REPORT)];

  expect(ends(lines, { ...call, tool_input: { last: true, question: true } })).toBe(true);
  expect(ends(lines, { ...call, tool_input: { question: true } })).toBe(false);
});

it("leaves the end of finished work to /goal until the goal is met", () => {
  const transcript_path = join(dir, "conversation.jsonl");

  const endsWith = (outcome: string, ...lines: ReadonlyArray<string>) => {
    writeFileSync(transcript_path, `${lines.join("\n")}\n{"type":"user"}\n`);

    return ends([said("m1", REPORT)], { transcript_path, tool_input: { outcome } });
  };

  expect(endsWith("done", status(false))).toBe(false);
  expect(endsWith("blocked", status(false))).toBe(true);
  expect(endsWith("done", status(false), status(true))).toBe(true);
});

it("leaves the turn to a project that has a Stop hook or plugins", () => {
  const lines = [said("m1", REPORT)];

  expect(ends(lines, {}, { hooks: { Stop: [] } })).toBe(false);
  expect(ends(lines, {}, { enabledPlugins: { "checks@acme": true } })).toBe(false);
});
