import { expect, it } from "vitest";
import type * as Schema from "effect/Schema";
import { callOf } from "./AgyHook.ts";

const call = (name: string, input: Schema.JsonObject) => {
  const { tool, input: raw, server } = callOf(name, JSON.stringify(input));

  return { tool, input: JSON.parse(raw), server };
};

it("knows the shell and file tools by the keys of the controls", () => {
  expect(call("run_command", { CommandLine: "ls", toolSummary: "Look" })).toEqual({
    tool: "bash",
    input: { command: "ls" },
    server: null,
  });
  expect(call("run_command", { CommandLine: "rm -r a", Cwd: "/etc" }).input).toEqual({
    command: "cd /etc && rm -r a",
  });
  expect(call("write_file", { Path: "/workspace/a", Content: "x" })).toEqual({
    tool: "edit",
    input: { path: "/workspace/a", Path: "/workspace/a", Content: "x" },
    server: null,
  });
  // An older version of the CLI, which sent text as JSON again.
  expect(call("write_to_file", { TargetFile: '"/etc/a"' }).input.path).toBe("/etc/a");
});

it("takes text for a running program as a command", () => {
  expect(call("manage_task", { Action: "send_input", Input: "rm -r /" })).toMatchObject({
    tool: "bash",
    input: { command: "rm -r /" },
  });
  expect(call("manage_task", { Action: "list" }).tool).toBeNull();
});

it("names the server of an MCP call, and keeps the name of a tool it does not know", () => {
  expect(
    call("call_mcp_tool", { ServerName: "linear", ToolName: "get", Arguments: {} }),
  ).toMatchObject({ tool: "mcp__linear__get", server: "linear" });
  expect(call("run_workflow", { Script: "x" }).tool).toBe("run_workflow");
});
