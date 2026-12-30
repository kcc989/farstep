import * as Schema from "effect/Schema";

/**
 * What an agent may use, and when it must ask first. An agent runs every tool without
 * asking, unless a rule for that tool says otherwise. Three layers set the rules: Settings
 * (every chat), the project, and the chat itself. A later layer wins key by key.
 */

/** What happens when an agent calls a tool. */
export const ToolRule = Schema.Literals(["allow", "ask", "deny"]);

export type ToolRule = typeof ToolRule.Type;

/**
 * How hard the model thinks before it answers, as in Claude Code's `/effort`.
 * Unset means the model's usual level (`levelOf`), which the apps show by its name.
 * "off" turns thinking off where the model allows it.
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

/** The levels of one model, lowest first, and the one it runs at when nobody chose. */
export interface Levels {
  readonly efforts: ReadonlyArray<Effort>;
  readonly usual?: Effort | undefined;
}

/**
 * The level that a model runs at when `wanted` is asked for: a level that it does not have is the
 * next lower one, or else its lowest, as in Claude Code. Null: the model has no levels. `levels`
 * is undefined for a model that is not in the catalog. The turns and both apps use this rule
 * (`level_of` in the Mac app), so what a person reads is what runs.
 */
export const levelOf = (levels: Levels | undefined, wanted: Effort | null): Effort | null => {
  const { efforts, usual = "medium" } = levels ?? { efforts: COMMON_EFFORTS };
  const top = Effort.literals.indexOf(wanted ?? usual);

  return efforts.findLast((effort) => Effort.literals.indexOf(effort) <= top) ?? efforts[0] ?? null;
};

/** One layer. A missing key leaves the value of the layer below. */
export const Controls = Schema.Struct({
  effort: Schema.optionalKey(Effort),
  webSearch: Schema.optionalKey(Schema.Boolean),
  /** Go on by itself when the usage limit that stopped the agent resets. */
  goOn: Schema.optionalKey(Schema.Boolean),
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
  /** Null: nobody chose, so it is the model's usual level (`levelOf`), or Claude's choice in a project chat. */
  readonly effort: Effort | null;
  readonly webSearch: boolean;
  readonly goOn: boolean;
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

/** The question before a push that changes GitHub workflow files. No tool has this name. */
export const WORKFLOW_PUSH = "mcp__project__workflow_push";

/** A message to the chat of another project. */
export const MESSAGE_PROJECT = "mcp__project__message_project";

/** Running a failed deploy to production again. */
export const RUN_DEPLOY = "mcp__project__deploy_start";

/**
 * Tools the owner is asked about each time, whatever the controls say: a merge, a time to
 * merge without a question, a change of the project's settings, an address for its network access,
 * an extension, a deploy to production, and a message to another project. There is no "allow in
 * this chat" for them.
 */
export const ALWAYS_ASKED_LABELS = new Map([
  [WORKFLOW_PUSH, "Push a change to GitHub workflow files"],
  ["mcp__project__change_merge", "Merge this change"],
  ["mcp__project__merge_grant", "Merge finished changes without asking"],
  ["mcp__project__settings_update", "Change the project's settings"],
  ["mcp__project__network_request", "Allow a blocked address"],
  ["mcp__project__extension_install", "Install an extension"],
  ["mcp__project__extension_remove", "Remove an extension"],
  ["mcp__project__reviewer_test_start", "Test a review agent on past bugs"],
  ["mcp__project__reviewer_rule_suggest", "Change the rules of a review agent"],
  [RUN_DEPLOY, "Run a failed deploy again"],
  [MESSAGE_PROJECT, "Message another project"],
]);

export const ALWAYS_ASKED: ReadonlyArray<string> = [...ALWAYS_ASKED_LABELS.keys()];

export type BuiltinTool = keyof typeof TOOL_KEYS;

export const DEFAULT_CONTROLS: EffectiveControls = {
  effort: null,
  webSearch: true,
  goOn: true,
  skills: true,
  skill: {},
  servers: {},
  rules: {},
};

/** Searching and reading pages are one thing to a person. */
export const WEB_KEYS: ReadonlyArray<string> = ["web_search", "web_fetch"];

/** The rules without an "off" for the web: a layer that turns the web on wins over one below. */
const webOn = (rules: EffectiveControls["rules"]) =>
  Object.fromEntries(
    Object.entries(rules).filter(([key, rule]) => rule !== "deny" || !WEB_KEYS.includes(key)),
  );

/** Tools that got another name: a rule that was saved before still holds. */
const RENAMED = new Map([
  ["mcp__project__thread_start", "mcp__project__start_thread"],
  ["mcp__project__thread_message", "mcp__project__message_thread"],
]);

const underNewNames = (rules: Controls["rules"]) =>
  Object.fromEntries(
    Object.entries(rules ?? {}).map(([key, rule]) => [RENAMED.get(key) ?? key, rule]),
  );

/** Add the layers up, lowest first. Null layers are skipped. */
export const resolveControls = (
  ...layers: ReadonlyArray<Controls | null | undefined>
): EffectiveControls =>
  layers.reduce<EffectiveControls>(
    (acc, layer) =>
      layer === null || layer === undefined
        ? acc
        : {
            effort: layer.effort ?? acc.effort,
            webSearch: layer.webSearch ?? acc.webSearch,
            goOn: layer.goOn ?? acc.goOn,
            skills: layer.skills ?? acc.skills,
            skill: { ...acc.skill, ...layer.skill },
            servers: { ...acc.servers, ...layer.servers },
            rules: {
              ...(layer.webSearch === true ? webOn(acc.rules) : acc.rules),
              ...underNewNames(layer.rules),
            },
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
  const effort = patchValue(layer.effort, patch.effort);
  const webSearch = patchValue(layer.webSearch, patch.webSearch);
  const goOn = patchValue(layer.goOn, patch.goOn);
  const skills = patchValue(layer.skills, patch.skills);
  const skill = patchRecord(layer.skill, patch.skill);
  const servers = patchRecord(layer.servers, patch.servers);
  const rules = patchRecord(layer.rules, patch.rules);

  const out: { -readonly [K in keyof Controls]: Controls[K] } = {};

  if (effort !== undefined) out.effort = effort;

  if (webSearch !== undefined) out.webSearch = webSearch;

  if (goOn !== undefined) out.goOn = goOn;

  if (skills !== undefined) out.skills = skills;

  if (skill !== undefined) out.skill = skill;

  if (servers !== undefined) out.servers = servers;

  if (rules !== undefined) out.rules = rules;

  return out;
};

/** The schema of a patch, for the RPC. */
export const ControlsPatch = Schema.Struct({
  effort: Schema.optionalKey(Schema.NullOr(Effort)),
  webSearch: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  goOn: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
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

/**
 * What one layer says about the web: a rule, "mixed" for two different ones, or null when it says
 * nothing. A layer can hold a switch, a rule for each tool, or all three, so read it only here.
 */
export const webRuleOf = (layer: Controls): ToolRule | "mixed" | null => {
  if (layer.webSearch === false) return "deny";

  const [search, fetch] = WEB_KEYS.map((key) => layer.rules?.[key]);

  if (search !== fetch) return "mixed";

  return search ?? (layer.webSearch === true ? "allow" : null);
};

/** Sets the web rule of one layer, so that it wins over the layers below. Null takes it away. */
export const webPatch = (rule: ToolRule | null): ControlsPatch => ({
  webSearch: rule === null ? null : rule !== "deny",
  rules: Object.fromEntries(WEB_KEYS.map((key) => [key, rule])),
});

/** The tool name of a plan in chats from before plan mode was removed. */
export const PLAN_KEY = "plan";

/** Whether one call may run: as its rule says, and without a rule it runs. */
export const decide = (controls: EffectiveControls, key: string): ToolRule => {
  if ((key === "web_search" || key === "web_fetch") && !controls.webSearch) return "deny";

  return ruleFor(controls, key) ?? "allow";
};

/** What an agent may do on GitHub. The egress proxy enforces it. */
export interface GitHubAccess {
  /** False: requests go out without the owner's token (public data only). */
  readonly read: boolean;
  /** ask counts as deny at the proxy, which cannot wait: the agent asks the owner instead. */
  readonly write: ToolRule;
}

/** Access by a read key and a write key. Without a rule, both are allowed. */
const accessOf = (
  controls: EffectiveControls,
  readKey: BuiltinTool,
  writeKey: BuiltinTool,
): GitHubAccess => {
  const read = ruleFor(controls, readKey) !== "deny";

  return { read, write: read ? (ruleFor(controls, writeKey) ?? "allow") : "deny" };
};

export const githubAccess = (controls: EffectiveControls): GitHubAccess =>
  accessOf(controls, "github", "github_write");

/** What an agent may do in Linear. The MCP gateway and egress proxy enforce it. */
export type LinearAccess = GitHubAccess;

export const linearAccess = (controls: EffectiveControls): LinearAccess =>
  accessOf(controls, "linear", "linear_write");
