import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Mount, UiSchema } from "effect/ui";
import { baseKeymap, chainCommands, exitCode, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type MarkType, Slice } from "prosemirror-model";
import { liftListItem, sinkListItem } from "prosemirror-schema-list";
import { EditorState, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import {
  documentMarkdown,
  documentSchema,
  findPassages,
  type Parsed,
  parseDocument,
  passageAt,
} from "../client/DocumentText.ts";
import { showChats } from "../client/Shortcuts.ts";
import { type IconName, iconPaths } from "../ui/Icons.ts";
import {
  BLOCKS,
  BULLETS,
  canLink,
  CODE_BLOCK,
  HEADING,
  HEADINGS,
  inTable,
  linkAt,
  LIST_ITEM,
  LISTS,
  markOf,
  MARKS,
  newItem,
  newLine,
  nodeOf,
  QUICK,
  removeRow,
  setLink,
  TABLES,
  toCell,
  type Tool,
} from "./DocumentCommands.ts";
import { Passage, Sought } from "../client/Passage.ts";

/**
 * The text of a document, to read and to type in. It is a ProseMirror view on a node of its own:
 * the app gives it the text and the comments, and hears what the person does. Markdown signs work
 * while typing ("## ", "- ", "[ ] ", "**bold**"). The bar over the text formats it, and selected text
 * gets a small bar of its own.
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
  /** Whether the text has the passage that the person came for. */
  Sought: { found: Schema.Boolean },
  Saves: {},
});

export type DocumentEvent = typeof DocumentEvent.Type;

const Mark = Schema.Struct({ id: Schema.String, ...Passage.fields });

const Args = Schema.Struct({
  text: Schema.String,
  /** The name of the document, for a text that does not start with a title. */
  title: Schema.NullOr(Schema.String),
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
  /** The passage that the person came for: the text goes there each time that `at` is new. */
  sought: Schema.optional(Sought),
});

type Args = typeof Args.Type;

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

const keys = (save: () => void, link: () => void) =>
  keymap({
    "Mod-k": () => {
      link();

      return true;
    },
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
    // The editor keeps this key from the app.
    Escape: showChats,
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

/**
 * Marks the passages of the comments, and gives the ids of those that it found, in order, and where
 * the passage starts that the person came for.
 */
const mark = (view: EditorView, { marks, picked, asked }: Args, sought: Passage | undefined) => {
  const { doc } = view.state;
  const places = findPassages(doc, [...marks, ...(asked === null ? [] : [asked])]);
  const spot = sought === undefined ? null : (findPassages(doc, [sought])[0] ?? null);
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

  if (spot !== null) {
    drawn.push(Decoration.inline(spot.from, spot.to, { class: "doc-sought" }));
  }

  view.dispatch(view.state.tr.setMeta(passages, DecorationSet.create(doc, drawn)));

  return {
    ids: found.toSorted((a, b) => a.from - b.from).map((item) => item.id),
    spot: spot?.from ?? null,
  };
};

/* ---------- The bars ---------- */

const SVG = "http://www.w3.org/2000/svg";

const drawIcon = (name: IconName) => {
  const svg = document.createElementNS(SVG, "svg");

  const attributes = {
    width: "16",
    height: "16",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  };

  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);

  for (const d of iconPaths[name]) {
    const path = document.createElementNS(SVG, "path");

    path.setAttribute("d", d);
    svg.appendChild(path);
  }

  return svg;
};

const drawButton = (name: string, face: Tool["face"], press: () => void) => {
  const button = document.createElement("button");

  button.type = "button";
  button.title = name;
  button.setAttribute("aria-label", name);
  button.appendChild("icon" in face ? drawIcon(face.icon) : document.createTextNode(face.word));
  // The text keeps its selection while the person presses the button.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", press);

  return button;
};

const addAll = (parent: HTMLElement, children: ReadonlyArray<HTMLElement>) => {
  for (const child of children) parent.appendChild(child);
};

const drawTool = (view: EditorView, { name, face, run, isOn }: Tool) => {
  const button = drawButton(name, face, () => {
    run(view.state, view.dispatch, view);
    view.focus();
  });

  if (name === "Bold") button.classList.add("bold");

  const update = () => {
    if (isOn) button.setAttribute("aria-pressed", String(isOn(view.state)));

    button.disabled = !run(view.state);
  };

  return { button, update };
};

const drawToolbar = (className: string, label: string) => {
  const bar = document.createElement("div");

  bar.className = className;
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", label);

  return bar;
};

/** The bar that is always over the text. In a table it has what a table can do. */
const formatBar = (bar: HTMLElement, asks: { link: () => void }) =>
  new Plugin({
    view: (view) => {
      const updates: Array<() => void> = [];

      const group = (tools: ReadonlyArray<Tool>) => {
        const element = document.createElement("div");

        element.className = "doc-tool-group";

        for (const tool of tools) {
          const { button, update } = drawTool(view, tool);

          element.appendChild(button);
          updates.push(update);
        }

        return element;
      };

      const headings = group(HEADINGS);
      const marks = group(MARKS);
      const others = [headings, group(LISTS), group(BLOCKS)];
      const tables = group(TABLES);
      const form = document.createElement("form");
      const field = document.createElement("input");

      const closeLink = () => {
        form.hidden = true;
        view.focus();
      };

      asks.link = () => {
        if (!canLink(view.state)) return;

        form.hidden = false;
        field.value = linkAt(view.state) ?? "";
        field.focus();
        field.select();
      };

      const link = drawButton("Link", { icon: "link" }, asks.link);

      marks.appendChild(link);
      updates.push(() => {
        link.setAttribute("aria-pressed", String(linkAt(view.state) !== null));
        link.disabled = !canLink(view.state);
      });

      form.className = "doc-link";
      form.hidden = true;
      field.type = "text";
      field.inputMode = "url";
      field.placeholder = "https://";
      field.setAttribute("aria-label", "Address of the link");

      const cancel = drawButton("Cancel", { word: "Cancel" }, closeLink);
      const set = drawButton("Set link", { word: "Set link" }, () => form.requestSubmit());

      cancel.className = "button button-quiet";
      set.className = "button button-primary";
      addAll(form, [field, cancel, set]);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        setLink(field.value)(view.state, view.dispatch, view);
        closeLink();
      });
      form.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;

        // The panel closes on Escape too.
        event.stopPropagation();
        closeLink();
      });

      bar.textContent = "";
      addAll(bar, [headings, marks, ...others.slice(1), tables, form]);

      const update = () => {
        const table = inTable(view.state);

        bar.hidden = !view.editable;
        tables.hidden = !table;

        for (const other of others) other.hidden = table;

        for (const one of updates) one();
      };

      update();

      return { update };
    },
  });

/** The small bar over selected text. */
const selectionBar = (host: HTMLElement, comment: (view: EditorView) => void) =>
  new Plugin({
    view: (view) => {
      const bar = drawToolbar("doc-bubble", "Selected text");
      const tools = QUICK.map((tool) => drawTool(view, tool));

      bar.hidden = true;

      for (const { button } of tools) bar.appendChild(button);

      bar.appendChild(drawButton("Comment on this text", { word: "Comment" }, () => comment(view)));
      host.appendChild(bar);

      const place = () => {
        const { from, to, empty } = view.state.selection;

        bar.hidden =
          empty ||
          !view.editable ||
          !(view.state.selection instanceof TextSelection) ||
          view.state.doc.textBetween(from, to, " ").trim() === "";

        if (bar.hidden) return;

        for (const tool of tools) tool.update();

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
        let found: boolean | null = null;
        // A press in the text takes the mark of the passage away.
        let left: number | null = null;
        let wentTo: number | null = null;

        const page = document.createElement("div");
        const title = document.createElement("h1");
        const text = document.createElement("div");
        const tools = drawToolbar("doc-tools", "Format");
        const asks = { link: () => {} };

        page.className = "doc-page";
        title.className = "doc-title";
        text.className = "doc-text prose";
        addAll(page, [title, text]);
        addAll(host, [tools, page]);

        const drawTitle = () => {
          title.hidden = args.title === null;
          title.textContent = args.title;
        };

        drawTitle();

        const stateOf = () =>
          EditorState.create({
            doc: parsed.doc,
            plugins: [
              rules,
              keys(
                () => tell(DocumentEvent.Saves()),
                () => asks.link(),
              ),
              keymap(baseKeymap),
              history(),
              drawPassages,
              formatBar(tools, asks),
              selectionBar(text, comment),
            ],
          });

        const draw = (view: EditorView) => {
          const sought = args.sought?.at === left ? undefined : args.sought;
          const { ids, spot } = mark(view, args, sought);

          if (sought !== undefined && (sought.at !== wentTo || (spot !== null) !== found)) {
            found = spot !== null;
            tell(DocumentEvent.Sought({ found }));
          }

          if (sought !== undefined && sought.at !== wentTo) {
            wentTo = sought.at;

            if (spot !== null) {
              const { top } = view.coordsAtPos(spot);
              const edge = page.getBoundingClientRect().top;

              page.scrollTop += top - edge - page.clientHeight / 3;
            }
          }

          if (ids.join() === placed) return;

          placed = ids.join();
          tell(DocumentEvent.Placed({ ids }));
        };

        const view = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new EditorView(text, {
                state: stateOf(),
                editable: () => args.editable,
                attributes: { "aria-label": "Document text", spellcheck: "true" },
                clipboardTextParser: (copied) => Slice.maxOpen(parseDocument(copied).doc.content),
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

                  if (args.sought !== undefined && args.sought.at !== left) {
                    left = args.sought.at;
                    draw(editor);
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
          (editor) =>
            Effect.sync(() => {
              editor.destroy();
              host.textContent = "";
            }),
        );

        draw(view);

        yield* changes.pipe(
          Stream.runForEach((next) =>
            Effect.sync(() => {
              const before = args;

              args = next;
              drawTitle();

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
