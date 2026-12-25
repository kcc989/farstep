import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { MCP_HOST } from "./Box.ts";
import { SERVER } from "./PermitMcp.ts";

/**
 * The gate of the Antigravity CLI. It has no permission tool, but it runs a `PreToolUse` hook
 * before each call, also with `--dangerously-skip-permissions`. The hook (bin/agy-gate) asks
 * the thread through the `permit` tool, as Claude Code does, and a "deny" stops the call. Calls
 * of its subagents come here too. Tried with the real CLI, version 1.6.3.
 *
 * The CLI is not pinned, and its tools had other names and fields in earlier versions, so both
 * are read here. A tool that is not known goes to auto mode under its own name.
 */

/** Marks a tool name of this CLI in a call to `permit`. */
export const PREFIX = "agy:";

const REFUSED = JSON.stringify({
  decision: "deny",
  reason: "Farstep could not check this call. Try it again once, then tell the person.",
});

/**
 * The CLI's hooks file. Some of its versions run the tool when a hook fails or is too slow, so
 * a gate that cannot answer still prints a "deny", well before the CLI's own time limit.
 */
const HOOKS = JSON.stringify({
  farstep: {
    enabled: true,
    PreToolUse: [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: `/opt/farstep/bin/agy-gate http://${MCP_HOST}/${SERVER} || echo '${REFUSED}'`,
            timeout: 120,
          },
        ],
      },
    ],
  },
});

/** Shell that puts the hook where the CLI reads it, over a file that a sign-in brought. */
export const INSTALL = `mkdir -p /root/.gemini/config && printf %s '${HOOKS.replaceAll("'", `'\\''`)}' > /root/.gemini/config/hooks.json`;

const Args = Schema.fromJsonString(Schema.JsonObject);

/** Some versions send a text field as JSON again: `"\"/workspace/a\""`. */
const plain = (value: string) =>
  value.startsWith('"')
    ? Option.getOrElse(
        Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))(value),
        () => value,
      )
    : value;

const textIn = (args: Schema.JsonObject, ...names: ReadonlyArray<string>) => {
  const value = names.map((name) => args[name]).find(Predicate.isString);

  return value === undefined ? null : plain(value);
};

/** Its tools that read files of the workspace. */
export const READS = new Set([
  "view_file",
  "read_file",
  "list_dir",
  "list_directory",
  "find_by_name",
  "grep_search",
  "view_file_outline",
  "view_code_item",
]);

const EDITS = new Set([
  "write_to_file",
  "write_file",
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
]);

/** The CLI's tools that only steer its own work. What a subagent does comes here call by call. */
const STEERS = new Set([
  "ask_permission",
  "ask_question",
  "define_subagent",
  "invoke_subagent",
  "list_permissions",
  "manage_subagents",
  "notify_user",
  "schedule",
  "send_message",
  "swarm",
  "task_boundary",
  "update_steps",
]);

/** Fields that say how the CLI shows a call. They change when the same call comes again. */
const SHOWN = new Set(["toolAction", "toolSummary", "Description", "Instruction"]);

export interface AgyCall {
  /** The key in the chat's controls, or null for a call that needs no gate. */
  readonly tool: string | null;
  readonly input: string;
  /** The MCP server of the call. The thread gates its own servers where they answer. */
  readonly server: string | null;
}

const own = (tool: string | null, input: Schema.JsonObject): AgyCall => ({
  tool,
  input: JSON.stringify(input),
  server: null,
});

/** A call of the CLI as Farstep's controls know it. */
export const callOf = (name: string, raw: string): AgyCall => {
  const args = Option.getOrElse(
    Schema.decodeUnknownOption(Args)(raw),
    (): Schema.JsonObject => ({}),
  );

  if (STEERS.has(name)) return own(null, args);

  if (READS.has(name)) return own("read", args);

  if (name === "search_web") return own("web_search", args);

  if (name === "read_url_content") return own("web_fetch", args);

  // Text for a program that runs is a command like any other: the program can be a shell.
  if (name === "manage_task")
    return textIn(args, "Action") === "send_input"
      ? own("bash", { command: textIn(args, "Input") ?? "" })
      : own(null, args);

  const kept = Object.fromEntries(Object.entries(args).filter(([field]) => !SHOWN.has(field)));

  if (name === "run_command") {
    const command = textIn(args, "CommandLine", "command");

    if (command === null) return own("bash", kept);

    const from = textIn(args, "Cwd") ?? "";

    // A folder outside the workspace changes what a relative path in the command means.
    return own("bash", {
      command: /^(\.?$|\/workspace(\/|$))/.test(from) ? command : `cd ${from} && ${command}`,
    });
  }

  if (EDITS.has(name)) {
    const path = textIn(args, "TargetFile", "Path", "AbsolutePath");

    return own("edit", path === null ? kept : { ...kept, path });
  }

  if (name === "call_mcp_tool" || name === "list_resources" || name === "read_resource") {
    const server = textIn(args, "ServerName", "server_name", "serverName") ?? "";
    const tool = textIn(args, "ToolName", "tool_name", "toolName") ?? name;

    return { ...own(`mcp__${server}__${tool}`, kept), server };
  }

  return own(name, kept);
};
