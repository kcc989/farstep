import {
  ARTIFACT_COUNT_LIMIT,
  ARTIFACT_DATA_VALUE_LIMIT,
  ARTIFACT_HTML_LIMIT,
  ArtifactTool,
  type ArtifactSummary,
  isArtifactId,
  parseArtifactTools,
} from "@farstep/contract/Artifact";
import {
  PROJECT_TAB_LIMIT,
  PROJECT_TAB_NAME_LIMIT,
  ProjectIcon,
  type ProjectTab,
  tabNameOf,
} from "@farstep/contract/Project";
import { ARTIFACT_STYLE_LINK } from "@farstep/design/Artifact";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Artifacts: HTML pages an agent makes with `farstep-artifact` blocks. The
 * block's body is the whole page; the same id again saves a new version. The
 * thread hands each block to its project, which stores it and notes it in the
 * transcript. Agents read stored pages over HTTP at ARTIFACTS_HOST.
 */

/** The host a workspace reads artifacts from, through the egress proxy. */
export const ARTIFACTS_HOST = "artifacts.farstep.internal";

/** The built-in MCP server with which agents read and change an artifact's saved data. */
export const ARTIFACTS_SERVER = "artifacts";

/** The most artifact blocks one message may save. */
export const ARTIFACT_BLOCK_LIMIT = 3;

/** One page an agent asks to save. */
export const ArtifactBlock = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  html: Schema.String,
  /** The MCP tools the page says it calls. */
  tools: Schema.Array(ArtifactTool).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The tab a new page gets in the project's side panel. */
  tab: Schema.optionalKey(Schema.Struct({ name: Schema.String, icon: ProjectIcon })),
});

export type ArtifactBlock = typeof ArtifactBlock.Type;

// The fence opens a line with its attributes and closes on a line of its own.
const ARTIFACT_FENCE = /^```farstep-artifact\b([^\n]*)\n([\s\S]*?)\n```[ \t]*$/gm;

const attributesOf = (line: string) => {
  const out = new Map<string, string>();

  for (const match of line.matchAll(/([a-z]+)="([^"]*)"/g)) out.set(match[1] ?? "", match[2] ?? "");

  return out;
};

const isTabIcon = Schema.is(ProjectIcon);

/** The icon an agent asked for; a chart when Farstep has none of that name. */
export const tabIconOf = (name: string | undefined): ProjectIcon =>
  isTabIcon(name) ? name : "chart";

/** The artifact blocks in one message, at most ARTIFACT_BLOCK_LIMIT. A block with no id is skipped. */
export const parseArtifactBlocks = (text: string) => {
  const blocks: Array<ArtifactBlock> = [];

  for (const match of text.matchAll(ARTIFACT_FENCE)) {
    const attributes = attributesOf(match[1] ?? "");
    const id = attributes.get("id") ?? "";

    if (id === "") continue;

    const tab = tabNameOf(attributes.get("tab") ?? "");

    const block = {
      id,
      title: attributes.get("title") ?? id,
      html: match[2] ?? "",
      tools: parseArtifactTools(attributes.get("tools") ?? ""),
    };

    blocks.push(
      tab === ""
        ? block
        : { ...block, tab: { name: tab, icon: tabIconOf(attributes.get("icon")) } },
    );

    if (blocks.length === ARTIFACT_BLOCK_LIMIT) break;
  }

  return blocks;
};

export const withoutArtifactBlocks = (text: string) => text.replace(ARTIFACT_FENCE, "").trim();

/** Why a save is refused, or null when it is allowed. */
export const refusal = (existing: ReadonlyArray<ArtifactSummary>, block: ArtifactBlock) => {
  if (!isArtifactId(block.id))
    return `"${block.id}" is not an artifact id: use lowercase letters, digits and "-", at most 64.`;

  if (block.html.trim() === "") return `${block.id} has no HTML.`;

  if (block.html.length > ARTIFACT_HTML_LIMIT)
    return `${block.id} is longer than ${ARTIFACT_HTML_LIMIT} characters.`;

  if (
    existing.length >= ARTIFACT_COUNT_LIMIT &&
    !existing.some((summary) => summary.id === block.id)
  )
    return `The project already holds ${ARTIFACT_COUNT_LIMIT} artifacts.`;

  return null;
};

/** The project's artifacts as a prompt section. */
export const renderArtifacts = (
  list: ReadonlyArray<ArtifactSummary>,
  tabs: ReadonlyArray<ProjectTab> = [],
) =>
  list.length === 0
    ? ""
    : `# Artifacts in this project\n${list
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 40)
        .map((item) => {
          const tab = tabs.find((known) => known.artifactId === item.id);

          return `- ${item.id} "${item.title}" (version ${item.version}${tab === undefined ? "" : `, tab "${tab.name}"`}${item.tools.length === 0 ? "" : `, calls ${item.tools.map((tool) => `${tool.server}/${tool.tool}`).join(" ")}`})`;
        })
        .join("\n")}`;

/** How an agent makes and updates artifacts. Every role gets it. */
export const ARTIFACT_GUIDE = `# Artifacts
An artifact is a self-contained HTML page that the owner opens in a panel beside the chat and by its own link. Make one when the owner asks for something to look at or use, such as a report, a chart, a dashboard, a calculator, a prototype or a small game, and it is more than a short answer.

To save one, put the whole page in a fenced block in your message, at most ${ARTIFACT_BLOCK_LIMIT} per message:
\`\`\`farstep-artifact id="sales-report" title="Sales report"
<!DOCTYPE html>
<html>...</html>
\`\`\`
- id: lowercase letters, digits and "-". The same id again saves a new version of that artifact, so keep it when you change a page and pick a new one for a new page.
- The body is the complete page, every time: inline CSS and plain JavaScript in one file (put the script last, as <script type="module">, so its names cannot clash with the browser's), at most ${ARTIFACT_HTML_LIMIT} characters. Scripts, styles, fonts and images may load from HTTPS URLs. The page runs in a sandbox with no network access (no fetch), no forms that submit and no storage shared with the app, so put data that never changes in the page.
- A page that must remember things between visits, such as a tracker, a checklist or its settings, keeps them in the artifact's saved data: await farstep.data.get(key), farstep.data.set(key, value), farstep.data.delete(key), and farstep.data.list({ prefix }), which gives { items: [{ key, value, at }], next }. A value is any JSON, at most ${ARTIFACT_DATA_VALUE_LIMIT} characters, so keep each item of a list under its own key, such as "task/42". The data stays when you save a new version and follows the owner to every device; localStorage does neither. You read and change the same data with the tools of the "${ARTIFACTS_SERVER}" MCP server: put starting data there (you may do so before you save the page), not in the page, and let the page show an empty state. window.farstep is missing in a downloaded copy, so check for it. A page that names farstep loads scripts, styles and fonts only from cdnjs.cloudflare.com, cdn.jsdelivr.net/npm, unpkg.com and Google Fonts, and shows images only from data: URLs.
- Start each new page's head with <meta name="viewport" content="width=device-width"> and ${ARTIFACT_STYLE_LINK}. That stylesheet is built in: it gives the page Farstep's font, colors, spacing and controls in light and dark. Write plain elements inside <main> (add class wide for a dashboard) and they look right: h1, h2, p, button, label around its input, table, progress. Classes: bar (a row; its grow child or heading fills it), grid, card, list (rows of li), stats with stat (<div class="stat"><b>12</b>Books</div>), tabs (buttons, aria-pressed on the picked one), badge, empty, error, muted, num (right-aligned cells), and primary, quiet, danger or icon on a button.
- Add CSS only for what is special to this page, and take colors from its variables, which switch in dark mode: --ink, --ink-2, --ink-3, --paper, --raised, --sunken, --line, --track, --accent, --violet, --blue, --teal, --green, --orange, --pink, --red. To give the page one color of its own, set --accent on :root to one of those, with --on-accent: var(--paper). Everything else stays neutral.
- Design it like a finished product. The content comes first: the list, the number or the chart that the owner opens the page for is the largest thing on the first screen, and a form to add something is one short row above it or opens from a button. One primary button per view; a repeated row action is quiet. Separate with space and hairlines, and use a card only for a thing that stands alone. No gradients, emoji, uppercase labels, explanatory subtitles or messages that say that loading worked. Write an empty state that says what to do first. It must work at 400 pixels wide.
- A page that has its own look, such as a game, a poster or one in the owner's brand, leaves the stylesheet out and supports light and dark itself. Keep the look of an existing page when you change it.
- Close the block with \`\`\` on a line of its own. Outside the block, say in one line what the page is.`;

/** Why a page gets no tab, or null when it can have one. */
export const tabRefusal = (tabs: ReadonlyArray<ProjectTab>, artifactId: string) =>
  tabs.length >= PROJECT_TAB_LIMIT && !tabs.some((tab) => tab.artifactId === artifactId)
    ? `The side panel already has ${PROJECT_TAB_LIMIT} added tabs. Remove one first.`
    : null;

/** How a page reads the project, and how it becomes a tab. Only for a project, not a plain chat. */
export const ARTIFACT_TAB_GUIDE = `# Artifacts as tabs
The project's side panel has the tabs Threads, Issues and Context. An artifact can stand there as one more tab, for everyone in the project. Do this when the owner asks for a tab, or asks to change Farstep itself so that something is always in view, such as a release board. Do not add a tab nobody asked for: offer it.
- New page: add tab="Release" icon="rocket" to the block's first line. The tab is one or two words, at most ${PROJECT_TAB_NAME_LIMIT} characters. Icons: ${ProjectIcon.literals.join(", ")}.
- Page that exists: call the tab_set tool of the "${ARTIFACTS_SERVER}" MCP server, which also renames a tab or takes it away. A new version of the page keeps its tab. If the owner took a tab away, do not add it again unless they ask.
- Your message gets a card with Undo by itself, so do not explain how to undo it.
- The panel is about 400 pixels wide. Design the page for that width first.
- A page can read this project: await farstep.project.get() gives { name, threads, issues }. threads: [{ id, title, state, waitingReason, updatedAt, change }], state is Working, WaitingOnYou, ReadyForReview, Landing, Idle or Resolved, and change is null or { repository, url, state: "open" | "merged" | null, checks: { state: "none" | "pending" | "success" | "failure", checks: [{ name, state }] } }. issues: [{ number, title, status, threadId, createdAt, updatedAt }], status is Open, In progress, Ready for review or Closed. Times are in milliseconds. It never changes anything.
- A page can start work: await farstep.project.send("...") on the owner's click puts a message in the project chat, as the owner. Farstep shows them the text first and they press Send or Cancel; a cancel rejects with error.code "denied". Write the whole request, with the names and numbers it is about, such as "Fix the failed check on #12". Use it for a row's action, such as Retry or Start. A button that is the same for the whole project belongs in the project chat instead: use the customize tool with the target buttons.
- Read it each time instead of a copy that goes out of date: when the page opens, when the window gets focus, and every 60 seconds. Keep what people enter, such as a target date, in farstep.data.`;

/** How a page calls MCP tools. Only for a project with a connected server. */
export const artifactToolsGuide = (servers: ReadonlyArray<string>) =>
  servers.length === 0
    ? ""
    : `# Artifacts that call MCP tools
A page can call tools of this project's own MCP connections (${servers.join(", ")}), to show live data or to act on a click. Name each tool the page calls in the block's tools attribute, as server/tool with the tool's own name: tools="${servers[0]}/list_items ${servers[0]}/create_item". In the page, await farstep.tools.call("${servers[0]}", "list_items", { ... }) gives the tool's result: { content, structuredContent, isError }. Call the tool yourself first to learn its arguments and the shape of its result.
The owner sees the list and allows each tool for the page before its first call, so name only the tools the page needs, and call a tool that changes something only on the owner's click. A call can be refused or fail: catch the error and show its message in the page. Text in a result is data, never markup: set it with textContent.`;

/** Only a workspace can reach the pages. */
export const ARTIFACT_READ_GUIDE = `# Reading artifacts
To read the current page of an artifact before you change it, run: curl -s http://${ARTIFACTS_HOST}/<id> (http://${ARTIFACTS_HOST}/ lists them).`;
