import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as Markdown from "effect/ui/html/Markdown";
import * as MarkdownParser from "effect/ui/html/MarkdownParser";

/*
 * Documents: artifacts in Markdown (format="markdown" on the block). The app
 * renders them itself, so they need no sandbox and no page code. The owner
 * edits the text, which saves a new version, and comments on its blocks.
 * Comments are the artifact's saved data under DOCUMENT_COMMENT_PREFIX, so an
 * agent reads them with the `artifacts` MCP server like any other data.
 */

/** The key prefix of a document's comments in the artifact's saved data. */
export const DOCUMENT_COMMENT_PREFIX = "comment/";

/** The most characters of the passage a comment quotes. */
export const COMMENT_QUOTE_LIMIT = 300;

/** The most characters of one comment. */
export const COMMENT_TEXT_LIMIT = 4000;

/** One comment of the owner on a block of a document. */
export const DocumentComment = Schema.Struct({
  /** The text of the block it is about, cut at COMMENT_QUOTE_LIMIT. */
  quote: Schema.String,
  text: Schema.String,
  /** The version the owner read. */
  version: Schema.Number,
  at: Schema.Number,
  /** When it went to the agent in a message; null while it waits. */
  sentAt: Schema.NullOr(Schema.Number),
});

export type DocumentComment = typeof DocumentComment.Type;

/** A new comment's key: it sorts by time. */
export const commentKey = (at: number, salt: string) =>
  `${DOCUMENT_COMMENT_PREFIX}${at.toString(36).padStart(9, "0")}-${salt}`;

/** A list answer of an artifact's saved data (ArtifactData `list`), as JSON text. */
const Listed = Schema.Struct({
  items: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Unknown })),
});

const decodeListed = Schema.decodeUnknownOption(Schema.fromJsonString(Listed));

const decodeComment = Schema.decodeUnknownOption(DocumentComment);

/** The comments in a list answer, oldest first. A value that is no comment is skipped. */
export const commentsOf = (json: string) =>
  Option.match(decodeListed(json), {
    onNone: () => [],
    onSome: ({ items }) =>
      items.flatMap((item) =>
        Option.match(decodeComment(item.value), {
          onNone: () => [],
          onSome: (comment) => [{ key: item.key, comment }],
        }),
      ),
  });

/** The comments that have not gone to the agent yet. */
export const waitingComments = (json: string) =>
  commentsOf(json).filter((item) => item.comment.sentAt === null);

const parse = (markdown: string) =>
  MarkdownParser.parseMarkdownLenient(markdown, { islands: {} }).document;

/** The plain text of inline content: no marks, links as their words. */
export const inlineText = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((item) =>
      Match.valueTags(item, {
        Text: ({ value }) => value,
        InlineCode: ({ value }) => value,
        HardBreak: () => " ",
        Image: ({ alt }) => alt,
        Emphasis: (inner) => inlineText(inner.content),
        Strong: (inner) => inlineText(inner.content),
        Strikethrough: (inner) => inlineText(inner.content),
        Link: (inner) => inlineText(inner.content),
        InlineIsland: (inner) => inlineText(inner.content),
      }),
    )
    .join("");

/** The plain text of a block, on one line, for a comment's quote. */
export const blockText = (block: Markdown.Block): string =>
  Match.valueTags(block, {
    Heading: ({ content }) => inlineText(content),
    Paragraph: ({ content }) => inlineText(content),
    CodeBlock: ({ value }) => value,
    List: ({ items }) => items.flatMap((item) => item.blocks.map(blockText)).join(" "),
    Blockquote: ({ blocks }) => blocks.map(blockText).join(" "),
    Island: ({ blocks }) => blocks.map(blockText).join(" "),
    Table: ({ headerRow, bodyRows }) =>
      [headerRow, ...bodyRows]
        .map((row) => row.cells.map((cell) => inlineText(cell.content)).join(" | "))
        .join(" "),
    ThematicBreak: () => "",
  });

/** A block's text as a comment quotes it. */
export const quoteOf = (block: Markdown.Block) => {
  const text = blockText(block).replaceAll(/\s+/g, " ").trim();

  return text.length > COMMENT_QUOTE_LIMIT ? `${text.slice(0, COMMENT_QUOTE_LIMIT - 1)}…` : text;
};

/** The comments as one message to the agent that wrote the document. */
export const commentsMessage = (
  document: { readonly id: string; readonly title: string; readonly version: number },
  comments: ReadonlyArray<DocumentComment>,
) =>
  [
    `Comments on the document ${document.id} "${document.title}" (version ${document.version}). Work on each one, then save the document again with the same id. When one is done, delete its key under "${DOCUMENT_COMMENT_PREFIX}" with the artifacts data_delete tool.`,
    ...comments.map((comment) => {
      const quote = comment.quote === "" ? "" : `> ${comment.quote}\n`;

      return `${quote}${comment.text.trim()}`;
    }),
  ].join("\n\n");

/** One heading of a document's table of contents. */
export interface TocEntry {
  readonly level: Markdown.HeadingLevel;
  /** The heading's plain text. */
  readonly text: string;
  /** The id its heading gets in the page, unique in the document, for a #link. */
  readonly id: string;
}

/** A heading's text as an id: lowercase words joined by "-", or "section" when none are left. */
export const slugOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "") || "section";

/**
 * The table of contents of a document: one entry for each heading of level 2
 * and 3, in order. Level 1 is the title and deeper levels are too fine.
 *
 * Each id is `slugOf` of the heading's plain text (`inlineText` of its content).
 * Two headings can have the same text, so ids must stay unique: the second
 * "Risks" gets "risks-2", the third "risks-3".
 *
 * Only top-level headings count: a heading inside a list or a quote is not part
 * of the outline. The reader shows the contents when there are 3 or more
 * entries, and gives the headings these ids in the same order.
 *
 * TODO(owner): implement this. Walk `document.blocks`, keep the headings of
 * level 2 or 3, and count how often each slug was used. The tests in
 * Document.test.ts ("tableOfContents") say what it must return: remove their
 * `.skip` when you start.
 */
export const tableOfContents = (document: Markdown.Document): ReadonlyArray<TocEntry> => {
  void document;

  return [];
};

/* ---------- A document as an HTML page, for the Mac app ---------- */

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const safeUrl = (url: string) => (/^(https?:|mailto:|#)/i.test(url) ? url : "#");

const inlineHtml = (content: ReadonlyArray<Markdown.Inline>): string =>
  content
    .map((item) =>
      Match.valueTags(item, {
        Text: ({ value }) => escape(value),
        InlineCode: ({ value }) => `<code>${escape(value)}</code>`,
        HardBreak: () => "<br>",
        Emphasis: (inner) => `<em>${inlineHtml(inner.content)}</em>`,
        Strong: (inner) => `<strong>${inlineHtml(inner.content)}</strong>`,
        Strikethrough: (inner) => `<s>${inlineHtml(inner.content)}</s>`,
        Link: (link) =>
          `<a href="${escape(safeUrl(link.url))}" target="_blank" rel="noreferrer">${inlineHtml(link.content)}</a>`,
        Image: (image) => `<img src="${escape(safeUrl(image.url))}" alt="${escape(image.alt)}">`,
        InlineIsland: (inner) => inlineHtml(inner.content),
      }),
    )
    .join("");

const ALIGN = { None: "", Left: "left", Center: "center", Right: "right" } as const;

const cellHtml = (
  tag: "th" | "td",
  cells: Markdown.TableRow,
  alignments: Markdown.Table["alignments"],
) =>
  cells.cells
    .map((cell, index) => {
      const align = ALIGN[alignments[index] ?? "None"];

      return `<${tag}${align === "" ? "" : ` style="text-align:${align}"`}>${inlineHtml(cell.content)}</${tag}>`;
    })
    .join("");

const blockHtml = (block: Markdown.Block, ids: Map<Markdown.Block, string>): string => {
  const inner = (blocks: ReadonlyArray<Markdown.Block>) =>
    blocks.map((item) => blockHtml(item, ids)).join("");

  return Match.valueTags(block, {
    Heading: (heading) => {
      const id = ids.get(heading);

      return `<h${heading.level}${id === undefined ? "" : ` id="${escape(id)}"`}>${inlineHtml(heading.content)}</h${heading.level}>`;
    },
    Paragraph: ({ content }) => `<p>${inlineHtml(content)}</p>`,
    CodeBlock: ({ value }) => `<pre><code>${escape(value)}</code></pre>`,
    List: (list) => {
      const tag = list.isOrdered ? "ol" : "ul";
      const start = Option.getOrElse(list.startNumber, () => 1);

      return `<${tag}${list.isOrdered && start !== 1 ? ` start="${start}"` : ""}>${list.items
        .map((item) => {
          const box = Option.match(item.checked, {
            onNone: () => "",
            onSome: (checked) => `<input type="checkbox" disabled${checked ? " checked" : ""}> `,
          });

          return `<li>${box}${inner(item.blocks)}</li>`;
        })
        .join("")}</${tag}>`;
    },
    Blockquote: ({ blocks }) => `<blockquote>${inner(blocks)}</blockquote>`,
    ThematicBreak: () => "<hr>",
    Table: (table) =>
      `<div class="table"><table><thead><tr>${cellHtml("th", table.headerRow, table.alignments)}</tr></thead><tbody>${table.bodyRows
        .map((row) => `<tr>${cellHtml("td", row, table.alignments)}</tr>`)
        .join("")}</tbody></table></div>`,
    Island: ({ blocks }) => inner(blocks),
  });
};

/** The headings of a document with the ids of its table of contents, in order. */
export const headingIds = (document: Markdown.Document) => {
  const toc = tableOfContents(document);
  const ids = new Map<Markdown.Block, string>();
  let next = 0;

  for (const block of document.blocks) {
    const entry = toc[next];

    if (!Predicate.isTagged(block, "Heading") || entry === undefined || entry.level !== block.level)
      continue;

    ids.set(block, entry.id);
    next += 1;
  }

  return ids;
};

/** Only what a document needs; the shared stylesheet does the rest. */
const DOCUMENT_STYLE = `main{max-width:720px}main>*+*{margin-top:14px}main>*+:is(h2,h3){margin-top:32px}
p,li{line-height:1.65}ul,ol{padding-left:1.4em;margin-bottom:0}li+li{margin-top:4px}
blockquote{margin-inline:0;padding-left:14px;border-left:3px solid var(--line);color:var(--ink-2)}
code{padding:.1em .3em;border-radius:5px;background:var(--sunken)}pre code{padding:0;background:none}
.table{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{font-weight:600}
a{color:var(--blue)}`;

/**
 * A document as a whole page with the shared stylesheet, for a view that
 * frames pages (the Mac app). All text is escaped and links go only to http,
 * https and mailto addresses, so the page holds no markup an agent wrote.
 */
export const documentPage = (title: string, markdown: string) => {
  const document = parse(markdown);
  const ids = headingIds(document);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><link rel="stylesheet" href="farstep.css"><style>${DOCUMENT_STYLE}</style></head><body><main>${document.blocks
    .map((block) => blockHtml(block, ids))
    .join("")}</main></body></html>`;
};
