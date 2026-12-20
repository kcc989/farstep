import { CLAUDE_DIR } from "@farstep/contract/Customization";
import { CONTEXT_HOST } from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { quote } from "./Box.ts";

/** jq: merge two settings objects; objects merge deeply, arrays join, the second wins otherwise. */
const MERGE =
  'def m($a; $b): reduce ($b | keys_unsorted[]) as $k ($a; .[$k] = (if ($a[$k] | type) == "object" and ($b[$k] | type) == "object" then m($a[$k]; $b[$k]) elif ($a[$k] | type) == "array" and ($b[$k] | type) == "array" then $a[$k] + $b[$k] else $b[$k] end)); m(.[0]; .[1])';

/** Runs the command hooks of `~/.claude/settings.json` for one event; see hookCommand. */
const HOOK_SCRIPT = "/var/farstep/hook.sh";

/**
 * hook.sh <event> <match>, the hook input JSON on stdin. Runs each command hook whose
 * matcher (a regex on the tool name or SessionStart source; empty or * for all) fits,
 * in the workspace, with a 60 second limit. An empty <match> runs every hook of the
 * event, as Claude Code does for events without matchers. For each hook it prints one
 * line: the exit code, then stdout and stderr in base64. A hook that exits 2 stops the rest.
 */
const HOOK_RUNNER = [
  'S=/root/.claude/settings.json; [ -f "$S" ] || exit 0',
  "P=$(cat)",
  "D=$(cat /var/farstep/cwd 2>/dev/null || echo /workspace)",
  'export CLAUDE_PROJECT_DIR="$D"',
  "E=$(mktemp)",
  "b() { base64 | tr -d '\\n'; }",
  `jq -r --arg e "$1" --arg t "$2" '(.hooks[$e] // [])[] | select((.matcher // "") as $m | $t == "" or $m == "" or $m == "*" or ($t | test("^(" + $m + ")$"))) | (.hooks // [])[] | select(.type == "command") | .command | @base64' "$S" | while IFS= read -r c; do`,
  '  out=$(printf %s "$P" | ({ cd "$D" 2>/dev/null || cd /; } && timeout 60 sh -c "$(printf %s "$c" | base64 -d)") 2>"$E"); code=$?',
  '  printf \'%s %s %s\\n\' "$code" "$(printf %s "$out" | b)" "$(b < "$E")"',
  '  [ "$code" -eq 2 ] && break',
  "done",
  'rm -f "$E"',
].join("\n");

/** A shell command that runs one hook event; `match` is the tool name or SessionStart source. */
export const hookCommand = (event: string, match: string, input: string) =>
  `printf %s ${quote(input)} | sh ${HOOK_SCRIPT} ${quote(event)} ${quote(match)}`;

/** What one event's hooks decided: a block (or for Stop, a reason to go on) and context to add. */
export interface HookOutcome {
  readonly block: string | null;
  readonly context: string;
}

const fromBase64 = (value: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.codePointAt(0) ?? 0));

/** The parts of a hook's JSON output that Farstep acts on. */
const HookJson = Schema.Struct({
  decision: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  hookSpecificOutput: Schema.optional(
    Schema.Struct({
      additionalContext: Schema.optional(Schema.String),
      permissionDecision: Schema.optional(Schema.String),
      permissionDecisionReason: Schema.optional(Schema.String),
    }),
  ),
});

const decodeHookJson = Schema.decodeUnknownOption(Schema.fromJsonString(HookJson));

/**
 * Read hook.sh output as Claude Code reads hook results: exit code 2 blocks with stderr;
 * exit 0 with JSON may block (`decision: "block"`, a PreToolUse `deny`) or add
 * `additionalContext`; plain stdout of exit 0 is context. Other exit codes are ignored.
 */
export const hookOutcome = (output: string): HookOutcome => {
  const context: Array<string> = [];

  for (const line of output.split("\n")) {
    const [code = "", out = "", err = ""] = line.split(" ");

    if (!/^\d+$/.test(code)) continue;

    const stdout = fromBase64(out).trim();
    const stderr = fromBase64(err).trim();

    if (code === "2")
      return { block: stderr || stdout || "no reason given", context: context.join("\n") };

    if (code !== "0" || stdout === "") continue;

    const json = stdout.startsWith("{") ? decodeHookJson(stdout) : Option.none();

    if (Option.isNone(json)) {
      context.push(stdout);
      continue;
    }

    const { decision, reason, hookSpecificOutput: specific } = json.value;

    if (specific?.additionalContext !== undefined) context.push(specific.additionalContext);

    if (decision === "block" || specific?.permissionDecision === "deny")
      return {
        block: reason ?? specific?.permissionDecisionReason ?? "no reason given",
        context: context.join("\n"),
      };
  }

  return { block: null, context: context.join("\n") };
};

/** Where the last synced `.claude/` version is noted in the container. */
const VERSION_FILE = "/var/farstep/claude-version";

/**
 * A shell script that copies the project's `.claude/` folder from project storage
 * into `~/.claude` when its version changed, then (for the Claude CLI) adds the
 * listed plugin marketplaces and installs the enabled plugins. User scope, so it
 * applies to every checkout and never dirties one. A failed plugin install is
 * reported once on stderr and not retried until the folder changes.
 */
export const syncScript = (
  claude: {
    readonly version: string;
    readonly marketplaces: ReadonlyArray<string>;
    readonly plugins: ReadonlyArray<string>;
  },
  installPlugins: boolean,
) =>
  [
    // The hook runner for agents whose harness does not read settings.json itself.
    `mkdir -p /var/farstep && printf '%s\\n' ${quote(HOOK_RUNNER)} > ${HOOK_SCRIPT}`,
    `V=${quote(claude.version)}`,
    `[ "$(cat ${VERSION_FILE} 2>/dev/null)" = "$V" ] && exit 0`,
    `B=http://${CONTEXT_HOST}/files`,
    `G=http://${CONTEXT_HOST}/general/files`,
    "mkdir -p /root/.claude /var/farstep",
    // Files removed from storage must go from the container too.
    "rm -rf /root/.claude/skills /root/.claude/agents /root/.claude/commands /root/.claude/settings.json",
    "fail=0",
    `LIST=$(curl -sf "$B/") || { echo "could not list project files" >&2; exit 1; }`,
    // General files first, so a project file with the same path replaces it.
    `GLIST=$(curl -sf "$G/") || GLIST=""`,
    // copy <base url> <listing> <name for settings.json>
    "copy() {",
    `  printf '%s\\n' "$2" | cut -f1 | grep '^\\${CLAUDE_DIR}/' | while IFS= read -r p; do`,
    `    rel=\${p#${CLAUDE_DIR}/}`,
    '    if [ "$rel" = settings.json ]; then out="/var/farstep/settings-$3.json"; else out="/root/.claude/$rel"; fi',
    '    mkdir -p "$(dirname "$out")"',
    `    enc=$(printf %s "$p" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g')`,
    '    curl -sf -o "$out" "$1/$enc" || echo "could not copy $p" >&2',
    "  done",
    "}",
    "rm -f /var/farstep/settings-general.json /var/farstep/settings-project.json",
    'copy "$G" "$GLIST" general',
    'copy "$B" "$LIST" project',
    // Merge the two settings files as Claude Code merges scopes: objects deeply, lists joined.
    "if [ -f /var/farstep/settings-general.json ] && [ -f /var/farstep/settings-project.json ]; then",
    `  jq -s ${quote(MERGE)} /var/farstep/settings-general.json /var/farstep/settings-project.json > /root/.claude/settings.json || { echo "could not merge settings.json" >&2; fail=1; }`,
    "elif [ -f /var/farstep/settings-project.json ]; then cp /var/farstep/settings-project.json /root/.claude/settings.json",
    "elif [ -f /var/farstep/settings-general.json ]; then cp /var/farstep/settings-general.json /root/.claude/settings.json",
    "fi",
    ...(installPlugins && (claude.marketplaces.length > 0 || claude.plugins.length > 0)
      ? [
          "if command -v claude >/dev/null; then",
          ...claude.marketplaces.map(
            (source) =>
              `  claude plugin marketplace add ${quote(source)} >/dev/null 2>&1 || claude plugin marketplace update >/dev/null 2>&1 || { echo ${quote(`could not add marketplace ${source}`)} >&2; fail=1; }`,
          ),
          ...claude.plugins.map(
            (id) =>
              `  claude plugin install ${quote(id)} >/dev/null 2>&1 || { echo ${quote(`could not install plugin ${id}`)} >&2; fail=1; }`,
          ),
          "fi",
        ]
      : []),
    `printf %s "$V" > ${VERSION_FILE}`,
    'exit "$fail"',
  ].join("\n");
