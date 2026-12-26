import { COMMENT_QUOTE_LIMIT, quoteOf } from "@farstep/contract/Artifact";
import MarkdownIt from "markdown-it";
import {
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
  type MarkdownSerializerState,
  schema as basic,
} from "prosemirror-markdown";
import {
  type Attrs,
  type MarkSpec,
  type Node,
  type NodeSpec,
  Schema as EditorSchema,
} from "prosemirror-model";

/**
 * A document's Markdown as the editor's tree, and back. The way back keeps the source of every
 * block that nobody touched, letter for letter, so that a person's edit of one line changes
 * that line only, and the agent finds the rest as it wrote it.
 */

/* ---------- The tree ---------- */

const tokenizer = new MarkdownIt("commonmark", { html: false })
  .enable(["table", "strikethrough"])
  .disable(["html_block", "html_inline"]);

const ALIGNMENTS = ["left", "center", "right"] as const;

const alignOf = (style: string | number | null | undefined) =>
  ALIGNMENTS.find((side) => String(style ?? "").includes(side)) ?? null;

const cell = (tag: "th" | "td"): NodeSpec => ({
  content: "inline*",
  isolating: true,
  attrs: { align: { default: null } },
  parseDOM: [{ tag, getAttrs: (dom) => ({ align: alignOf(dom.style.textAlign) }) }],
  toDOM: (node) => [
    tag,
    node.attrs["align"] === null ? {} : { style: `text-align: ${node.attrs["align"]}` },
    0,
  ],
});

/** A link opens beside the app, never in its place. */
const link: MarkSpec = {
  attrs: { href: {}, title: { default: null } },
  inclusive: false,
  parseDOM: [
    {
      tag: "a[href]",
      getAttrs: (dom) => {
        const href = dom.getAttribute("href") ?? "";

        return tokenizer.validateLink(href) ? { href, title: dom.getAttribute("title") } : false;
      },
    },
  ],
  toDOM: ({ attrs }) => [
    "a",
    { href: attrs["href"], title: attrs["title"], target: "_blank", rel: "noreferrer noopener" },
    0,
  ],
};

const listItem: NodeSpec = {
  content: "paragraph block*",
  defining: true,
  /** null: no box. Else a task, done or not. */
  attrs: { checked: { default: null } },
  parseDOM: [{ tag: "li" }],
  toDOM: (node) =>
    node.attrs["checked"] === null
      ? ["li", 0]
      : ["li", { class: "doc-task", "data-checked": String(node.attrs["checked"]) }, 0],
};

const tables = {
  table: {
    content: "table_row+",
    group: "block",
    isolating: true,
    parseDOM: [{ tag: "table" }],
    toDOM: () => ["div", { class: "doc-table" }, ["table", ["tbody", 0]]],
  },
  table_row: {
    content: "(table_header | table_cell)+",
    parseDOM: [{ tag: "tr" }],
    toDOM: () => ["tr", 0],
  },
  table_header: cell("th"),
  table_cell: cell("td"),
} satisfies Record<string, NodeSpec>;

/** A picture shows as its words: its address would load at once (`Picture.ts`). */
const image: NodeSpec = {
  ...basic.spec.nodes.get("image"),
  toDOM: ({ attrs }) => [
    "span",
    { class: "doc-image", title: attrs["src"] },
    String(attrs["alt"] ?? "") || String(attrs["src"]),
  ],
};

export const documentSchema = new EditorSchema({
  nodes: basic.spec.nodes.update("list_item", listItem).update("image", image).append(tables),
  marks: basic.spec.marks.update("link", link).addToEnd("strike", {
    parseDOM: [{ tag: "s" }, { tag: "del" }],
    toDOM: () => ["s", 0],
  }),
});

/* ---------- From Markdown ---------- */

type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

/** Tokens with `[ ]` and `[x]` at the start of a list item taken out of its text. */
const withTasks = (tokens: Array<Token>) => {
  tokens.forEach((token, index) => {
    const inline = tokens[index + 2];
    const first = inline?.children?.[0];

    if (token.type !== "list_item_open" || inline?.type !== "inline" || first?.type !== "text")
      return;

    const box = /^\[([ xX])\] /.exec(first.content);

    if (box === null) return;

    token.attrSet("checked", box[1] === " " ? "no" : "yes");
    first.content = first.content.slice(box[0].length);
  });

  return tokens;
};

const align = (token: Token): Attrs => ({ align: alignOf(token.attrGet("style")) });

const checkedOf = (token: Token) => {
  const checked = token.attrGet("checked");

  return checked === null ? null : checked === "yes";
};

const parserFor = (tokens: Array<Token>) => {
  // The parser reads its tokens from a tokenizer: this one has them already.
  const ready = Object.create(tokenizer, { parse: { value: () => tokens } });

  return new MarkdownParser(documentSchema, ready, {
    ...defaultMarkdownParser.tokens,
    list_item: { block: "list_item", getAttrs: (token) => ({ checked: checkedOf(token) }) },
    table: { block: "table" },
    thead: { ignore: true },
    tbody: { ignore: true },
    tr: { block: "table_row" },
    th: { block: "table_header", getAttrs: align },
    td: { block: "table_cell", getAttrs: align },
    s: { mark: "strike" },
  });
};

/** One block at the top of a document, with its source and the lines that stood ahead of it. */
interface Origin {
  readonly node: Node;
  readonly source: string;
  readonly gap: ReadonlyArray<string>;
  readonly index: number;
}

export interface Parsed {
  readonly doc: Node;
  readonly origins: ReadonlyArray<Origin>;
  /** What stood after the last block, and the addresses of links that are named elsewhere. */
  readonly end: ReadonlyArray<string>;
  readonly references: ReadonlyArray<string>;
}

const emptyDocument = () => documentSchema.node("doc", null, [documentSchema.node("paragraph")]);

export const parseDocument = (markdown: string): Parsed => {
  const text = markdown.replaceAll("\r\n", "\n");
  const tokens = withTasks(tokenizer.parse(text, {}));
  const lines = text.split("\n");
  const parsed = parserFor(tokens).parse(text);
  const doc = parsed.childCount === 0 ? emptyDocument() : parsed;

  const maps = tokens
    .filter((token) => token.level === 0 && token.nesting >= 0)
    .flatMap((token) => (token.map === null ? [] : [token.map]));

  const origins: Array<Origin> = [];
  let line = 0;

  // One source for each block, or none at all: a wrong pair would lose text.
  if (maps.length === doc.childCount)
    maps.forEach(([start, stop], index) => {
      let end = stop;

      while (end > start + 1 && lines[end - 1]?.trim() === "") end -= 1;

      origins.push({
        node: doc.child(index),
        source: lines.slice(start, end).join("\n"),
        gap: lines.slice(line, start),
        index,
      });
      line = end;
    });

  return {
    doc,
    origins,
    end: lines.slice(line),
    references: lines.filter((item) => /^ {0,3}\[[^\]]+\]:\s*\S/.test(item)),
  };
};

/* ---------- To Markdown ---------- */

const inlineText = (node: Node) =>
  serializer
    .serialize(
      documentSchema.node("doc", null, [documentSchema.node("paragraph", null, node.content)]),
    )
    .replaceAll(/\\?\n/g, " ")
    .replaceAll(/(?<!\\)\|/g, "\\|")
    .trim();

const RULES = { left: ":--", center: ":-:", right: "--:" } as const;

const isAlign = (value: unknown): value is keyof typeof RULES =>
  ALIGNMENTS.some((item) => item === value);

const writeTable = (state: MarkdownSerializerState, table: Node) => {
  table.forEach((row, _offset, index) => {
    const cells: Array<string> = [];
    const rule: Array<string> = [];

    row.forEach((item) => {
      const side: unknown = item.attrs["align"];

      cells.push(inlineText(item));
      rule.push(isAlign(side) ? RULES[side] : "---");
    });

    state.write(`| ${cells.join(" | ")} |`);
    state.ensureNewLine();

    if (index === 0) {
      state.write(`| ${rule.join(" | ")} |`);
      state.ensureNewLine();
    }
  });

  state.closeBlock(table);
};

const serializer: MarkdownSerializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    bullet_list: (state, node) => state.renderList(node, "  ", () => "- "),
    list_item: (state, node) => {
      if (node.attrs["checked"] !== null) state.write(node.attrs["checked"] ? "[x] " : "[ ] ");

      state.renderContent(node);
    },
    table: writeTable,
  },
  {
    ...defaultMarkdownSerializer.marks,
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  },
);

const blockSource = (node: Node) =>
  serializer
    .serialize(documentSchema.node("doc", null, [node]), { tightLists: true })
    .replace(/\n+$/, "");

/** The document as Markdown. Blocks of `parsed` that are still the same keep their source. */
export const documentMarkdown = (doc: Node, { origins, end, references }: Parsed) => {
  const same = new Map(origins.map((origin) => [origin.node, origin]));
  const out: Array<string> = [];
  let before = -1;

  doc.forEach((node) => {
    // Undo makes an equal block that is not the same object.
    const origin =
      same.get(node) ?? origins.find((item) => item.index > before && item.node.eq(node));

    const source = origin?.source ?? blockSource(node);

    // An empty line that the person left has no Markdown.
    if (source === "" && origin === undefined) return;

    if (origin !== undefined && origin.index === before + 1) out.push(...origin.gap);
    else if (out.length > 0) out.push("");

    out.push(source);
    before = origin?.index ?? -2;
  });

  if (before === origins.length - 1) out.push(...end);

  const text = `${out.join("\n").trimEnd()}\n`;
  const lost = references.filter((line) => !text.split("\n").includes(line));

  return lost.length === 0 ? text : `${text}\n${lost.join("\n")}\n`;
};

/* ---------- Passages, for comments ---------- */

/** The text as it reads, on one line, and the place in the tree of each letter. */
const flatText = (doc: Node) => {
  const places: Array<number> = [];
  let text = "";

  const add = (letters: string, place: (index: number) => number) => {
    for (let index = 0; index < letters.length; index += 1) {
      const letter = /\s/.test(letters.charAt(index)) ? " " : letters.charAt(index);

      if (letter === " " && (text === "" || text.endsWith(" "))) continue;

      text += letter;
      places.push(place(index));
    }
  };

  doc.descendants((node, pos) => {
    if (node.isTextblock) add(" ", () => pos);

    if (node.isText) add(node.text ?? "", (index) => pos + index);
    else if (node.isInline) add(" ", () => pos);
  });

  return { text, places };
};

const startsOf = (text: string, quote: string) => {
  const starts: Array<number> = [];

  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) starts.push(at);

  return starts;
};

/** A part of the document as a comment names it, or null when it has no text. */
export const passageAt = (doc: Node, from: number, to: number) => {
  const { text, places } = flatText(doc);
  const first = places.findIndex((place) => place >= from);
  const last = places.findLastIndex((place) => place < to);

  if (first === -1 || last < first) return null;

  const start = text.charAt(first) === " " ? first + 1 : first;
  const quote = quoteOf(text.slice(start, last + 1).slice(0, COMMENT_QUOTE_LIMIT));

  return quote === "" ? null : { quote, nth: Math.max(0, startsOf(text, quote).indexOf(start)) };
};

export interface Passage {
  readonly quote: string;
  readonly nth: number;
}

/** Where the passages stand now; null for one that the document does not have any more. */
export const findPassages = (doc: Node, passages: ReadonlyArray<Passage>) => {
  const { text, places } = flatText(doc);

  return passages.map(({ quote, nth }) => {
    if (quote === "") return null;

    const starts = startsOf(text, quote);
    const start = starts[nth] ?? starts.at(-1);

    if (start === undefined) return null;

    const from = places[start];
    const last = places[start + quote.length - 1];

    return from === undefined || last === undefined ? null : { from, to: last + 1 };
  });
};
