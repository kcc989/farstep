import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * A project's Claude Code customization lives in project storage under `.claude/`,
 * laid out as in a Claude Code project: skills, subagents, slash commands and a
 * `settings.json` with hooks and plugins. Threads copy the folder into the
 * container's `~/.claude/` before a turn.
 */
export const CLAUDE_DIR = ".claude";

/**
 * The storage scope of the owner's general `.claude/` folder: skills, agents,
 * commands and settings for every project and standalone chat. A project's own
 * files win over general ones with the same path.
 */
export const GENERAL_SCOPE = "general";

/** Largest customization file whose text the Project DO keeps for prompts. */
export const CUSTOMIZATION_TEXT_LIMIT = 100_000;

export const CustomizationKind = Schema.Literals(["skill", "agent", "command"]);

export type CustomizationKind = typeof CustomizationKind.Type;

/** One skill, subagent or slash command found under `.claude/`. */
export const Customization = Schema.Struct({
  kind: CustomizationKind,
  /** The skill folder, agent or command name; frontmatter `name` wins. */
  name: Schema.String,
  description: Schema.String,
  /** The file in project storage, such as `.claude/skills/review/SKILL.md`. */
  path: Schema.String,
  /** Skills with `disable-model-invocation` run only when the owner types `/name`. */
  modelInvocable: Schema.Boolean,
  /** Frontmatter `argument-hint`, such as `[issue-number]`. */
  argumentHint: Schema.NullOr(Schema.String),
});

export type Customization = typeof Customization.Type;

/** What `.claude/settings.json` turns on. */
export const ClaudeSettings = Schema.Struct({
  /** Marketplace sources for `claude plugin marketplace add`, such as `owner/repo` or a git URL. */
  marketplaces: Schema.Array(Schema.String),
  /** Plugins to install, as `name@marketplace`. */
  plugins: Schema.Array(Schema.String),
  /** Hook events that have at least one hook, such as `PreToolUse`. */
  hooks: Schema.Array(Schema.String),
  /** Why the file could not be read, or null. */
  error: Schema.NullOr(Schema.String),
});

export type ClaudeSettings = typeof ClaudeSettings.Type;

export const ProjectCustomization = Schema.Struct({
  items: Schema.Array(Customization),
  settings: ClaudeSettings,
  /** Changes whenever a file under `.claude/` changes; threads resync when it does. */
  version: Schema.String,
});

export type ProjectCustomization = typeof ProjectCustomization.Type;

export const EMPTY_SETTINGS: ClaudeSettings = {
  marketplaces: [],
  plugins: [],
  hooks: [],
  error: null,
};

/** Which kind of customization file a storage path is, or null. */
export const kindOf = (path: string): CustomizationKind | "settings" | null => {
  if (path === `${CLAUDE_DIR}/settings.json`) return "settings";

  if (/^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(path)) return "skill";

  if (/^\.claude\/agents\/[^/]+\.md$/.test(path)) return "agent";

  if (/^\.claude\/commands\/.+\.md$/.test(path)) return "command";

  return null;
};

/** The simple `key: value` lines of a Markdown file's YAML frontmatter. */
export const frontmatter = (text: string) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);

  if (match === null) return {};

  const fields: Record<string, string> = {};
  let key: string | null = null;

  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);

    if (pair !== null) {
      key = pair[1] ?? "";
      const value = (pair[2] ?? "").trim();
      // Block scalars (`>` or `|`) continue on the indented lines below.
      fields[key] = /^[>|][-+]?$/.test(value) ? "" : value.replace(/^(["'])(.*)\1$/, "$2");
      continue;
    }

    if (key !== null && /^\s+\S/.test(line))
      fields[key] = `${fields[key] ?? ""} ${line.trim()}`.trim();
  }

  return fields;
};

const BODY_LINE = /^(?!---|#)\s*(\S.*)$/m;

/** Read one skill, agent or command file. */
export const parseCustomization = (
  kind: CustomizationKind,
  path: string,
  text: string,
): Customization => {
  const fields = frontmatter(text);
  const parts = path.split("/");

  const fallbackName =
    kind === "skill" ? (parts[2] ?? "") : parts.slice(2).join(":").replace(/\.md$/, "");

  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");

  const description = [fields["description"], fields["when_to_use"]]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");

  return {
    kind,
    name: fields["name"] || fallbackName,
    description: (description || (BODY_LINE.exec(body)?.[1] ?? "")).slice(0, 1536),
    path,
    modelInvocable: !/^(true|yes|on|1)$/i.test(fields["disable-model-invocation"] ?? ""),
    argumentHint: fields["argument-hint"] || null,
  };
};

const Source = Schema.Struct({
  repo: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});

/** The parts of Claude Code's `settings.json` that Farstep acts on. */
const SettingsFile = Schema.Struct({
  extraKnownMarketplaces: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ source: Source })),
  ),
  enabledPlugins: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  hooks: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.Struct({})))),
});

const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(SettingsFile));

/** A marketplace source as `claude plugin marketplace add` takes it. */
const sourceText = (source: typeof Source.Type) => source.repo ?? source.url ?? source.path ?? "";

/** Read `.claude/settings.json`: marketplaces, enabled plugins and hook events. */
export const parseSettings = (text: string): ClaudeSettings => {
  const decoded = decodeSettings(text);

  if (Option.isNone(decoded))
    return { ...EMPTY_SETTINGS, error: "settings.json is not valid Claude Code settings." };

  const file = decoded.value;

  return {
    marketplaces: Object.values(file.extraKnownMarketplaces ?? {})
      .map((entry) => sourceText(entry.source))
      .filter((source) => source !== ""),
    plugins: Object.entries(file.enabledPlugins ?? {})
      .filter(([id, on]) => on && /^[\w.-]+@[\w.-]+$/.test(id))
      .map(([id]) => id),
    hooks: Object.entries(file.hooks ?? {})
      .filter(([, list]) => list.length > 0)
      .map(([event]) => event),
    error: null,
  };
};
