import * as Schema from "effect/Schema";

/**
 * What an agent may use, and when it must ask first. Three layers set it: Settings
 * (every chat), the project, and the chat itself. A later layer wins key by key.
 */

/** What happens when an agent calls a tool. */
export const ToolRule = Schema.Literals(["allow", "ask", "deny"]);

export type ToolRule = typeof ToolRule.Type;

/**
 * auto: run tools without asking (the default, for unattended work).
 * acceptEdits: file edits run; shell commands and other tools ask.
 * ask: every tool that changes something asks first.
 * plan: read-only; nothing that changes files or runs commands.
 */
export const PermissionMode = Schema.Literals(["auto", "acceptEdits", "ask", "plan"]);

export type PermissionMode = typeof PermissionMode.Type;

/**
 * How hard the model thinks before it answers, as in Claude Code's `/effort`.
 * Unset means the model's own default. "off" turns thinking off where the model allows it.
 */
export const Effort = Schema.Literals(["off", "low", "medium", "high", "xhigh", "max"]);

export type Effort = typeof Effort.Type;

export const EFFORT_LABELS: Readonly<Record<Effort, string>> = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** The levels almost every thinking model has: what the menus offer for a model not in the catalog. */
export const COMMON_EFFORTS: ReadonlyArray<Effort> = ["low", "medium", "high"];

/** One layer. A missing key leaves the value of the layer below. */
export const Controls = Schema.Struct({
  mode: Schema.optionalKey(PermissionMode),
  effort: Schema.optionalKey(Effort),
  webSearch: Schema.optionalKey(Schema.Boolean),
  /** All skills on or off. */
  skills: Schema.optionalKey(Schema.Boolean),
  /** One skill on or off, by name. */
  skill: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  /** One MCP connection on or off, by name. */
  servers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  /** Rules by tool key: a built-in key (TOOL_KEYS) or `mcp__<server>__<tool>`. */
  rules: Schema.optionalKey(Schema.Record(Schema.String, ToolRule)),
});

export type Controls = typeof Controls.Type;

export const ControlsScope = Schema.Literals(["general", "project", "chat"]);

export type ControlsScope = typeof ControlsScope.Type;

/** Every layer that applies to one place, and what they add up to. */
export const ControlsView = Schema.Struct({
  general: Controls,
  project: Schema.NullOr(Controls),
  chat: Schema.NullOr(Controls),
});

export type ControlsView = typeof ControlsView.Type;

export interface EffectiveControls {
  readonly mode: PermissionMode;
  /** Null: the model's default effort. */
  readonly effort: Effort | null;
  readonly webSearch: boolean;
  readonly skills: boolean;
  readonly skill: Readonly<Record<string, boolean>>;
  readonly servers: Readonly<Record<string, boolean>>;
  readonly rules: Readonly<Record<string, ToolRule>>;
}

/** Built-in tools every run mode has, by vendor-neutral key. */
export const TOOL_KEYS = {
  bash: "Run shell commands",
  edit: "Edit and write files",
  read: "Read files",
  web_search: "Search the web",
  web_fetch: "Fetch web pages",
  code_mode: "Run small programs that call the connected tools",
  github: "Read GitHub (issues, pull requests, code)",
  github_write: "Change GitHub (push, pull requests, comments, reviews)",
  linear: "Read Linear (issues, projects, comments)",
  linear_write: "Change Linear (create and update issues, comment)",
} as const;

/** Keys the egress proxy enforces on GitHub requests; no CLI tool has these names. */
export const GITHUB_KEYS: ReadonlyArray<string> = ["github", "github_write"];

/** Keys the Linear gateway and egress proxy enforce; no CLI tool has these names. */
export const LINEAR_KEYS: ReadonlyArray<string> = ["linear", "linear_write"];

/** Every key that Farstep's proxies enforce instead of the CLI. */
export const PROXY_KEYS: ReadonlyArray<string> = [...GITHUB_KEYS, ...LINEAR_KEYS];

/**
 * Tools the owner is asked about each time, whatever the controls say: a merge and a change
 * of the project's settings. There is no "allow in this chat" for them.
 */
export const ALWAYS_ASKED_LABELS = new Map([
  ["mcp__project__change_merge", "Merge this change"],
  ["mcp__project__settings_update", "Change the project's settings"],
]);

export const ALWAYS_ASKED: ReadonlyArray<string> = [...ALWAYS_ASKED_LABELS.keys()];

export type BuiltinTool = keyof typeof TOOL_KEYS;

export const DEFAULT_CONTROLS: EffectiveControls = {
  mode: "auto",
  effort: null,
  webSearch: true,
  skills: true,
  skill: {},
  servers: {},
  rules: {},
};

/** Add the layers up, lowest first. Null layers are skipped. */
export const resolveControls = (
  ...layers: ReadonlyArray<Controls | null | undefined>
): EffectiveControls =>
  layers.reduce<EffectiveControls>(
    (acc, layer) =>
      layer === null || layer === undefined
        ? acc
        : {
            mode: layer.mode ?? acc.mode,
            effort: layer.effort ?? acc.effort,
            webSearch: layer.webSearch ?? acc.webSearch,
            skills: layer.skills ?? acc.skills,
            skill: { ...acc.skill, ...layer.skill },
            servers: { ...acc.servers, ...layer.servers },
            rules: { ...acc.rules, ...layer.rules },
          },
    DEFAULT_CONTROLS,
  );

const patchRecord = <V>(
  base: Readonly<Record<string, V>> | undefined,
  change: Readonly<Record<string, V | null>> | undefined,
) => {
  if (change === undefined) return base;

  const next = new Map(Object.entries(base ?? {}));

  for (const [key, value] of Object.entries(change)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }

  return next.size === 0 ? undefined : Object.fromEntries(next);
};

const patchValue = <V>(base: V | undefined, change: V | null | undefined) => {
  if (change === undefined) return base;

  return change === null ? undefined : change;
};

/** Merge a patch into a layer. A null value removes that key, so the layer below shows. */
export const patchControls = (layer: Controls, patch: ControlsPatch): Controls => {
  const mode = patchValue(layer.mode, patch.mode);
  const effort = patchValue(layer.effort, patch.effort);
  const webSearch = patchValue(layer.webSearch, patch.webSearch);
  const skills = patchValue(layer.skills, patch.skills);
  const skill = patchRecord(layer.skill, patch.skill);
  const servers = patchRecord(layer.servers, patch.servers);
  const rules = patchRecord(layer.rules, patch.rules);

  const out: { -readonly [K in keyof Controls]: Controls[K] } = {};

  if (mode !== undefined) out.mode = mode;

  if (effort !== undefined) out.effort = effort;

  if (webSearch !== undefined) out.webSearch = webSearch;

  if (skills !== undefined) out.skills = skills;

  if (skill !== undefined) out.skill = skill;

  if (servers !== undefined) out.servers = servers;

  if (rules !== undefined) out.rules = rules;

  return out;
};

/** The schema of a patch, for the RPC. */
export const ControlsPatch = Schema.Struct({
  mode: Schema.optionalKey(Schema.NullOr(PermissionMode)),
  effort: Schema.optionalKey(Schema.NullOr(Effort)),
  webSearch: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  skills: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  skill: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.Boolean))),
  servers: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.Boolean))),
  rules: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(ToolRule))),
});

export type ControlsPatch = typeof ControlsPatch.Type;

/** The tool key of one MCP tool, the same form Claude Code uses. */
export const mcpToolKey = (server: string, tool: string) =>
  `mcp__${server.replaceAll(/[^\w-]/g, "_")}__${tool}`;

export const serverOn = (controls: EffectiveControls, server: string) =>
  controls.servers[server] ?? true;

export const skillOn = (controls: EffectiveControls, name: string) =>
  controls.skills && (controls.skill[name] ?? true);

/** The rule set for a tool key, falling back to its server's `mcp__<server>` rule. */
export const ruleFor = (controls: EffectiveControls, key: string): ToolRule | null => {
  const own = controls.rules[key];

  if (own !== undefined) return own;

  const server = /^(mcp__.+?)__/.exec(key)?.[1];

  return server === undefined ? null : (controls.rules[server] ?? null);
};

/** The controls key of a finished plan, which the owner approves before work starts. */
export const PLAN_KEY = "plan";

/**
 * Whether one call may run. `readOnly` is true for tools that change nothing
 * (file reads, MCP tools marked readOnlyHint). A rule wins over the mode;
 * deny always wins.
 */
export const decide = (controls: EffectiveControls, key: string, readOnly: boolean): ToolRule => {
  if ((key === "web_search" || key === "web_fetch") && !controls.webSearch) return "deny";

  const rule = ruleFor(controls, key);

  if (rule === "deny") return "deny";

  if (controls.mode === "plan" && !readOnly) return "deny";

  if (rule !== null) return rule;

  if (readOnly) return "allow";

  switch (controls.mode) {
    case "auto":
    case "plan":
      return "allow";
    case "acceptEdits":
      return key === "edit" ? "allow" : "ask";
    case "ask":
      return "ask";
  }
};

/** What an agent may do on GitHub. The egress proxy enforces it. */
export interface GitHubAccess {
  /** False: requests go out without the owner's token (public data only). */
  readonly read: boolean;
  /** ask counts as deny at the proxy, which cannot wait: the agent asks the owner instead. */
  readonly write: ToolRule;
}

const GITHUB_WRITE_BY_MODE = {
  auto: "allow",
  acceptEdits: "ask",
  ask: "ask",
  plan: "deny",
} as const satisfies Record<PermissionMode, ToolRule>;

export const githubAccess = (controls: EffectiveControls): GitHubAccess => {
  const read = ruleFor(controls, "github") !== "deny";

  /** Without a rule, the mode decides: plan reads only, auto writes, the rest would ask. */
  const fromMode = GITHUB_WRITE_BY_MODE[controls.mode];

  return { read, write: read ? (ruleFor(controls, "github_write") ?? fromMode) : "deny" };
};

/** What an agent may do in Linear. The MCP gateway and egress proxy enforce it. */
export type LinearAccess = GitHubAccess;

/** Same rules as GitHub: without a rule, plan reads only, auto writes, the rest would ask. */
export const linearAccess = (controls: EffectiveControls): LinearAccess => {
  const read = ruleFor(controls, "linear") !== "deny";

  return {
    read,
    write: read
      ? (ruleFor(controls, "linear_write") ?? GITHUB_WRITE_BY_MODE[controls.mode])
      : "deny",
  };
};
