import {
  ARTIFACT_COUNT_LIMIT,
  ARTIFACT_HTML_LIMIT,
  type ArtifactSummary,
  isArtifactId,
} from "@farstep/contract/Artifact";
import * as Schema from "effect/Schema";

/**
 * Artifacts: HTML pages an agent makes with `farstep-artifact` blocks. The
 * block's body is the whole page; the same id again saves a new version. The
 * thread hands each block to its project, which stores it and notes it in the
 * transcript. Agents read stored pages over HTTP at ARTIFACTS_HOST.
 */

/** The host a workspace reads artifacts from, through the egress proxy. */
export const ARTIFACTS_HOST = "artifacts.farstep.internal";

/** The most artifact blocks one message may save. */
export const ARTIFACT_BLOCK_LIMIT = 3;

/** One page an agent asks to save. */
export const ArtifactBlock = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  html: Schema.String,
});

export type ArtifactBlock = typeof ArtifactBlock.Type;

// The fence opens a line with its attributes and closes on a line of its own.
const ARTIFACT_FENCE = /^```farstep-artifact\b([^\n]*)\n([\s\S]*?)\n```[ \t]*$/gm;

const attributesOf = (line: string) => {
  const out = new Map<string, string>();

  for (const match of line.matchAll(/([a-z]+)="([^"]*)"/g)) out.set(match[1] ?? "", match[2] ?? "");

  return out;
};

/** The artifact blocks in one message, at most ARTIFACT_BLOCK_LIMIT. A block with no id is skipped. */
export const parseArtifactBlocks = (text: string) => {
  const blocks: Array<ArtifactBlock> = [];

  for (const match of text.matchAll(ARTIFACT_FENCE)) {
    const attributes = attributesOf(match[1] ?? "");
    const id = attributes.get("id") ?? "";

    if (id === "") continue;

    blocks.push({ id, title: attributes.get("title") ?? id, html: match[2] ?? "" });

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
export const renderArtifacts = (list: ReadonlyArray<ArtifactSummary>) =>
  list.length === 0
    ? ""
    : `# Artifacts in this project\n${list
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 40)
        .map((item) => `- ${item.id} "${item.title}" (version ${item.version})`)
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
- The body is the complete page, every time: inline CSS and plain JavaScript in one file, at most ${ARTIFACT_HTML_LIMIT} characters. Scripts, styles, fonts and images may load from HTTPS URLs. The page runs in a sandbox with no network access (no fetch), no forms that submit and no storage shared with the app, so put the data in the page.
- Use sans-serif fonts, readable sizes, and support light and dark with prefers-color-scheme.
- Close the block with \`\`\` on a line of its own. Outside the block, say in one line what the page is.`;

/** Only a workspace can reach the pages. */
export const ARTIFACT_READ_GUIDE = `# Reading artifacts
To read the current page of an artifact before you change it, run: curl -s http://${ARTIFACTS_HOST}/<id> (http://${ARTIFACTS_HOST}/ lists them).`;
