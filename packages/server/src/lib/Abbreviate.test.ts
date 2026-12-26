import { spawnSync } from "node:child_process";
import { Entry } from "@farstep/contract/Thread";
import { describe, expect, it } from "vitest";
import { AgentEvent } from "../adapter/Adapter.ts";
import { eventsOfLine } from "../adapter/Cli.ts";
import { modelEventsOf } from "../adapter/Pi.ts";
import { abbreviated, TRANSCRIPT_LIMIT } from "./Abbreviate.ts";
import { commandScript, commandText } from "./WorkspaceTools.ts";

const VERDICT = "FAIL checkout — 3 tests failed";
const GAPS = /left out here/g;

/** A command as an agent runs it: about 40 KB, with characters of several bytes at each cut. */
const ran = (last: string, code: number) => {
  const script = commandScript(
    crypto.randomUUID(),
    `printf 'x'; for i in $(seq 1 4000); do printf 'aaaaaa😀'; done; printf '\\n%s\\n' '${last}'; exit ${code}`,
  );

  const out = spawnSync("sh", ["-c", script], { encoding: "utf8" });

  return commandText({ exitCode: out.status ?? -1, output: out.stdout });
};

const failed = ran(VERDICT, 1);
const log = /whole output is in (\S+)\]/.exec(failed)?.[1] ?? "no log";

describe("text that is too long for its place", () => {
  it("holds every limit, divides no character and gives the same again", () => {
    for (const text of [failed, "😀".repeat(300), `exit 1\n${"é😀".repeat(200)}`])
      for (let limit = 0; limit < 420; limit += 1) {
        const short = abbreviated(text, limit);

        expect(short.length).toBeLessThanOrEqual(limit);
        expect(short.isWellFormed()).toBe(true);
        expect(abbreviated(short, limit)).toBe(short);
      }
  });
});

/** The result as each way to run an agent puts it in the transcript. */
const stored = {
  Pi: (output: string, isError: boolean) =>
    modelEventsOf(
      {
        model: [
          {
            role: "toolResult",
            toolCallId: "c1",
            toolName: "bash",
            content: [{ type: "text", text: output }],
            isError,
            timestamp: 0,
          },
        ],
      },
      null,
    ),
  "Claude Code": (output: string, isError: boolean) =>
    eventsOfLine(
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "c1", content: output, is_error: isError }],
        },
      }),
    ),
  Antigravity: (output: string, isError: boolean) =>
    eventsOfLine(
      JSON.stringify({
        type: "tool_result",
        tool_id: "c1",
        status: isError ? "error" : "success",
        output,
      }),
    ),
};

describe.each(Object.entries(stored))("a long result of %s", (_name, store) => {
  const entryOf = (output: string, isError: boolean) => {
    const [event, ...others] = store(output, isError);

    expect(others).toEqual([]);

    if (event === undefined || !AgentEvent.guards.ToolResult(event)) throw new Error("no result");

    expect(event).toMatchObject({ callId: "c1", isError });

    return Entry.cases.ToolResult.make({
      id: "",
      at: 0,
      callId: event.callId,
      output: event.output,
      isError: event.isError,
    });
  };

  it("has its status, its log and its verdict in the transcript", () => {
    const { output } = entryOf(failed, true);

    // The shell's own cut leaves more than a transcript keeps.
    expect(failed.length).toBeGreaterThan(TRANSCRIPT_LIMIT);
    expect(output).toContain(log);
    expect(output.match(GAPS)).toHaveLength(1);

    expect(output.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(output.isWellFormed()).toBe(true);
    expect(output.startsWith("exit 1\n")).toBe(true);
    expect(output.endsWith(`${VERDICT}\n`)).toBe(true);
  });
});
