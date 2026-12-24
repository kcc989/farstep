import { lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { MarkType, Node, NodeType } from "prosemirror-model";
import { liftListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import {
  type Command,
  type EditorState,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import type { IconName } from "../ui/Icons.ts";
import { documentSchema } from "../client/DocumentText.ts";

/** What the keys and the bar of the document editor do with the text. */

/* ---------- The schema's parts by name ---------- */

export const nodeOf = (name: string): NodeType => {
  const type = documentSchema.nodes[name];

  if (type === undefined) throw new Error(`The document schema has no ${name}.`);

  return type;
};

export const markOf = (name: string): MarkType => {
  const type = documentSchema.marks[name];

  if (type === undefined) throw new Error(`The document schema has no ${name}.`);

  return type;
};

const PARAGRAPH = nodeOf("paragraph");
export const HEADING = nodeOf("heading");
export const CODE_BLOCK = nodeOf("code_block");
export const LIST_ITEM = nodeOf("list_item");
export const BULLETS = nodeOf("bullet_list");
const NUMBERS = nodeOf("ordered_list");
const QUOTE = nodeOf("blockquote");
const TABLE = nodeOf("table");
const HEAD = nodeOf("table_header");
const ROW = nodeOf("table_row");
const CELL = nodeOf("table_cell");

/** The nearest node around the cursor that `is` accepts, with its depth. */
const around = ({ selection: { $from } }: EditorState, is: (node: Node) => boolean) => {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);

    if (is(node)) return { node, depth, at: $from.before(depth) };
  }

  return null;
};

const listAround = (state: EditorState) =>
  around(state, ({ type }) => type === BULLETS || type === NUMBERS);

/* ---------- Blocks ---------- */

/** The list items that the selection touches, without those that only hold them. */
const itemsIn = ({ doc, selection: { from, to } }: Pick<EditorState, "doc" | "selection">) => {
  const items: Array<{ readonly node: Node; readonly at: number }> = [];

  doc.nodesBetween(from, to, (node, at) => {
    const text = node.firstChild;

    if (node.type === LIST_ITEM && text && from <= at + 1 + text.nodeSize && to > at)
      items.push({ node, at });
  });

  return items;
};

const check = (tr: Transaction, checked: boolean | null) => {
  for (const { at } of itemsIn(tr)) tr.setNodeAttribute(at, "checked", checked);

  return tr;
};

const isTask = (state: EditorState) =>
  around(state, ({ type }) => type === LIST_ITEM)?.node.attrs["checked"] != null;

const toggleHeading =
  (level: number): Command =>
  (state, dispatch, view) =>
    isHeading(level)(state)
      ? setBlockType(PARAGRAPH)(state, dispatch, view)
      : setBlockType(HEADING, { level })(state, dispatch, view);

const isHeading = (level: number) => (state: EditorState) => {
  const { parent } = state.selection.$from;

  return parent.type === HEADING && parent.attrs["level"] === level;
};

const isList = (type: NodeType) => (state: EditorState) =>
  listAround(state)?.node.type === type && !isTask(state);

/** Makes a list of the text. A list of the other kind, or of tasks, changes its kind. */
const toggleList =
  (type: NodeType): Command =>
  (state, dispatch, view) => {
    const list = listAround(state);

    if (list === null) return wrapInList(type, { tight: true })(state, dispatch, view);

    if (isList(type)(state)) return liftListItem(LIST_ITEM)(state, dispatch, view);

    dispatch?.(
      check(state.tr, null).setNodeMarkup(list.at, type, { tight: list.node.attrs["tight"] }),
    );

    return true;
  };

const toggleTasks: Command = (state, dispatch, view) => {
  if (listAround(state) !== null) {
    dispatch?.(check(state.tr, isTask(state) ? null : false));

    return true;
  }

  return wrapInList(BULLETS, { tight: true })(
    state,
    dispatch && ((tr) => dispatch(check(tr, false))),
    view,
  );
};

const isQuote = (state: EditorState) => around(state, ({ type }) => type === QUOTE) !== null;

const isCode = (state: EditorState) => state.selection.$from.parent.type === CODE_BLOCK;

const hasMark = (type: MarkType) => (state: EditorState) => {
  const { from, to, empty, $from } = state.selection;

  return empty
    ? type.isInSet(state.storedMarks ?? $from.marks()) !== undefined
    : state.doc.rangeHasMark(from, to, type);
};

const LINK = markOf("link");

/** The address of the link at the cursor or in the selected text. */
export const linkAt = ({ doc, selection }: EditorState): string | null => {
  const { $from, from, to } = selection;
  let href: string | null = LINK.isInSet($from.marks())?.attrs["href"] ?? null;

  doc.nodesBetween(from, to, (node) => {
    href ??= LINK.isInSet(node.marks)?.attrs["href"] ?? null;
  });

  return href;
};

/** The whole link around the cursor, or the selected text. */
const linkRange = ({ selection }: EditorState) => {
  const { $from, from, to, empty } = selection;

  if (!empty) return { from, to };

  const link = LINK.isInSet($from.marks());

  if (link === undefined) return null;

  const { parent } = $from;
  let first = $from.index();
  let last = first;

  // At the end of a link the cursor stands ahead of the next piece of text.
  if (first === parent.childCount || !link.isInSet(parent.child(first).marks)) first -= 1;
  else last += 1;

  while (first > 0 && link.isInSet(parent.child(first - 1).marks)) first -= 1;

  while (last < parent.childCount && link.isInSet(parent.child(last).marks)) last += 1;

  const placeOf = (index: number) => {
    let at = $from.start();

    for (let child = 0; child < index; child += 1) at += parent.child(child).nodeSize;

    return at;
  };

  return { from: placeOf(first), to: placeOf(Math.max(last, first + 1)) };
};

/** An address as a person writes it. */
export const addressOf = (text: string) => {
  const url = text.trim();

  return url === "" || /^(https?:\/\/|mailto:)/i.test(url) ? url : `https://${url}`;
};

/** Puts the address on the text. An empty one takes the link away. */
export const setLink =
  (text: string): Command =>
  (state, dispatch) => {
    const range = linkRange(state);

    if (range === null) return false;

    const href = addressOf(text);
    const tr = state.tr.removeMark(range.from, range.to, LINK);

    dispatch?.(href === "" ? tr : tr.addMark(range.from, range.to, LINK.create({ href })));

    return true;
  };

export const canLink = (state: EditorState) => linkRange(state) !== null && !isCode(state);

/* ---------- Tables ---------- */

/** The depth of the table row that the cursor is in, or null. */
const rowDepth = ({ selection: { $from } }: EditorState) => {
  for (let depth = $from.depth; depth > 0; depth -= 1)
    if ($from.node(depth).type === ROW) return depth;

  return null;
};

/** Go to the next cell, or the one before. After the last cell comes a new row. */
export const toCell =
  (step: 1 | -1): Command =>
  (state, dispatch) => {
    const depth = rowDepth(state);

    if (depth === null) return false;

    const { $from } = state.selection;
    const table = $from.node(depth - 1);
    const row = $from.node(depth);

    const isLast =
      $from.index(depth) === row.childCount - 1 && $from.index(depth - 1) === table.childCount - 1;

    const { tr } = state;

    if (step === 1 && isLast) {
      const cells: Array<ReturnType<typeof CELL.create>> = [];

      row.forEach((cell) => cells.push(CELL.create({ align: cell.attrs["align"] })));

      const end = $from.after(depth);

      tr.insert(end, ROW.create(null, cells)).setSelection(TextSelection.create(tr.doc, end + 2));
    } else {
      const edge = step === 1 ? $from.after(depth + 1) : $from.before(depth + 1);
      const next = Selection.findFrom(tr.doc.resolve(edge), step, true);

      if (next === null) return true;

      tr.setSelection(next);
    }

    dispatch?.(tr.scrollIntoView());

    return true;
  };

/** Backspace in a row with no text takes the row away, but not the head of the table. */
export const removeRow: Command = (state, dispatch) => {
  const depth = rowDepth(state);
  const { $from, empty } = state.selection;

  if (depth === null || !empty || $from.node(depth).textContent !== "") return false;

  if ($from.index(depth - 1) === 0) return false;

  const { tr } = state;

  tr.delete($from.before(depth), $from.after(depth));
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve($from.before(depth)), -1)));

  return true;
};

export const newItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const item = $from.depth < 2 ? null : $from.node(-1);
  const task = item?.type === LIST_ITEM && item.attrs["checked"] !== null;

  return splitListItem(LIST_ITEM, task ? { checked: false } : undefined)(state, dispatch);
};

export const newLine: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodeOf("hard_break").create()).scrollIntoView());

  return true;
};

/** Changes the table around the cursor: `change` gets its rows and the place of the cursor. */
const changeTable =
  (
    change: (
      rows: ReadonlyArray<ReadonlyArray<Node>>,
      place: { readonly row: number; readonly column: number },
    ) => {
      readonly rows: ReadonlyArray<ReadonlyArray<Node>>;
      readonly row: number;
      readonly column: number;
    } | null,
  ): Command =>
  (state, dispatch) => {
    const depth = rowDepth(state);

    if (depth === null) return false;

    const { $from } = state.selection;
    const table = $from.node(depth - 1);
    const place = { row: $from.index(depth - 1), column: $from.index(depth) };

    const next = change(
      table.children.map((row) => row.children),
      place,
    );

    if (next === null) return false;

    const made = TABLE.create(
      null,
      next.rows.map((cells) => ROW.create(null, cells)),
    );

    const start = $from.before(depth - 1);
    const tr = state.tr.replaceWith(start, $from.after(depth - 1), made);
    let at = start + 1;

    for (const row of made.children.slice(0, next.row)) at += row.nodeSize;

    for (const cell of made.child(next.row).children.slice(0, next.column)) at += cell.nodeSize;

    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView());

    return true;
  };

const addRow = changeTable((rows, { row, column }) => ({
  rows: rows.toSpliced(
    row + 1,
    0,
    (rows[0] ?? []).map((cell) => CELL.create({ align: cell.attrs["align"] })),
  ),
  row: row + 1,
  column,
}));

const addColumn = changeTable((rows, { row, column }) => ({
  rows: rows.map((cells, index) =>
    cells.toSpliced(column + 1, 0, (index === 0 ? HEAD : CELL).create()),
  ),
  row,
  column: column + 1,
}));

/** The first row is the head, which a table must have. */
const deleteRow = changeTable((rows, { row, column }) =>
  row === 0 ? null : { rows: rows.toSpliced(row, 1), row: Math.min(row, rows.length - 2), column },
);

const deleteColumn = changeTable((rows, { row, column }) => {
  const columns = rows[0]?.length ?? 0;

  return columns < 2
    ? null
    : {
        rows: rows.map((cells) => cells.toSpliced(column, 1)),
        row,
        column: Math.min(column, columns - 2),
      };
});

const deleteTable: Command = (state, dispatch) => {
  const table = around(state, ({ type }) => type === TABLE);

  if (table === null) return false;

  // A document holds one block at least.
  const tr = state.tr.replaceWith(table.at, table.at + table.node.nodeSize, PARAGRAPH.create());

  dispatch?.(tr.setSelection(TextSelection.create(tr.doc, table.at + 1)).scrollIntoView());

  return true;
};

const threeCells = (type: NodeType) => [type.create(), type.create(), type.create()];

/** An empty table with a head and two rows, after the block that the cursor is in. */
const addTable: Command = (state, dispatch) => {
  const { $from } = state.selection;

  if (rowDepth(state) !== null || $from.depth === 0) return false;

  const table = TABLE.create(null, [
    ROW.create(null, threeCells(HEAD)),
    ROW.create(null, threeCells(CELL)),
    ROW.create(null, threeCells(CELL)),
  ]);

  const block = $from.node(1);
  const isEmpty = block.type === PARAGRAPH && block.content.size === 0;
  const start = isEmpty ? $from.before(1) : $from.after(1);
  const tr = state.tr.replaceWith(start, $from.after(1), table);

  dispatch?.(tr.setSelection(TextSelection.create(tr.doc, start + 3)).scrollIntoView());

  return true;
};

export const inTable = (state: EditorState) => rowDepth(state) !== null;

/* ---------- The tools of the bar ---------- */

export interface Tool {
  readonly name: string;
  /** An icon, or a short word. */
  readonly face: { readonly icon: IconName } | { readonly word: string };
  readonly run: Command;
  readonly isOn?: (state: EditorState) => boolean;
}

const markTool = (name: string, face: Tool["face"], mark: string): Tool => ({
  name,
  face,
  run: toggleMark(markOf(mark)),
  isOn: hasMark(markOf(mark)),
});

const headingTool = (level: number): Tool => ({
  name: `Heading ${level}`,
  face: { word: `H${level}` },
  run: toggleHeading(level),
  isOn: isHeading(level),
});

export const HEADINGS: ReadonlyArray<Tool> = [headingTool(1), headingTool(2), headingTool(3)];

const BOLD = markTool("Bold", { word: "B" }, "strong");
const ITALIC = markTool("Italic", { icon: "italic" }, "em");
const CODE = markTool("Code", { icon: "inlineCode" }, "code");

export const MARKS: ReadonlyArray<Tool> = [
  BOLD,
  ITALIC,
  markTool("Strikethrough", { icon: "strike" }, "strike"),
  CODE,
];

/** The tools over selected text. */
export const QUICK: ReadonlyArray<Tool> = [BOLD, ITALIC, CODE];

export const LISTS: ReadonlyArray<Tool> = [
  {
    name: "Bullet list",
    face: { icon: "bulletList" },
    run: toggleList(BULLETS),
    isOn: isList(BULLETS),
  },
  {
    name: "Numbered list",
    face: { icon: "numberList" },
    run: toggleList(NUMBERS),
    isOn: isList(NUMBERS),
  },
  { name: "Task list", face: { icon: "taskList" }, run: toggleTasks, isOn: isTask },
];

export const BLOCKS: ReadonlyArray<Tool> = [
  {
    name: "Quote",
    face: { icon: "quote" },
    run: (state, dispatch, view) => (isQuote(state) ? lift : wrapIn(QUOTE))(state, dispatch, view),
    isOn: isQuote,
  },
  {
    name: "Code block",
    face: { icon: "codeBlock" },
    run: (state, dispatch, view) =>
      setBlockType(isCode(state) ? PARAGRAPH : CODE_BLOCK)(state, dispatch, view),
    isOn: isCode,
  },
  { name: "Table", face: { icon: "table" }, run: addTable },
];

export const TABLES: ReadonlyArray<Tool> = [
  { name: "Add a row", face: { word: "+ Row" }, run: addRow },
  { name: "Add a column", face: { word: "+ Column" }, run: addColumn },
  { name: "Delete the row", face: { word: "− Row" }, run: deleteRow },
  { name: "Delete the column", face: { word: "− Column" }, run: deleteColumn },
  { name: "Delete the table", face: { word: "Delete table" }, run: deleteTable },
];
