import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CODE_KEY } from "./CodeMode.ts";

/**
 * The calls that auto mode lets through with no model: they read, or they do the normal work of
 * a project inside its workspace. This list has to be sure, not complete. Every call that it
 * does not know goes to the model (AutoMode.ts), so a doubt here costs a second and no safety.
 */

/** Farstep's own servers, whose tools have rules of their own (docs/agent-tools.md). */
export const OWN_SERVERS = new Set(["memory", "cards", "farstep", "files", "artifacts", "project"]);

/**
 * Keys that are safe whatever their input: they read, they pass a gate of their own (a web
 * page's address), or each call that they lead to comes to this check by itself.
 */
const SAFE_KEYS = new Set([
  "read",
  "web_search",
  "web_fetch",
  CODE_KEY,
  "task",
  "Task",
  "Agent",
  "Skill",
  "TodoWrite",
  "ToolSearch",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
]);

/* ---------- Shell commands ---------- */

/** One command of a shell line: its words, and the files that it writes with `>`. */
interface Simple {
  readonly words: ReadonlyArray<string>;
  readonly writes: ReadonlyArray<string>;
}

/**
 * Split a shell line into its commands. Null for all that takes more than words and quotes to
 * understand: a substitution, a heredoc, a group, a loop.
 */
export const commandsOf = (line: string): ReadonlyArray<Simple> | null => {
  const out: Array<Simple> = [];
  let words: Array<string> = [];
  let writes: Array<string> = [];
  let word: string | null = null;
  let quote: string | null = null;
  let toFile = false;
  let broken = false;

  const endWord = () => {
    if (word === null) return;

    if (toFile) writes.push(word);
    else words.push(word);

    word = null;
    toFile = false;
  };

  const endCommand = () => {
    endWord();

    // A `>` with no file after it.
    if (toFile) broken = true;

    if (words.length > 0 || writes.length > 0) out.push({ words, writes });

    words = [];
    writes = [];
  };

  for (let at = 0; at < line.length; at += 1) {
    const char = line.charAt(at);
    const next = line.charAt(at + 1);

    if (quote === "'") {
      if (char === "'") quote = null;
      else word = (word ?? "") + char;

      continue;
    }

    // A substitution runs a command of its own, inside double quotes too.
    if (char === "`" || (char === "$" && (quote === null ? /[({['"]/ : /[({[]/).test(next)))
      return null;

    if (char === "\\") {
      if (next !== "\n") word = (word ?? "") + next;

      at += 1;
      continue;
    }

    if (quote === '"') {
      if (char === '"') quote = null;
      else word = (word ?? "") + char;

      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
      continue;
    }

    if ("(){}<".includes(char)) return null;

    if (char === "#" && word === null) {
      const end = line.indexOf("\n", at);

      if (end === -1) break;

      at = end - 1;
      continue;
    }

    if (char === ">") {
      // The number of a stream, as in `2>`, is not a word of the command.
      if (word !== null && /^\d$/.test(word)) word = null;

      endWord();

      if (next === ">") at += 1;

      if (line.charAt(at + 1) === "&") {
        const stream = /^&\d/.exec(line.slice(at + 1));

        if (stream === null) return null;

        at += 2;
        continue;
      }

      toFile = true;
      continue;
    }

    if (char === "&" && next === ">") {
      endWord();
      continue;
    }

    if (";|&\n".includes(char)) {
      endCommand();
      continue;
    }

    if (/\s/.test(char)) endWord();
    else word = (word ?? "") + char;
  }

  endCommand();

  return quote !== null || broken ? null : out;
};

/** Places where a secret, a sign-in or the state of another process can be. */
const PRIVATE =
  /(^|\/)(proc|sys)\/|\.env\b|credential|secret|token|password|id_rsa|id_ed25519|\.pem\b|\.key\b|\.netrc|\.npmrc|\.ssh|\.aws|\.gemini|\.claude|\.config|\.docker|\/etc\/(shadow|sudoers)|\/var\/farstep/i;

/** Commands that only read, with any options but the ones named. */
const READERS = new Map<string, RegExp | null>([
  ["ls", null],
  ["cat", null],
  ["head", null],
  ["tail", null],
  ["wc", null],
  ["grep", null],
  ["egrep", null],
  ["rg", /^--(pre|hostname-bin)/],
  ["find", /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)/],
  ["tree", /^-o/],
  ["cut", null],
  ["tr", null],
  ["diff", null],
  ["cmp", null],
  ["stat", null],
  ["file", /^(-C|--compile)/],
  ["du", null],
  ["df", null],
  ["ps", /^[a-z]*e/],
  ["pwd", null],
  ["echo", null],
  ["printf", null],
  ["which", null],
  ["test", null],
  ["[", null],
  ["true", null],
  ["false", null],
  ["basename", null],
  ["dirname", null],
  ["realpath", null],
  ["jq", null],
  ["sleep", null],
  ["wait", null],
  ["sort", /^(-[a-zA-Z]*o|--output|--compress-program)/],
]);

const GIT_READS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "describe",
  "merge-base",
  "shortlog",
  "fetch",
  "add",
  "commit",
]);

const git = (args: ReadonlyArray<string>) => {
  const own = args[0] === "-C" ? args.slice(2) : args;
  const [name = "", ...rest] = own;

  if (rest.some((arg) => /^--(output|upload-pack|ext-diff|open-files|amend)/.test(arg)))
    return false;

  if (name === "branch")
    return rest.every((arg) => /^(-a|-r|-v|-vv|--all|--list|--show-current)$/.test(arg));

  if (name === "switch" || name === "checkout")
    return rest.length === 2 && (rest[0] === "-c" || rest[0] === "-b");

  // A remote with an address of its own could be anyone's.
  if (name === "fetch") return rest.every((arg) => !/[:/]{2}|@|^-/.test(arg) || arg === "--prune");

  return GIT_READS.has(name);
};

/** Script names that build or check a project. A name such as `deploy` or `release` is not here. */
const SCRIPT =
  /^(test|tests|lint|typecheck|type-check|types|tsc|check|build|fmt|format)(:(unit|watch|fix|check|all|ci|types|web|server|client))?$/;

const CHECKERS = new Set([
  "vitest",
  "jest",
  "tsc",
  "eslint",
  "prettier",
  "oxlint",
  "oxfmt",
  "biome",
  "pytest",
  "ruff",
  "mypy",
]);

const packages = (args: ReadonlyArray<string>): boolean => {
  const [name = "", ...rest] = args;

  // What the project's own manifest names, from the registry that it uses.
  if (name === "install" || name === "ci" || name === "i")
    return rest.every((arg) => /^--(frozen-lockfile|silent|no-audit|no-fund|quiet)$/.test(arg));

  if (name === "run") return SCRIPT.test(rest[0] ?? "");

  if (name === "exec") return CHECKERS.has(rest[0] ?? "");

  return SCRIPT.test(name);
};

const CARGO = new Set(["build", "check", "test", "clippy", "fmt", "nextest", "tree", "metadata"]);

const GO = new Set(["build", "test", "vet", "fmt", "list", "version"]);

/** The workspace browser's commands that look and do not act on a page. */
const BROWSER_LOOKS = new Set(["snapshot", "screenshot", "resize", "text", "console", "wait"]);

/** Variables that change nothing but how a tool prints or which mode it runs in. */
const PLAIN_VARIABLE = /^(CI|NODE_ENV|FORCE_COLOR|NO_COLOR|TZ|LANG|LC_ALL)=[\w./:-]*$/;

const simpleIsSafe = ({ words, writes }: Simple): boolean => {
  if (!writes.every((path) => path === "/dev/null" || inWorkspace(path))) return false;

  const start = words.findIndex((item) => !PLAIN_VARIABLE.test(item));

  if (start === -1) return true;

  const [name = "", ...args] = words.slice(start);

  if (args.some((arg) => PRIVATE.test(arg))) return false;

  if (READERS.has(name)) {
    const refused = READERS.get(name) ?? null;

    return refused === null || !args.some((arg) => refused.test(arg));
  }

  switch (name) {
    case "timeout":
      return /^\d+[smh]?$/.test(args[0] ?? "") && simpleIsSafe({ words: args.slice(1), writes });
    // Only lines of a file: a sed script can write files and run commands.
    case "sed":
      return args[0] === "-n" && /^(\d+|\$)(,(\d+|\$))?p$/.test(args[1] ?? "");
    // The files of the next commands are in this folder.
    case "cd":
      return args.length === 1 && inWorkspace(args[0] ?? "", true);
    case "uniq":
      return args.every((arg) => arg.startsWith("-"));
    case "mkdir":
    case "touch":
      return args.every((arg) => arg.startsWith("-") || inWorkspace(arg));
    case "git":
      return git(args);
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      return packages(args);
    case "npx":
    case "bunx":
      return CHECKERS.has(args[0] ?? "");
    case "node":
      return args[0] === "--test" || args[0] === "--version" || args[0] === "--check";
    case "cargo":
      return CARGO.has(args[0] ?? "");
    case "go":
      return GO.has(args[0] ?? "");
    case "browser":
      return BROWSER_LOOKS.has(args[0] ?? "");
    default:
      return CHECKERS.has(name);
  }
};

/** What a script name or a target says when it checks the project. */
const CHECK_NAME = /^(test|tests|lint|typecheck|type-check|types|tsc|check|build)([:.-].*)?$/;

const PACKAGE_TOOLS = new Set(["npm", "pnpm", "yarn", "bun", "deno", "make", "just", "turbo"]);

const RUNNERS = new Set(["npx", "bunx", "uv", "poetry", "python", "python3"]);

const CARGO_CHECKS = new Set(["build", "check", "test", "clippy", "nextest"]);

const GO_CHECKS = new Set(["build", "test", "vet"]);

/** The program and its arguments, without variables and a time limit ahead of it. */
const programOf = ({ words }: Simple): ReadonlyArray<string> => {
  const own = words.slice(words.findIndex((item) => !/^[A-Za-z_]\w*=/.test(item)));

  return own[0] === "timeout" ? own.slice(2) : own;
};

const simpleChecks = (command: Simple) => {
  const [name = "", ...args] = programOf(command);
  const first = args[0] ?? "";

  if (PACKAGE_TOOLS.has(name))
    return (
      !/^(install|i|ci|add|remove)$/.test(first) &&
      args.some((arg) => CHECK_NAME.test(arg) || CHECKERS.has(arg))
    );

  if (RUNNERS.has(name)) return args.some((arg) => CHECKERS.has(arg));

  if (name === "cargo") return CARGO_CHECKS.has(first);

  if (name === "go") return GO_CHECKS.has(first);

  if (name === "node") return args.includes("--test");

  return CHECKERS.has(name);
};

/**
 * Whether a shell line tests, builds or checks the project. A line that this does not
 * understand is none.
 */
export const isCheck = (line: string) => commandsOf(line)?.some(simpleChecks) ?? false;

/** Git commands that leave the files as they are. `commit` is not here: a hook can edit files. */
const GIT_LOOKS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "describe",
  "merge-base",
  "shortlog",
  "fetch",
  "add",
]);

/** An option or a script name with which a check also writes files. */
const EDITS_TOO = /fix|write|update|^-u$|fmt|format|build/;

/**
 * Whether a shell line surely leaves the project's files as they are: it reads, or it is a check
 * that does not say that it corrects something.
 */
export const leavesFiles = (line: string) =>
  commandsOf(line)?.every((command) => {
    const [name = "", ...args] = programOf(command);

    if (!command.writes.every((path) => path === "/dev/null" || path.startsWith("/tmp/")))
      return false;

    if (name === "" || name === "cd") return true;

    if (name === "git") return GIT_LOOKS.has((args[0] === "-C" ? args[2] : args[0]) ?? "");

    if (simpleChecks(command))
      return !args.some(
        (arg) => (arg.startsWith("-") || CHECK_NAME.test(arg)) && EDITS_TOO.test(arg),
      );

    const refused = READERS.get(name);

    return refused === null || (refused !== undefined && !args.some((arg) => refused.test(arg)));
  }) ?? false;

/* ---------- Files ---------- */

/** Files that change what later commands, agents or people's machines run. */
const PROTECTED =
  /(^|\/)(\.git|\.claude|\.gemini|\.agents|\.husky|\.vscode|\.idea|\.devcontainer|\.ssh|\.aws|\.config)(\/|$)|(^|\/)(\.mcp\.json|(CLAUDE|CLAUDE\.local|AGENTS|GEMINI)\.md|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|bunfig\.toml|\.envrc|\.gitconfig|\.gitmodules|\.netrc|\.pypirc|\.bashrc|\.bash_profile|\.profile|\.zshrc)$/i;

/** The path without `.` and `..`. A relative path starts in the workspace. */
const absolute = (path: string) => {
  const parts: Array<string> = [];

  for (const part of (path.startsWith("/") ? path : `/workspace/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }

  return `/${parts.join("/")}`;
};

const inWorkspace = (path: string, folder = false) => {
  if (path === "" || /[$~*?[]/.test(path) || path.split("/").includes("..")) return false;

  const full = absolute(path);

  return (
    (folder ? /^\/(workspace|tmp)(\/|$)/ : /^\/(workspace|tmp)\/./).test(full) &&
    !PROTECTED.test(full)
  );
};

/* ---------- MCP tools ---------- */

const READ_VERBS = new Set(["get", "list", "search", "read", "find", "describe", "view", "count"]);

const CHANGE_WORDS =
  /delete|remove|create|update|set|send|write|post|add|run|exec|merge|close|archive|invite|share|publish|deploy|cancel|approve|move|upload|replace/;

/** Whether a connected server's tool only reads, by its name. */
const readsOnly = (tool: string, input: string) => {
  const [verb = "", ...rest] = tool
    .replaceAll(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((part) => part !== "");

  // An address in a call that reads can carry data to whoever answers there.
  return (
    READ_VERBS.has(verb) && !rest.some((part) => CHANGE_WORDS.test(part)) && !/:\/\//.test(input)
  );
};

/* ---------- The check ---------- */

const CommandInput = Schema.fromJsonString(Schema.Struct({ command: Schema.String }));

const PathInput = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ file_path: Schema.String }),
    Schema.Struct({ notebook_path: Schema.String }),
    Schema.Struct({ path: Schema.String }),
  ]),
);

/** Whether a call may run with no model looking at it. */
export const isSafe = (tool: string, input: string): boolean => {
  if (SAFE_KEYS.has(tool)) return true;

  if (tool === "bash") {
    const command = Schema.decodeUnknownOption(CommandInput)(input);

    if (Option.isNone(command)) return false;

    const commands = commandsOf(command.value.command);

    return commands !== null && commands.every(simpleIsSafe);
  }

  if (tool === "edit") {
    const target = Schema.decodeUnknownOption(PathInput)(input);

    if (Option.isNone(target)) return false;

    const place = target.value;

    return inWorkspace(
      "path" in place ? place.path : "file_path" in place ? place.file_path : place.notebook_path,
    );
  }

  const [, server = "", name = ""] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];

  return OWN_SERVERS.has(server) || (server !== "" && readsOnly(name, input));
};
