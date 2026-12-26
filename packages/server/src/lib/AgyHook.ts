import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { MCP_HOST, quote } from "./Box.ts";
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

/** Gives the agent the messages that come during its turn. */
const MAIL = "/opt/farstep/bin/agy-mail";

/** Shell that gives a running turn a message. It fails when the turn cannot take it. */
export const joinCommand = (turnId: string, messageId: string, prompt: string) =>
  `${MAIL} --join ${quote(turnId)} ${quote(messageId)} ${quote(prompt)}`;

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
    PreInvocation: [{ type: "command", command: MAIL, timeout: 30 }],
    // It answers only when what runs in the background ended, or a message came.
    Stop: [{ type: "command", command: MAIL, timeout: 1800 }],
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
const READS = new Set([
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

/** Its tools under the names that Farstep and its apps know, for the steps in the chat. */
const STEPS = new Map([
  ["view_file", "read"],
  ["read_file", "read"],
  ["view_file_outline", "read"],
  ["view_code_item", "read"],
  ["list_dir", "ls"],
  ["list_directory", "ls"],
  ["grep_search", "grep"],
  ["find_by_name", "glob"],
  ["write_to_file", "write"],
  ["write_file", "write"],
  ["edit_file", "edit"],
  ["replace_file_content", "edit"],
  ["multi_replace_file_content", "edit"],
]);

/** The fields that say what a step touches, by the names that the apps look for. */
const FIELDS = new Map([
  ["Path", "path"],
  ["AbsolutePath", "path"],
  ["TargetFile", "path"],
  ["DirectoryPath", "path"],
  ["SearchPath", "path"],
  ["SearchDirectory", "path"],
  ["Query", "pattern"],
  ["Pattern", "pattern"],
  ["Url", "url"],
]);

/** A call of the CLI as a step in the chat, like the same call of the other agents. */
export const stepOf = (name: string, args: Schema.JsonObject) => {
  const call = callOf(name, JSON.stringify(args));

  if (name === "run_command") return { name: "bash", input: call.input };

  if (call.server !== null && call.tool !== null)
    return { name: call.tool, input: JSON.stringify(args["Arguments"] ?? args) };

  return {
    name: STEPS.get(name) ?? name,
    input: JSON.stringify(
      Object.fromEntries(
        Object.entries(args)
          .filter(([field]) => !SHOWN.has(field))
          .map(([field, value]) => [
            FIELDS.get(field) ?? field,
            Predicate.isString(value) ? plain(value) : value,
          ]),
      ),
    ),
  };
};

const EXIT = /^Command exited with code (\d+)\.\n*/m;

const OUTPUT = "Command output:\n";

/** What a tool gave. A command's starts with "exit 1", as from Farstep's own shell. */
export const outputOf = (name: string, text: string) => {
  if (name !== "run_command") return text;

  const lines = text.replaceAll("\r\n", "\n");
  const at = lines.indexOf(OUTPUT);
  const head = at === -1 ? lines : lines.slice(0, at);
  const code = EXIT.exec(head)?.[1];

  // Without a code the command still runs, and the CLI says so.
  return code === undefined
    ? lines
    : `exit ${code}\n${head.replace(EXIT, "")}${at === -1 ? "" : lines.slice(at + OUTPUT.length)}`;
};
