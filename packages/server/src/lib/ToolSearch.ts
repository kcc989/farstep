import { CARDS_SERVER } from "@farstep/contract/Card";
import { ARTIFACTS_SERVER } from "./Artifacts.ts";
import { FILES_SERVER } from "./FilesMcp.ts";
import { FOLDER_SERVER } from "./FolderMcp.ts";
import { PROJECT_SERVER } from "./ProjectMcp.ts";
import type { McpTool } from "./McpThread.ts";
import { hasRare, isRare, type Kind } from "./RareTools.ts";
import { MEMORY_SERVER } from "./Memory.ts";

/**
 * Tool search: the definitions of many connected tools stay out of the context until the
 * agent looks for them. Claude Code does this itself; Mode A threads use Pi's `tool_search`.
 * Farstep's own rare tools wait for a search too (`RareTools.ts`).
 */

/** Farstep's own servers. Most of their tools are always loaded, so a quick question needs no search. */
const CORE: ReadonlySet<string> = new Set([
  MEMORY_SERVER,
  CARDS_SERVER,
  FILES_SERVER,
  PROJECT_SERVER,
  ARTIFACTS_SERVER,
  FOLDER_SERVER,
]);

/** Whether a server is Farstep's own, and not a connected one. */
export const isOwn = (server: string) => CORE.has(server);

/** Whether Claude Code loads all tools of a server at the start. */
export const alwaysLoaded = (server: string, kind: Kind) => isOwn(server) && !hasRare(server, kind);

/** Connected tools may take this share of the context window before they are deferred. */
const WINDOW_SHARE = 0.1;

/** And never more than this many tokens, however large the window: each model call reads them. */
const MOST_TOKENS = 10_000;

/** The window assumed for a model that Pi does not describe. */
const UNKNOWN_WINDOW = 128_000;

export interface ServerTools {
  readonly server: string;
  readonly tools: ReadonlyArray<McpTool>;
}

/** About four characters a token. */
const tokensOf = (tool: McpTool) =>
  (tool.name.length +
    (tool.description ?? "").length +
    JSON.stringify(tool.inputSchema ?? {}).length) /
  4;

/**
 * The tools that wait for a search: Farstep's rare ones, and those of the connected servers, all
 * of them or none when they are small.
 */
export const deferredTools = (
  groups: ReadonlyArray<ServerTools>,
  window: number | null,
  kind: Kind,
): ReadonlyArray<ServerTools> => {
  const tokens = groups
    .flatMap((group) => (isOwn(group.server) ? [] : group.tools))
    .reduce((sum, tool) => sum + tokensOf(tool), 0);

  const large = tokens > Math.min((window ?? UNKNOWN_WINDOW) * WINDOW_SHARE, MOST_TOKENS);

  return groups.flatMap(({ server, tools }) => {
    const waiting = isOwn(server)
      ? tools.filter((tool) => isRare(server, tool.name, kind))
      : large
        ? tools
        : [];

    return waiting.length === 0 ? [] : [{ server, tools: waiting }];
  });
};

/** Names listed for one server; the search finds the others. */
const NAMES_SHOWN = 40;

/** What the agent reads about the tools it can load: servers and tool names, no definitions. */
export const deferredPrompt = (deferred: ReadonlyArray<ServerTools>) =>
  deferred
    .map(({ server, tools }) => {
      const names = tools.slice(0, NAMES_SHOWN).map((tool) => tool.name);
      const more = tools.length - names.length;

      return `- ${server}: ${names.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
    })
    .join("\n");
