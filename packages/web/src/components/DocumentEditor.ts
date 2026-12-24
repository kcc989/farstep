import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Mount, UiSchema } from "effect/ui";
import {
  baseKeymap,
  chainCommands,
  exitCode,
  setBlockType,
  toggleMark,
} from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type MarkType, type NodeType, Slice } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import {
  type Command,
  EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
} from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import {
  documentMarkdown,
  documentSchema,
  findPassages,
  type Parsed,
  parseDocument,
  passageAt,
} from "../client/DocumentText.ts";

/**
 * The text of a document, to read and to type in. It is a ProseMirror view on a node of its own:
 * the app gives it the text and the comments, and hears what the person does. Markdown signs work
 * while typing ("## ", "- ", "[ ] ", "**bold**"), and selected text gets a small bar of buttons.
 */

export const DocumentEvent = UiSchema.TaggedEnum({
  /** The person changed the text. */
  Changed: { markdown: Schema.String },
  /** The comments whose passage is in the text, in the order of the text. */
  Placed: { ids: Schema.Array(Schema.String) },
  /** The person wants to comment on this passage. */
  Asked: { quote: Schema.String, nth: Schema.Number },
  /** The person pressed a marked passage. */
  Picked: { id: Schema.String },
  Saves: {},
});

export type DocumentEvent = typeof DocumentEvent.Type;

const Passage = Schema.Struct({ quote: Schema.String, nth: Schema.Number });

const Mark = Schema.Struct({ id: Schema.String, ...Passage.fields });

const Args = Schema.Struct({
  text: Schema.String,
  /** The version of the text. A new one replaces what the editor holds, except the person's own. */
  version: Schema.Number,
  /** Goes up when the person drops their changes: the text then replaces them too. */
  resets: Schema.Number,
  editable: Schema.Boolean,
  marks: Schema.Array(Mark),
  /** The comment that the person looks at. */
  picked: Schema.NullOr(Schema.String),
  /** The passage of the comment that the person writes now. */
  asked: Schema.NullOr(Passage),
});

type Args = typeof Args.Type;

/* ---------- The schema's parts by name ---------- */

const nodeOf = (name: string): NodeType => {
  const type = documentSchema.nodes[name];

  if (type === undefined) throw new Error(`The document schema has no ${name}.`);

  return type;
};

const markOf = (name: string): MarkType => {
  const type = documentSchema.marks[name];

  if (type === undefined) throw new Error(`The document schema has no ${name}.`);

  return type;
};

const PARAGRAPH = nodeOf("paragraph");
const HEADING = nodeOf("heading");
const CODE_BLOCK = nodeOf("code_block");
const LIST_ITEM = nodeOf("list_item");
const BULLETS = nodeOf("bullet_list");
const ROW = nodeOf("table_row");
const CELL = nodeOf("table_cell");

/* ---------- Typing ---------- */

const markRule = (find: RegExp, type: MarkType) =>
  new InputRule(find, (state, match, start, end) => {
    const text = match[1] ?? "";

    return state.tr
      .replaceWith(start, end, documentSchema.text(text, [type.create()]))
      .removeStoredMark(type);
  });

const linkRule = new InputRule(
  /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)$/,
  (state, match, start, end) =>
    state.tr.replaceWith(
      start,
      end,
      documentSchema.text(match[1] ?? "", [markOf("link").create({ href: match[2] })]),
    ),
);

/** "[ ] " at the start of a list item makes it a task. */
const taskRule = new InputRule(/^\[([ xX]?)\] $/, (state, match, start, end) => {
  const { $from } = state.selection;

  if ($from.depth < 2 || $from.node(-1).type !== LIST_ITEM || $from.index(-1) !== 0) return null;

  return state.tr
    .setNodeAttribute($from.before(-1), "checked", /x/i.test(match[1] ?? ""))
    .delete(start, end);
});

const rules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,4})\s$/, HEADING, (match) => ({ level: match[1]?.length ?? 2 })),
    textblockTypeInputRule(/^```$/, CODE_BLOCK),
    wrappingInputRule(/^\s*>\s$/, nodeOf("blockquote")),
    wrappingInputRule(/^\s*[-*]\s$/, BULLETS, { tight: true }),
    wrappingInputRule(/^(\d+)\.\s$/, nodeOf("ordered_list"), (match) => ({
      order: Number(match[1]),
      tight: true,
    })),
    taskRule,
    markRule(/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, markOf("strong")),
    markRule(/(?<![*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, markOf("em")),
    markRule(/`([^`]+)`$/, markOf("code")),
    linkRule,
  ],
});

/** The depth of the table row that the cursor is in, or null. */
const rowDepth = ({ selection: { $from } }: EditorState) => {
  for (let depth = $from.depth; depth > 0; depth -= 1)
    if ($from.node(depth).type === ROW) return depth;

  return null;
};

/** Go to the next cell, or the one before. After the last cell comes a new row. */
const toCell =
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
const removeRow: Command = (state, dispatch) => {
  const depth = rowDepth(state);
  const { $from, empty } = state.selection;

  if (depth === null || !empty || $from.node(depth).textContent !== "") return false;

  if ($from.index(depth - 1) === 0) return false;

  const { tr } = state;

  tr.delete($from.before(depth), $from.after(depth));
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve($from.before(depth)), -1)));

  return true;
};

const newItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const item = $from.depth < 2 ? null : $from.node(-1);
  const task = item?.type === LIST_ITEM && item.attrs["checked"] !== null;

  return splitListItem(LIST_ITEM, task ? { checked: false } : undefined)(state, dispatch);
};

const newLine: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodeOf("hard_break").create()).scrollIntoView());

  return true;
};

const heading: Command = (state, dispatch, view) =>
  state.selection.$from.parent.type === HEADING
    ? setBlockType(PARAGRAPH)(state, dispatch, view)
    : setBlockType(HEADING, { level: 2 })(state, dispatch, view);

const list: Command = chainCommands(liftListItem(LIST_ITEM), wrapInList(BULLETS));

const keys = (save: () => void) =>
  keymap({
    "Mod-s": () => {
      save();

      return true;
    },
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    "Mod-b": toggleMark(markOf("strong")),
    "Mod-i": toggleMark(markOf("em")),
    "Mod-e": toggleMark(markOf("code")),
    "Shift-Enter": chainCommands(exitCode, newLine),
    "Mod-Enter": exitCode,
    Enter: chainCommands(toCell(1), newItem),
    Backspace: removeRow,
    Tab: chainCommands(toCell(1), sinkListItem(LIST_ITEM)),
    "Shift-Tab": chainCommands(toCell(-1), liftListItem(LIST_ITEM)),
  });

/* ---------- Marked passages ---------- */

const passages = new PluginKey<DecorationSet>("passages");

const drawPassages = new Plugin<DecorationSet>({
  key: passages,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, old) => {
      const next: DecorationSet | undefined = tr.getMeta(passages);

      return next ?? old.map(tr.mapping, tr.doc);
    },
  },
  props: { decorations: (state) => passages.getState(state) },
});

/** Marks the passages of the comments, and gives the ids of those that it found, in order. */
const mark = (view: EditorView, { marks, picked, asked }: Args) => {
  const { doc } = view.state;
  const places = findPassages(doc, [...marks, ...(asked === null ? [] : [asked])]);
  const drawn: Array<Decoration> = [];
  const found: Array<{ readonly id: string; readonly from: number }> = [];

  places.forEach((place, index) => {
    if (place === null) return;

    const comment = marks[index];
    const shown = comment === undefined || comment.id === picked;

    if (comment !== undefined) found.push({ id: comment.id, from: place.from });

    drawn.push(
      Decoration.inline(place.from, place.to, {
        class: shown ? "doc-mark picked" : "doc-mark",
        ...(comment === undefined ? undefined : { "data-comment": comment.id }),
      }),
    );
  });

  view.dispatch(view.state.tr.setMeta(passages, DecorationSet.create(doc, drawn)));

  return found.toSorted((a, b) => a.from - b.from).map((item) => item.id);
};

/* ---------- The bar over selected text ---------- */

const BUTTONS: ReadonlyArray<{
  readonly label: string;
  readonly className?: string;
  readonly name: string;
  readonly run: Command;
}> = [
  { label: "B", className: "bold", name: "Bold", run: toggleMark(markOf("strong")) },
  { label: "I", className: "italic", name: "Italic", run: toggleMark(markOf("em")) },
  { label: "Code", name: "Code", run: toggleMark(markOf("code")) },
  { label: "Heading", name: "Heading", run: heading },
  { label: "List", name: "List", run: list },
];

const selectionBar = (host: HTMLElement, comment: (view: EditorView) => void) =>
  new Plugin({
    view: (view) => {
      const bar = document.createElement("div");

      bar.className = "doc-bubble";
      bar.setAttribute("role", "toolbar");
      bar.setAttribute("aria-label", "Selected text");
      bar.hidden = true;

      const add = (label: string, name: string, className: string, press: () => void) => {
        const button = document.createElement("button");

        button.type = "button";
        button.textContent = label;
        button.title = name;
        button.setAttribute("aria-label", name);
        button.className = className;
        // The text keeps its selection while the person presses the button.
        button.addEventListener("pointerdown", (event) => event.preventDefault());
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", press);
        bar.appendChild(button);
      };

      for (const { label, name, className, run } of BUTTONS)
        add(label, name, className ?? "", () => {
          run(view.state, view.dispatch, view);
          view.focus();
        });

      add("Comment", "Comment on this text", "comment", () => comment(view));
      host.appendChild(bar);

      const place = () => {
        const { from, to, empty } = view.state.selection;

        bar.hidden =
          empty ||
          !view.editable ||
          !(view.state.selection instanceof TextSelection) ||
          view.state.doc.textBetween(from, to, " ").trim() === "";

        if (bar.hidden) return;

        const start = view.coordsAtPos(from);
        const end = view.coordsAtPos(to, -1);
        const box = host.getBoundingClientRect();

        // On a phone the system has a menu of its own over the text.
        const below =
          globalThis.matchMedia("(pointer: coarse)").matches ||
          start.top - box.top < bar.offsetHeight + 8;

        const middle = (start.left + (end.top > start.top ? box.right : end.right)) / 2;
        const left = middle - box.left - bar.offsetWidth / 2;

        bar.style.left = `${Math.max(0, Math.min(left, box.width - bar.offsetWidth))}px`;
        bar.style.top = `${below ? end.bottom - box.top + 8 : start.top - box.top - bar.offsetHeight - 6}px`;
      };

      return { update: place, destroy: () => bar.remove() };
    },
  });

/* ---------- The mount ---------- */

/** How many of its own last texts the editor knows again when they come back from the app. */
const OWN_TEXTS = 8;

export const DocumentEditor = Mount.makeStream(
  "DocumentEditor",
  { args: Args },
  (host: HTMLElement, first, changes) =>
    Stream.callback<DocumentEvent>((queue) => {
      const tell = (event: DocumentEvent) => {
        Queue.offerUnsafe(queue, event);
      };

      const comment = (view: EditorView) => {
        const { from, to } = view.state.selection;
        const passage = passageAt(view.state.doc, from, to);

        if (passage === null) return;

        // The passage is marked from now on, so the selection and its bar can go.
        view.dispatch(
          view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(to), -1)),
        );
        // Letters typed before the comment's field is there must not go into the document.
        view.dom.blur();
        tell(DocumentEvent.Asked(passage));
      };

      return Effect.gen(function* () {
        let args = first;
        let parsed: Parsed = parseDocument(first.text);
        let own: ReadonlyArray<string> = [];
        let placed = "";

        const stateOf = () =>
          EditorState.create({
            doc: parsed.doc,
            plugins: [
              rules,
              keys(() => tell(DocumentEvent.Saves())),
              keymap(baseKeymap),
              history(),
              drawPassages,
              selectionBar(host, comment),
            ],
          });

        const draw = (view: EditorView) => {
          const ids = mark(view, args);

          if (ids.join() === placed) return;

          placed = ids.join();
          tell(DocumentEvent.Placed({ ids }));
        };

        const view = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new EditorView(host, {
                state: stateOf(),
                editable: () => args.editable,
                attributes: { "aria-label": "Document text", spellcheck: "true" },
                clipboardTextParser: (text) => Slice.maxOpen(parseDocument(text).doc.content),
                handleClickOn: (editor, _pos, node, at, event) => {
                  const target = event.target;

                  // The box of a task is drawn in the space ahead of its text.
                  if (
                    node.type !== LIST_ITEM ||
                    node.attrs["checked"] === null ||
                    !editor.editable ||
                    !(target instanceof HTMLLIElement) ||
                    event.offsetX > 24
                  )
                    return false;

                  editor.dispatch(
                    editor.state.tr.setNodeAttribute(at, "checked", node.attrs["checked"] !== true),
                  );

                  return true;
                },
                handleClick: (editor, _pos, event) => {
                  const target = event.target instanceof Element ? event.target : null;
                  const link = target?.closest("a");

                  if (link && editor.editable && (event.metaKey || event.ctrlKey)) {
                    globalThis.open(link.href, "_blank", "noopener,noreferrer");

                    return true;
                  }

                  const id = target?.closest("[data-comment]")?.getAttribute("data-comment");

                  if (id !== null && id !== undefined) tell(DocumentEvent.Picked({ id }));

                  return false;
                },
                dispatchTransaction(this: EditorView, tr) {
                  this.updateState(this.state.apply(tr));

                  if (!tr.docChanged) return;

                  const markdown = documentMarkdown(this.state.doc, parsed);

                  own = [...own.slice(1 - OWN_TEXTS), markdown];
                  tell(DocumentEvent.Changed({ markdown }));
                },
              }),
          ),
          (editor) => Effect.sync(() => editor.destroy()),
        );

        draw(view);

        yield* changes.pipe(
          Stream.runForEach((next) =>
            Effect.sync(() => {
              const before = args;

              args = next;

              const dropped = next.resets !== before.resets;

              const isNew =
                next.version !== before.version &&
                !(next.version > before.version && own.includes(next.text));

              if (dropped || isNew) {
                parsed = parseDocument(next.text);
                own = [];
                view.updateState(stateOf());
              }

              if (next.editable !== before.editable) view.setProps({});

              draw(view);
            }),
          ),
        );
      });
    }),
);
