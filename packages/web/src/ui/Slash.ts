import type { McpCatalog } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";

/**
 * The composer's menus, as in Claude Code: `/` lists commands (built-ins, MCP
 * prompts as `/mcp__server__prompt`, the project's skills and commands), `@`
 * lists files of the repository and the project, the project's threads, and MCP
 * resources to attach as `@server:uri`.
 */

export const PromptArgument = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  required: Schema.Boolean,
});

export const SlashItem = Schema.TaggedUnion({
  /** A Farstep action, run at once. */
  Builtin: { name: Schema.Literals(["stop", "resolve", "land", "context"]) },
  /** An MCP prompt: its arguments are asked first, then its text goes in the composer. */
  Prompt: {
    server: Schema.String,
    name: Schema.String,
    arguments: Schema.Array(PromptArgument),
  },
  /** Text that replaces the token being typed: a resource mention, a skill or a command. */
  Insert: { text: Schema.String },
});

export type SlashItem = typeof SlashItem.Type;

export type MenuRow = {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly group: string;
  readonly item: SlashItem;
};

/** A skill or command from the project's .claude/ folder. */
export type Customization = {
  readonly kind: "skill" | "agent" | "command";
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string | null;
};

/** The token the menus act on: `/query` or `@query` at the end of the draft. */
export const tokenOf = (draft: string) => {
  const slash = /(?:^|\s)\/([^\s/]*)$/.exec(draft);

  if (slash !== null)
    return {
      kind: "slash" as const,
      query: slash[1] ?? "",
      start: draft.length - (slash[1] ?? "").length - 1,
    };

  const at = /(?:^|\s)@(\S*)$/.exec(draft);

  if (at !== null)
    return {
      kind: "at" as const,
      query: at[1] ?? "",
      start: draft.length - (at[1] ?? "").length - 1,
    };

  return null;
};

const BUILTINS: ReadonlyArray<{
  readonly name: "stop" | "resolve" | "land" | "context";
  readonly detail: string;
  readonly worker: boolean;
}> = [
  { name: "stop", detail: "Stop the current turn", worker: false },
  { name: "resolve", detail: "Mark this thread resolved", worker: false },
  { name: "land", detail: "Merge this thread's pull request or change", worker: true },
  { name: "context", detail: "Open the project's context panel", worker: false },
];

const matches = (query: string, ...texts: ReadonlyArray<string>) =>
  query === "" || texts.some((text) => text.toLowerCase().includes(query.toLowerCase()));

/** A model-safe MCP prompt command, as Claude Code names it. */
export const promptCommand = (server: string, name: string) =>
  `mcp__${server}__${name}`.replaceAll(/[^\w-]/g, "_");

const customizationRow = (item: Customization): MenuRow => ({
  key: `c:${item.kind}:${item.name}`,
  label: `/${item.name}${item.argumentHint === null ? "" : ` ${item.argumentHint}`}`,
  detail: item.description,
  group: item.kind === "skill" ? "Skills" : "Commands",
  item: SlashItem.cases.Insert.make({ text: `/${item.name} ` }),
});

/** What `@` can name, besides MCP resources. */
export type Mentions = {
  readonly files: ReadonlyArray<string>;
  readonly storage: ReadonlyArray<string>;
  readonly threads: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  /** In a shared project, `@Farstep` asks for an answer. */
  readonly farstep: boolean;
};

/** Rows of each group while all of them show, and the most a search shows. */
const FEW = 6;

const MANY = 20;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Paths that fit the query, those whose file name starts with it first, short ones first. */
const pathsFor = (query: string, paths: ReadonlyArray<string>) => {
  const wanted = query.toLowerCase();

  const rank = (path: string) => {
    const name = nameOf(path).toLowerCase();

    return name.startsWith(wanted) ? 0 : name.includes(wanted) ? 1 : 2;
  };

  return paths
    .filter((path) => matches(query, path))
    .toSorted((a, b) => rank(a) - rank(b) || a.length - b.length)
    .slice(0, query === "" ? FEW : MANY);
};

const mentionRows = (query: string, mentions: Mentions): ReadonlyArray<MenuRow> => {
  const pathRow =
    (group: string) =>
    (path: string): MenuRow => ({
      key: `${group}:${path}`,
      label: nameOf(path),
      detail: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
      group,
      item: SlashItem.cases.Insert.make({ text: `@${path} ` }),
    });

  return [
    ...(mentions.farstep && "farstep".startsWith(query.toLowerCase())
      ? [
          {
            key: "farstep",
            label: "Farstep",
            detail: "Ask for an answer",
            group: "People",
            item: SlashItem.cases.Insert.make({ text: "@Farstep " }),
          },
        ]
      : []),
    ...pathsFor(query, mentions.files).map(pathRow("Files")),
    ...mentions.threads
      .filter((thread) => matches(query, thread.title))
      .slice(0, query === "" ? FEW : MANY)
      .map((thread) => ({
        key: `thread:${thread.id}`,
        label: thread.title,
        detail: "",
        group: "Threads",
        // The agent finds the thread by its ID; the title is for the reader.
        item: SlashItem.cases.Insert.make({ text: `"${thread.title}" (@${thread.id}) ` }),
      })),
    ...pathsFor(query, mentions.storage).map(pathRow("Project files")),
  ];
};

export const NO_MENTIONS: Mentions = { files: [], storage: [], threads: [], farstep: false };

export const rowsOf = (
  draft: string,
  catalog: ReadonlyArray<McpCatalog>,
  customizations: ReadonlyArray<Customization>,
  worker: boolean,
  mentions: Mentions = NO_MENTIONS,
  /** What `/goal` puts in the draft; null where nothing can work toward one. */
  goal: string | null = null,
  compacts = true,
): ReadonlyArray<MenuRow> => {
  const token = tokenOf(draft);

  if (token === null) return [];

  const rows: Array<MenuRow> = [];

  if (token.kind === "at") {
    rows.push(...mentionRows(token.query, mentions));

    for (const server of catalog) {
      for (const resource of server.resources)
        if (matches(token.query, resource.name, resource.uri, server.server))
          rows.push({
            key: `r:${server.server}:${resource.uri}`,
            label: resource.name,
            detail: resource.uri,
            group: server.server,
            item: SlashItem.cases.Insert.make({ text: `@${server.server}:${resource.uri} ` }),
          });

      for (const template of server.templates)
        if (matches(token.query, template.name, template.uriTemplate, server.server))
          rows.push({
            key: `t:${server.server}:${template.uriTemplate}`,
            label: template.name,
            detail: `${template.uriTemplate} (fill in the braces)`,
            group: server.server,
            item: SlashItem.cases.Insert.make({
              text: `@${server.server}:${template.uriTemplate}`,
            }),
          });
    }

    return rows.slice(0, 50);
  }

  // Inside a message only a skill has a meaning: a command is a message of its own.
  if (draft.slice(0, token.start).trim() !== "")
    return customizations
      .flatMap((item) =>
        item.kind === "skill" && matches(token.query, item.name, item.description)
          ? [customizationRow(item)]
          : [],
      )
      .slice(0, 50);

  for (const builtin of BUILTINS)
    if ((worker || !builtin.worker) && matches(token.query, builtin.name))
      rows.push({
        key: `b:${builtin.name}`,
        label: `/${builtin.name}`,
        detail: builtin.detail,
        group: "Farstep",
        item: SlashItem.cases.Builtin.make({ name: builtin.name }),
      });

  if (goal !== null && matches(token.query, "goal"))
    rows.push({
      key: "b:goal",
      label: "/goal [outcome]",
      detail: "Work toward an outcome until it is met",
      group: "Farstep",
      item: SlashItem.cases.Insert.make({ text: goal }),
    });

  if (compacts && matches(token.query, "compact"))
    rows.push({
      key: "b:compact",
      label: "/compact [instructions]",
      detail: "Summarize the earlier conversation to free context",
      group: "Farstep",
      item: SlashItem.cases.Insert.make({ text: "/compact " }),
    });

  for (const item of customizations)
    if (item.kind !== "agent" && matches(token.query, item.name, item.description))
      rows.push(customizationRow(item));

  for (const server of catalog)
    for (const prompt of server.prompts) {
      const command = promptCommand(server.server, prompt.name);

      if (matches(token.query, command, prompt.title ?? "", prompt.description ?? ""))
        rows.push({
          key: `p:${server.server}:${prompt.name}`,
          label: `/${command}`,
          detail: prompt.description ?? prompt.title ?? "",
          group: server.server,
          item: SlashItem.cases.Prompt.make({
            server: server.server,
            name: prompt.name,
            arguments: prompt.arguments,
          }),
        });
    }

  return rows.slice(0, 50);
};

/** The `/` menu before a chat exists: the person's own commands and skills, and no built-ins. */
export const newChatRows = (
  draft: string,
  customizations: ReadonlyArray<Customization>,
): ReadonlyArray<MenuRow> => {
  const token = tokenOf(draft);

  if (token?.kind !== "slash") return [];

  const starts = draft.slice(0, token.start).trim() === "";

  return customizations
    .flatMap((item) =>
      (item.kind === "skill" || (starts && item.kind === "command")) &&
      matches(token.query, item.name, item.description)
        ? [customizationRow(item)]
        : [],
    )
    .slice(0, 50);
};

/** The draft with the menu's token replaced by `text`. */
export const replaceToken = (draft: string, text: string) => {
  const token = tokenOf(draft);

  return token === null ? `${draft}${text}` : `${draft.slice(0, token.start)}${text}`;
};
