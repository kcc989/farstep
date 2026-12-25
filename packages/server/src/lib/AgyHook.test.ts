import { expect, it } from "vitest";
import type * as Schema from "effect/Schema";
import { callOf, outputOf, stepOf } from "./AgyHook.ts";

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

const step = (name: string, input: Schema.JsonObject) => {
  const { name: shown, input: raw } = stepOf(name, input);

  return [shown, JSON.parse(raw)];
};

it("names a step as the other agents do", () => {
  expect(step("read_file", { Path: "/workspace/a" })).toEqual(["read", { path: "/workspace/a" }]);
  // An older version of the CLI, which sent text as JSON again.
  expect(step("write_to_file", { TargetFile: '"/workspace/b"' })).toEqual([
    "write",
    { path: "/workspace/b" },
  ]);
  expect(step("search_web", { query: "tides" })).toEqual(["search_web", { query: "tides" }]);
  expect(
    step("call_mcp_tool", {
      ServerName: "project",
      ToolName: "work_report",
      Arguments: { outcome: "done" },
    }),
  ).toEqual(["mcp__project__work_report", { outcome: "done" }]);
});

it("starts the output of a command with its exit code, but not with a code that it printed", () => {
  expect(
    outputOf("run_command", "Duration: 4s\nCommand exited with code 0.\n\nCommand output:\na\r\n"),
  ).toBe("exit 0\nDuration: 4s\na\n");
  expect(
    outputOf("run_command", "Still running.\n\nCommand output:\nCommand exited with code 1.\n"),
  ).toBe("Still running.\n\nCommand output:\nCommand exited with code 1.\n");
});
