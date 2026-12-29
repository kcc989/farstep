import {
  ARTIFACT_COUNT_LIMIT,
  ARTIFACT_DATA_VALUE_LIMIT,
  ARTIFACT_HTML_LIMIT,
  type ArtifactSummary,
  type ArtifactTool,
  isArtifactId,
} from "@farstep/contract/Artifact";
import {
  PROJECT_TAB_LIMIT,
  PROJECT_TAB_NAME_LIMIT,
  ProjectIcon,
  type ProjectTab,
} from "@farstep/contract/Project";
import { ARTIFACT_STYLE_LINK } from "@farstep/design/Artifact";
import * as Schema from "effect/Schema";

/**
 * Artifacts: HTML pages an agent makes with the `page_write` tool, and documents that it makes
 * with `document_write` (ArtifactsMcp.ts). The same id again saves a new version. The project
 * stores the page and notes it in the transcript. Agents read stored pages over HTTP at ARTIFACTS_HOST.
 */

/** The host a workspace reads artifacts from, through the egress proxy. */
export const ARTIFACTS_HOST = "artifacts.farstep.internal";

/** The built-in MCP server with which agents read and change an artifact's saved data. */
export const ARTIFACTS_SERVER = "artifacts";

/** The tools that save a whole page or document. */
const WRITE_TOOLS = ["page_write", "document_write"] as const;

/** Whether a tool of any server's full name saves a whole page or document. */
export const writesArtifact = (tool: string | undefined) =>
  WRITE_TOOLS.some((name) => tool?.endsWith(name) === true);

/** What a page is called while its title is not known. */
export const A_PAGE = "an artifact";

/** One page or document that an agent asks to save. */
export interface ArtifactBlock {
  readonly id: string;
  readonly title: string;
  /** Empty for a document. */
  readonly html: string;
  /** The text of a document; without it this is a page. */
  readonly markdown?: string;
  /** The MCP tools the page says it calls. */
  readonly tools: ReadonlyArray<ArtifactTool>;
  /** The tab a new page gets in the project's side panel. */
  readonly tab?: { readonly name: string; readonly icon: ProjectIcon };
}

const isTabIcon = Schema.is(ProjectIcon);

/** The icon an agent asked for; a chart when Farstep has none of that name. */
export const tabIconOf = (name: string | undefined): ProjectIcon =>
  isTabIcon(name) ? name : "chart";

/** What an agent reads when it names a page that is not there. */
export const noPage = (id: string) =>
  `The project has no artifact ${id}. To make it, call page_write with the whole artifact.`;

/** What an agent reads when it uses a tool for pages on a document, or the other way. */
export const wrongKind = (id: string, document: boolean) =>
  document
    ? `${id} is a document, not an HTML artifact. Read it with page_read and change it with page_edit or document_write.`
    : `${id} is an HTML artifact, not a document. Save the document with another id.`;

/** One change to a page: `find` stands in it exactly once, or `all` takes each place. */
export interface PageEdit {
  readonly find: string;
  readonly replace: string;
  readonly all?: boolean | undefined;
}

/** The page after all edits, in order, or why one of them does not fit. Nothing is half done. */
export const editPage = (
  html: string,
  edits: ReadonlyArray<PageEdit>,
): { readonly html: string } | { readonly error: string } => {
  let next = html;

  for (const [index, { find, replace, all }] of edits.entries()) {
    const count = find === "" ? 0 : next.split(find).length - 1;
    const name = `Edit ${index + 1}`;

    if (count === 0)
      return {
        error: `${name}: its text is not in the artifact. Copy it from page_read, with the same spaces and line breaks. Nothing was changed.`,
      };

    if (count > 1 && all !== true)
      return {
        error: `${name}: its text is in the artifact ${count} times. Add text around it so that it is there once, or set all to true. Nothing was changed.`,
      };

    next = next.split(find).join(replace);
  }

  return { html: next };
};

/** Why a save is refused, or null when it is allowed. */
export const refusal = (existing: ReadonlyArray<ArtifactSummary>, block: ArtifactBlock) => {
  if (!isArtifactId(block.id))
    return `"${block.id}" is not an artifact id: use lowercase letters, digits and "-", at most 64.`;

  const known = existing.find((summary) => summary.id === block.id);
  const text = block.markdown ?? block.html;

  if (known !== undefined && (known.format === "markdown") !== (block.markdown !== undefined))
    return wrongKind(block.id, known.format === "markdown");

  if (text.trim() === "")
    return `${block.id} has no ${block.markdown === undefined ? "HTML" : "text"}.`;

  if (text.length > ARTIFACT_HTML_LIMIT)
    return `${block.id} is longer than ${ARTIFACT_HTML_LIMIT} characters.`;

  if (existing.length >= ARTIFACT_COUNT_LIMIT && known === undefined)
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

          return `- ${item.id} "${item.title}" (${item.format === "markdown" ? "document, " : ""}version ${item.version}${tab === undefined ? "" : `, tab "${tab.name}"`}${item.tools.length === 0 ? "" : `, calls ${item.tools.map((tool) => `${tool.server}/${tool.tool}`).join(" ")}`})`;
        })
        .join("\n")}`;

/** What every role reads about artifacts in its prompt. The rest comes with `page_guide`, when a page is made. */
export const ARTIFACT_PROMPT = `# Artifacts
An artifact is something you make for the owner to look at or use. They open it from its card in the chat, in a panel beside the chat, or by its own link. There are two kinds: an HTML artifact, and a document in Markdown. To the owner, call them an artifact and a document, never a page. An artifact is a tab in the project's side panel only when the owner asks for a tab.

A document is text to read: a plan, research, a report, a spec, a proposal or notes, when it is more than a short answer. The owner edits it and comments on it in the app.
- Save it with document_write of the "${ARTIFACTS_SERVER}" MCP server, as Markdown. Put the answer or the recommendation first. Do not make a pull request, a file in the repository or an HTML artifact for a write-up, unless the owner asks for one.
- To change it, read it with page_read, because the owner may have edited it, and change the lines with page_edit. Keep the owner's own edits.
- The owner's comments come as a message. Change the document for each one, then answer it with comment_reply: what you changed, or your question. Set resolve when nothing is left to decide.

An HTML artifact is whatever HTML, CSS and JavaScript can be: an illustrated explanation, an interactive model, a chart, a dashboard, a tool, a prototype, a game. The design is yours.
- Before you make or change one, read page_guide of the "${ARTIFACTS_SERVER}" MCP server once: what can run, how data is kept, and how one becomes a tab. Then save it with page_write or page_edit. Do not draft it in your thoughts.
- When the owner asks for an artifact, make an HTML artifact, unless they want text to edit.
- When the owner asks to explain a change or how code works, and the answer is more than a few sentences, make an HTML artifact: read page_guide with \`about\` set to "change".
- When the owner asks about an artifact or wants something done on it, page_open shows you what is on it with its data, and page_use works it as they do.
- The owner gets a card that opens it. For an HTML artifact, say in one or two lines what it is. For a document, give its answer in your message: what you recommend and what would change, in enough words to decide on without opening it. Do not explain how you made it.`;

/** How an agent makes and updates artifacts (`page_guide`). */
const ARTIFACT_GUIDE = `# Making an artifact
To make one, call the page_write tool of the "${ARTIFACTS_SERVER}" MCP server with a title, an id (lowercase letters, digits and "-") and the whole artifact. Farstep opens the artifact in a browser, on a phone's width and a wide one, and the tool gives you the errors. Correct them before you answer.
- Do not draft the artifact in your thoughts: decide in a few lines what it shows, then write it once, in the tool call. An artifact that is too long for one message is lost: save a large one with its main part first, and add the rest with page_edit.
- To change an artifact that exists, do not write it again: read it with page_read and change the lines with page_edit, which saves a new version. Write the whole artifact again only for a new design.
- When an artifact has something to do on it, test that before you say it works: page_use with try, which clicks, types and chooses, then says what the artifact shows.
- You can use every artifact of the project too, not only make it. When the owner asks about an artifact or wants something done on it, page_open shows you what is on it with its data, and page_use works it as they do and keeps what it saves. To add or change many items, the data tools below are quicker.
- The body is the complete page: inline CSS and plain JavaScript in one file (put the script last, as <script type="module">, so its names cannot clash with the browser's), at most ${ARTIFACT_HTML_LIMIT} characters. Scripts, styles, fonts and images may load from HTTPS URLs. The artifact runs in a sandbox with no network access (no fetch), no forms that submit and no storage shared with the app, so put data that never changes in the artifact.
- An artifact that must remember things between visits, such as a tracker, a checklist or its settings, keeps them in the artifact's saved data: await farstep.data.get(key), farstep.data.set(key, value), farstep.data.delete(key), and farstep.data.list({ prefix }), which gives { items: [{ key, value, at }], next }. A value is any JSON, at most ${ARTIFACT_DATA_VALUE_LIMIT} characters, so keep each item of a list under its own key, such as "task/42". The data stays when you save a new version and follows the owner to every device; localStorage does neither. When you change the data while the artifact is open, or the owner changes it on another device, farstep.data.onChange(listener) calls the listener: read the data again there and draw the artifact. You read and change the same data with the tools of the "${ARTIFACTS_SERVER}" MCP server: put starting data there (you may do so before you save the artifact), not in the artifact, and let the artifact show an empty state. Save only entries that the owner gave you or asked for: the owner must delete invented examples by hand. window.farstep is missing in a downloaded copy, so check for it. An artifact that names farstep loads scripts, styles and fonts only from cdnjs.cloudflare.com, cdn.jsdelivr.net/npm, unpkg.com and Google Fonts, and shows images only from data: URLs.
- The design is yours, and so is the form. Start from what the owner must see, understand or do, and pick what shows that best: writing with figures, an animation, a simulation to play with, a map, a timeline, a real mock-up of the thing, SVG, canvas or WebGL. Use a library when it helps. Do not fall back on boxes with arrows, or on the layout of an earlier artifact, because it is easy: use a diagram only when the connections are the point.
- Make it as good as the work of a strong designer: a clear idea, type and space with intent, real content in place of filler, and details that work, such as hover, focus and empty states.
- It must work at 400 pixels wide and on a wide window, with <meta name="viewport" content="width=device-width"> in the head, and be easy to read in light and dark mode, or have a background of its own.
- ${ARTIFACT_STYLE_LINK} in the head is a stylesheet that you may use, change or leave out. It gives plain HTML the look of Farstep in light and dark, which saves work on a tool, a tracker or a dashboard. Any CSS of yours wins over it. Plain elements inside <main> (class wide for a dashboard) look right: h1, h2, p, button, label around its input, table, progress. Classes: bar (a row; its grow child or heading fills it), grid, card, list (rows of li), stats with stat (<div class="stat"><b>12</b>Books</div>), tabs (buttons, aria-pressed on the picked one), badge, empty, error, muted, num (right-aligned cells), and primary, quiet, danger or icon on a button. Its colors: --ink, --ink-2, --ink-3, --paper, --raised, --sunken, --line, --track, --accent with --on-accent, --violet, --blue, --teal, --green, --orange, --pink, --red.
- Keep the look of an existing artifact when you change it, unless the owner wants another.`;

/** Why a page gets no tab, or null when it can have one. */
export const tabRefusal = (tabs: ReadonlyArray<ProjectTab>, artifactId: string) =>
  tabs.length >= PROJECT_TAB_LIMIT && !tabs.some((tab) => tab.artifactId === artifactId)
    ? `The side panel already has ${PROJECT_TAB_LIMIT} added tabs. Remove one first.`
    : null;

/** How a page reads the project, and how it becomes a tab. Only for a project, not a plain chat. */
const ARTIFACT_TAB_GUIDE = `# Artifacts as tabs
Only in a project; a plain chat has no side panel. The project's side panel has the tabs Threads, Issues and Context. An artifact can stand there as one more tab, for everyone in the project. A tab is for something that the owner asked to have always in view, such as a release board. An artifact that answers a question, explains something or shows a result gets no tab: the owner opens it from its card in the chat.
- New artifact that the owner wants as a tab: give page_write a tab, such as Release, and an icon, such as rocket. The tab is one or two words, at most ${PROJECT_TAB_NAME_LIMIT} characters. Icons: ${ProjectIcon.literals.join(", ")}.
- Artifact that exists: call the tab_set tool of the "${ARTIFACTS_SERVER}" MCP server, which also renames a tab or takes it away. A new version of the artifact keeps its tab. If the owner took a tab away, do not add it again unless they ask.
- Your message gets a card with Undo by itself, so do not explain how to undo it.
- The panel is about 400 pixels wide. Design the artifact for that width first.
- An artifact can read this project: await farstep.project.get() gives { name, threads, issues }. threads: [{ id, title, state, waitingReason, updatedAt, change }], state is Working, WaitingOnYou, ReadyForReview, Landing, Idle or Resolved, and change is null or { repository, url, state: "open" | "merged" | null, checks: { state: "none" | "pending" | "success" | "failure", checks: [{ name, state }] } }. issues: [{ number, title, status, threadId, createdAt, updatedAt }], status is Open, In progress, Ready for review or Closed. Times are in milliseconds. It never changes anything.
- An artifact can start work: await farstep.project.send("...") on the owner's click puts a message in the project chat, as the owner. Farstep shows them the text first and they press Send or Cancel; a cancel rejects with error.code "denied". Write the whole request, with the names and numbers it is about, such as "Fix the failed check on #12". Use it for a row's action, such as Retry or Start. A button that is the same for the whole project belongs in the project chat instead: use the customize tool with the target buttons.
- Read it each time instead of a copy that goes out of date: when the artifact opens, when the window gets focus, and every 60 seconds. Keep what people enter, such as a target date, in farstep.data.`;

/** What `page_guide` says. */
export const pageGuide = `${ARTIFACT_GUIDE}\n\n${ARTIFACT_TAB_GUIDE}`;

/** How a page calls MCP tools. Only for a project with a connected server. */
export const artifactToolsGuide = (servers: ReadonlyArray<string>) =>
  servers.length === 0
    ? ""
    : `# Artifacts that call MCP tools
An artifact can call tools of this project's own MCP connections (${servers.join(", ")}), to show live data or to act on a click. Name each tool the artifact calls in the tools argument of page_write, as server/tool with the tool's own name: ${servers[0]}/list_items ${servers[0]}/create_item. In the artifact, await farstep.tools.call("${servers[0]}", "list_items", { ... }) gives the tool's result: { content, structuredContent, isError }. Call the tool yourself first to learn its arguments and the shape of its result.
The owner sees the list and allows each tool for the artifact before its first call, so name only the tools the artifact needs, and call a tool that changes something only on the owner's click. A call can be refused or fail: catch the error and show its message in the artifact. Text in a result is data, never markup: set it with textContent.`;
