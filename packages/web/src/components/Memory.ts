import { ProjectId } from "@farstep/contract/Ids";
import {
  isMemoryPath,
  type MemoryFile,
  type MemoryVersion,
  type PendingMemory,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  DeleteMemory,
  GetMemoryLearning,
  ListMemory,
  ListPendingMemory,
  MemoryHistory,
  ReadMemoryVersion,
  ResolvePendingMemory,
  SetMemoryLearning,
  WriteMemory,
} from "../client/Rpc.ts";
import type { ApiClient } from "../client/ApiClient.ts";
import { forgetForm, keepForm, readForm } from "../client/Forms.ts";
import { icon } from "../ui/Icons.ts";
import { settingsRow, settingsSection, toggle } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";
import { pictureLinks } from "./Picture.ts";

/**
 * Memory of one scope: general memory (projectId null) or one project's. Each scope
 * is a git repository of small Markdown files. Agents read and change it with the
 * memory tools; here the owner sees it as topics to read, edit, search and undo.
 *
 * The page follows what memory UIs in assistants converged on: memories as readable
 * topics (not a file editor), a reader that shows what an agent will see, who changed
 * what and when, review of agent changes before they land, and undo for everything.
 */

const INDEX = "MEMORY.md";

const projectIdOf = (projectId: string | null) =>
  projectId === null ? null : ProjectId.make(projectId);

/* ---------- Reading a memory file ---------- */

export interface Topic {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** The text to show: front matter and a heading used as the title removed. */
  readonly body: string;
  readonly isIndex: boolean;
}

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n?/;

const humanize = (path: string) => {
  const base = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();

  return base === "" ? path : base.charAt(0).toUpperCase() + base.slice(1);
};

const plainLine = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .trim();

/** A memory file as a topic: title, one-line description and the body to show. */
export const topicOf = (path: string, content: string): Topic => {
  const matter = FRONT_MATTER.exec(content);
  const fields = matter?.[1] ?? "";
  const name = /^name:\s*(.+)$/m.exec(fields)?.[1]?.trim();
  const description = /^description:\s*(.+)$/m.exec(fields)?.[1]?.trim();
  let body = matter === null ? content : content.slice(matter[0].length);
  const heading = /^\s*#\s+(.+)\n?/.exec(body);
  const isIndex = path === INDEX;

  if (isIndex)
    return {
      path,
      title: "Index",
      description: "What agents read first. Each line points to a topic.",
      body: heading === null ? body : body.slice(heading[0].length),
      isIndex,
    };

  let title = name ?? humanize(path);

  if (heading !== null && (name === undefined || heading[1]?.trim() === name)) {
    title = name ?? heading[1]?.trim() ?? title;
    body = body.slice(heading[0].length);
  }

  const firstLine = body
    .split("\n")
    .map(plainLine)
    .find((line) => line !== "" && !line.startsWith("#"));

  return {
    path,
    title,
    description: description ?? firstLine ?? "Empty",
    body: body.trim(),
    isIndex,
  };
};

/** A file path for a new topic, from its title, that no file uses yet. */
export const pathFor = (title: string, taken: ReadonlyArray<string>) => {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "note";

  let path = `${slug}.md`;

  for (let n = 2; taken.includes(path); n++) path = `${slug}-${n}.md`;

  return path;
};

const pointer = (path: string, title: string) => `- [${path}](${path}): ${title}`;

/** A new topic as its file. */
const contentOf = (title: string, text: string) => {
  const body = text.trim();

  return `# ${title.trim()}\n\n${body === "" ? "" : `${body}\n`}`;
};

/** The index with a pointer to a new topic, or null when it already names it. */
const indexWith = (index: string | null, path: string, title: string) => {
  const base = index ?? "# Memory index\n";

  if (base.includes(`](${path})`)) return null;

  return `${base}${base.endsWith("\n") ? "" : "\n"}${pointer(path, title)}\n`;
};

/** The index without lines that point to a topic, or null when none does. */
const indexWithout = (index: string | null, path: string) => {
  if (index === null || !index.includes(`](${path})`)) return null;

  return index
    .split("\n")
    .filter((line) => !line.includes(`](${path})`))
    .join("\n");
};

/* ---------- Commits ---------- */

interface Change {
  readonly commit: string;
  readonly at: number;
  readonly who: string;
  readonly verb: string;
  readonly path: string;
}

const VERBS = new Map([
  ["write", "Saved"],
  ["learn", "Learned"],
  ["edit", "Edited"],
  ["append", "Added to"],
  ["delete", "Deleted"],
]);

/** A commit as a change to one file. Messages are "<verb> <path>" or "append to <path>". */
const changeOf = (version: MemoryVersion): Change => {
  const words = version.message.split(" ");
  const verb = words[0] ?? "write";

  return {
    commit: version.commit,
    at: version.at,
    who: whoOf(version.author),
    verb: VERBS.get(verb) ?? "Changed",
    path: words.at(-1) ?? "",
  };
};

const whoOf = (author: string) => (author === "Owner" ? "You" : author);

const matches = (file: MemoryFile, topic: Topic, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${topic.title} ${file.path} ${file.content}`.toLowerCase();

  return words.every((word) => text.includes(word));
};

const markdown = <M>(h: Html.H<M>, text: string) =>
  Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
    views: pictureLinks(),
  });

/* ---------- The browser: topics, reader, editor, activity ---------- */

const Mode = Schema.Literals(["read", "edit", "history", "new"]);

const Message = UiSchema.TaggedEnum({
  PickedView: { view: Schema.Literals(["topics", "activity"]) },
  ChangedQuery: { value: Schema.String },
  PickedTopic: { path: Schema.String },
  PickedChange: { path: Schema.String, commit: Schema.String },
  ClickedBack: {},
  ClickedNew: {},
  ClickedEdit: { path: Schema.String, content: Schema.String },
  ClickedHistory: {},
  /** Escape: what is typed stays for the next time. Cancel drops it. */
  Escaped: {},
  ClickedCancel: {},
  ChangedDraft: { value: Schema.String },
  ChangedTitle: { value: Schema.String },
  ClickedSave: { index: Schema.NullOr(Schema.String), taken: Schema.Array(Schema.String) },
  ClickedDelete: {
    path: Schema.String,
    title: Schema.String,
    content: Schema.String,
    index: Schema.NullOr(Schema.String),
  },
  ClickedUndo: {},
  ToggledLearning: { on: Schema.Boolean },
  /** `form`: the editor whose text is saved now. */
  Saved: {
    ok: Schema.Boolean,
    form: Schema.optional(Schema.String),
    /** The new topic that is saved now. */
    made: Schema.optional(Schema.String),
  },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Deleted = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  content: Schema.String,
  /** The index before the delete took the topic's pointer out. */
  index: Schema.NullOr(Schema.String),
});

const Model = Schema.Struct({
  view: Schema.Literals(["topics", "activity"]),
  query: Schema.String,
  /** The open topic; null opens the first one. */
  selected: Schema.NullOr(Schema.String),
  /** On narrow screens the reader covers the list while open. */
  paneOpen: Schema.Boolean,
  mode: Mode,
  /** The commit to show first in history, when opened from activity. */
  commit: Schema.NullOr(Schema.String),
  title: Schema.String,
  draft: Schema.String,
  /** A second write to make once the first lands (the index, or undo's file). */
  followUp: Schema.NullOr(Schema.Struct({ path: Schema.String, content: Schema.String })),
  deleted: Schema.NullOr(Deleted),
  notice: Schema.NullOr(Schema.String),
});

type Model = typeof Model.Type;

/** The topic shows again, or the list when the topic was a new one. */
const closed = ({ mode }: Model) => ({
  mode: "read" as const,
  notice: null,
  paneOpen: mode !== "new",
});

/** What is typed in an editor and not saved. Only a new topic has a title. */
const Typed = Schema.Struct({ title: Schema.String, draft: Schema.String });

/** The editor that is open: of a topic, or of a new one. */
const formOf = (projectId: string | null, path: string | null) =>
  `memory.${projectId ?? "general"}${path === null ? "" : `.${path}`}`;

const openForm = (projectId: string | null, { mode, selected }: Model) =>
  formOf(projectId, mode === "new" ? null : selected);

const typed = <L>(
  $: Component.Step<Model, Msg, never, never, L> & {
    readonly props: { readonly projectId: string | null };
  },
  change: Partial<typeof Typed.Type>,
) => {
  const { title, draft } = { ...$.model, ...change };

  return $.evolve({ title, draft }).run(
    keepForm(openForm($.props.projectId, $.model), Typed, { title, draft }),
  );
};

const write = (
  projectId: string | null,
  path: string,
  content: string,
  form?: string,
  made?: string,
) =>
  WriteMemory.make({ projectId: projectIdOf(projectId), file: { path, content } }).pipe(
    Command.match({
      onSuccess: () => Message.Saved({ ok: true, form, made }),
      onFailure: () => Message.Saved({ ok: false }),
    }),
  );

const fileRow = (h: H, topic: Topic, change: Change | undefined, selected: boolean, now: number) =>
  h.button
    .key(topic.path)
    .class("mem-row", selected && "selected", topic.isIndex && "mem-row-index")
    .attr("aria-current", selected ? "true" : undefined)
    .on("click", Message.PickedTopic({ path: topic.path }))
    .children(
      h.span
        .class("mem-row-title")
        .children(
          topic.isIndex ? icon(h, "book", 14) : null,
          h.span.class("mem-row-name").children(topic.title),
          change === undefined ? null : h.span.class("mem-row-when").children(ago(change.at, now)),
        ),
      h.span.class("mem-row-desc").children(topic.description),
    );

const changeRow = (
  h: H,
  change: Change,
  title: string,
  selected: boolean,
  exists: boolean,
  now: number,
) =>
  h.button
    .key(change.commit)
    .class("mem-change", selected && "selected")
    .on("click", Message.PickedChange({ path: change.path, commit: change.commit }))
    .children(
      h.span.class("mem-change-dot", change.verb === "Deleted" && "deleted"),
      h.span
        .class("mem-change-text")
        .children(
          h.span
            .class("mem-change-line")
            .children(
              `${change.verb} `,
              h.strong.children(title),
              exists ? null : h.span.class("mem-change-gone").children(" (deleted)"),
            ),
          changeMeta(h, change.who, ago(change.at, now)),
        ),
    );

const changeMeta = <M>(h: Html.H<M>, who: string, when: string) =>
  h.span
    .class("mem-change-meta")
    .children(
      h.span.class("mem-change-who").children(who),
      h.span.class("mem-change-when").children(` · ${when}`),
    );

const emptyState = (h: H, scoped: boolean) =>
  h.div.class("mem-empty").children(
    h.div.class("mem-empty-icon").children(icon(h, "book", 20)),
    h.p.class("mem-empty-title").children("Nothing remembered yet"),
    h.p
      .class("mem-empty-sub")
      .children(
        scoped
          ? "Threads in this project save facts here as they learn them. You can add one yourself."
          : "Agents save what they learn about you and how you like work done. You can add something yourself.",
      ),
    h.button
      .class("button button-small")
      .on("click", Message.ClickedNew())
      .children(icon(h, "plus", 14), "Add memory"),
  );

const editorKeys =
  (index: string | null, taken: ReadonlyArray<string>) =>
  ({ key, meta, ctrl }: { key: string; meta: boolean; ctrl: boolean }) => {
    if ((meta || ctrl) && key.toLowerCase() === "s") return Message.ClickedSave({ index, taken });

    if ((meta || ctrl) && key === "Enter") return Message.ClickedSave({ index, taken });

    if (key === "Escape") return Message.Escaped();

    return undefined;
  };

export const MemoryBrowser = Html.component({
  name: "MemoryBrowser",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    /** A heading above the browser, for pages that hold other settings too. */
    title: Schema.NullOr(Schema.String),
    sub: Schema.NullOr(Schema.String),
  }),
  model: Model,
  message: Message,
  queries: {
    files: {
      query: ListMemory,
      args: ({ props }) => ({ projectId: projectIdOf(props.projectId) }),
    },
    activity: {
      query: MemoryHistory,
      args: ({ props }) => ({ projectId: projectIdOf(props.projectId), path: null }),
    },
    learning: {
      query: GetMemoryLearning,
      args: ({ props }) => ({ projectId: projectIdOf(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({
      view: "topics" as const,
      query: "",
      selected: null,
      paneOpen: false,
      mode: "read" as const,
      commit: null,
      title: "",
      draft: "",
      followUp: null,
      deleted: null,
      notice: null,
    }),
    update: {
      PickedView: ($, { view }) => $.evolve({ view }),
      ChangedQuery: ($, { value }) => $.evolve({ query: value }),
      PickedTopic: ($, { path }) =>
        $.evolve({ selected: path, paneOpen: true, mode: "read", commit: null, notice: null }),
      PickedChange: ($, { path, commit }) =>
        $.evolve({ selected: path, paneOpen: true, mode: "history", commit, notice: null }),
      ClickedBack: ($) => $.evolve({ paneOpen: false }),
      ClickedNew: ($) =>
        $.evolve({
          mode: "new",
          paneOpen: true,
          ...(readForm(formOf($.props.projectId, null), Typed) ?? { title: "", draft: "" }),
          notice: null,
        }),
      ClickedEdit: ($, { path, content }) =>
        $.evolve({
          selected: path,
          mode: "edit",
          title: "",
          draft: readForm(formOf($.props.projectId, path), Typed)?.draft ?? content,
          notice: null,
        }),
      ClickedHistory: ($) => $.evolve({ mode: "history", commit: null, notice: null }),
      Escaped: ($) => $.evolve(closed($.model)),
      ClickedCancel: ($) =>
        $.evolve(closed($.model)).run(forgetForm(openForm($.props.projectId, $.model))),
      ChangedDraft: ($, { value }) => typed($, { draft: value }),
      ChangedTitle: ($, { value }) => typed($, { title: value }),
      ClickedSave: ($, { index, taken }) => {
        const { projectId } = $.props;
        const form = openForm(projectId, $.model);

        if ($.model.mode === "edit" && $.model.selected !== null)
          return $.evolve({ notice: null, followUp: null }).run(
            write(projectId, $.model.selected, $.model.draft, form),
          );

        const title = $.model.title.trim();

        if (title === "") return $.evolve({ notice: "Give it a title." });

        const path = pathFor(title, taken);

        if (!isMemoryPath(path))
          return $.evolve({ notice: "Use letters and digits in the title." });

        const nextIndex = indexWith(index, path, title);

        // The editor stays open until the topic is saved.
        return $.evolve({
          notice: null,
          followUp: nextIndex === null ? null : { path: INDEX, content: nextIndex },
        }).run(write(projectId, path, contentOf(title, $.model.draft), form, path));
      },
      ClickedDelete: ($, deleted) => {
        const nextIndex = indexWithout(deleted.index, deleted.path);

        return $.evolve({
          selected: null,
          mode: "read",
          paneOpen: false,
          deleted,
          notice: null,
          followUp: nextIndex === null ? null : { path: INDEX, content: nextIndex },
        }).run(
          DeleteMemory.make({ projectId: projectIdOf($.props.projectId), path: deleted.path }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        );
      },
      ClickedUndo: ($) => {
        const deleted = $.model.deleted;

        if (deleted === null) return $;

        return $.evolve({
          selected: deleted.path,
          mode: "read",
          deleted: null,
          followUp: deleted.index === null ? null : { path: INDEX, content: deleted.index },
        }).run(write($.props.projectId, deleted.path, deleted.content));
      },
      ToggledLearning: ($, { on }) =>
        $.evolve({ notice: null }).run(
          SetMemoryLearning.make({ projectId: projectIdOf($.props.projectId), on }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      Saved: ($, { ok, form, made }) => {
        if (!ok) return $.evolve({ notice: "Could not save. Try again.", followUp: null });

        const opened =
          made !== undefined && $.model.mode === "new"
            ? $.evolve({ selected: made, mode: "read" })
            : $;

        const saved = form === undefined ? opened : opened.run(forgetForm(form));
        const next = $.model.followUp;

        if (next !== null)
          return saved
            .evolve({ followUp: null })
            .run(write($.props.projectId, next.path, next.content));

        return saved.evolve({ mode: (mode) => (mode === "edit" ? "read" : mode) });
      },
    },
    view: (h, model) => {
      const files = AsyncResult.getOrElse(h.queries.files, (): ReadonlyArray<MemoryFile> => []);
      const loading = AsyncResult.isInitial(h.queries.files);
      const learning = AsyncResult.getOrElse(h.queries.learning, () => true);
      const loadingActivity = AsyncResult.isInitial(h.queries.activity);

      const activity = AsyncResult.getOrElse(
        h.queries.activity,
        (): ReadonlyArray<MemoryVersion> => [],
      ).map(changeOf);

      const now = Date.now();
      const topics = new Map(files.map((file) => [file.path, topicOf(file.path, file.content)]));
      const latest = new Map<string, Change>();

      for (const change of activity) if (!latest.has(change.path)) latest.set(change.path, change);

      const query = model.query.trim();

      const shown = files
        .filter((file) => !(file.path === INDEX && query === ""))
        .filter((file) => {
          const topic = topics.get(file.path);

          return topic !== undefined && (query === "" || matches(file, topic, query));
        })
        .toSorted((a, b) => (latest.get(b.path)?.at ?? 0) - (latest.get(a.path)?.at ?? 0));

      const index = files.find((file) => file.path === INDEX) ?? null;
      const indexContent = index?.content ?? null;

      // A try whose answer was lost can have made the topic: the next one writes the same file.
      const written = contentOf(model.title, model.draft);

      const taken = files
        .filter((file) => model.mode !== "new" || file.content !== written)
        .map((file) => file.path);

      const fallback = shown[0]?.path ?? index?.path ?? null;

      const selectedPath =
        model.selected !== null && topics.has(model.selected) ? model.selected : fallback;

      const openFile =
        selectedPath === null ? null : (files.find((file) => file.path === selectedPath) ?? null);

      const scoped = h.props.projectId !== null;
      const empty = !loading && files.filter((file) => file.path !== INDEX).length === 0;

      const head =
        h.props.title === null
          ? null
          : h.div
              .class("setting-head")
              .children(
                h.div.children(
                  h.h2.class("setting-title").children(h.props.title),
                  h.props.sub === null ? null : h.p.class("setting-sub").children(h.props.sub),
                ),
              );

      const toolbar = h.div.class("mem-toolbar").children(
        h.label.class("mem-search").children(
          icon(h, "search", 15),
          h.input
            .attr("type", "search")
            .attr("placeholder", "Search memory")
            .attr("aria-label", "Search memory")
            .value(model.query)
            .on("input", ({ value }) => Message.ChangedQuery({ value })),
        ),
        h.div
          .class("segmented")
          .attr("role", "tablist")
          .children(
            (["topics", "activity"] as const).map((view) =>
              h.button
                .key(view)
                .class("segment", model.view === view && "selected")
                .attr("role", "tab")
                .attr("aria-selected", model.view === view ? "true" : "false")
                .on("click", Message.PickedView({ view }))
                .children(view === "topics" ? "Topics" : "Activity"),
            ),
          ),
        h.button
          .class("button button-small")
          .on("click", Message.ClickedNew())
          .children(icon(h, "plus", 14), "Add memory"),
      );

      const notice =
        model.deleted !== null
          ? h.div
              .class("mem-notice")
              .attr("role", "status")
              .children(
                h.span.children(`Deleted “${model.deleted.title}”.`),
                h.button.class("mem-link").on("click", Message.ClickedUndo()).children("Undo"),
              )
          : model.notice !== null && model.mode !== "new" && model.mode !== "edit"
            ? h.div.class("mem-notice bad").attr("role", "status").children(model.notice)
            : null;

      const list =
        model.view === "topics"
          ? h.div
              .class("mem-list")
              .children(
                shown.length === 0
                  ? h.p
                      .class("mem-list-empty")
                      .children(
                        loading
                          ? "Loading"
                          : query === ""
                            ? "No topics yet."
                            : `Nothing matches “${query}”.`,
                      )
                  : shown.map((file) =>
                      fileRow(
                        h,
                        topics.get(file.path) ?? topicOf(file.path, file.content),
                        latest.get(file.path),
                        file.path === selectedPath && model.mode !== "new",
                        now,
                      ),
                    ),
                query === "" && index !== null
                  ? fileRow(
                      h,
                      topicOf(index.path, index.content),
                      latest.get(index.path),
                      index.path === selectedPath && model.mode !== "new",
                      now,
                    )
                  : null,
              )
          : h.div
              .class("mem-list")
              .children(
                activity.length === 0
                  ? h.p
                      .class("mem-list-empty")
                      .children(loadingActivity ? "Loading" : "No changes yet.")
                  : activity
                      .filter(
                        (change) =>
                          query === "" ||
                          `${change.path} ${change.who} ${topics.get(change.path)?.title ?? ""}`
                            .toLowerCase()
                            .includes(query.toLowerCase()),
                      )
                      .map((change) =>
                        changeRow(
                          h,
                          change,
                          topics.get(change.path)?.title ?? humanize(change.path),
                          model.mode === "history" && model.commit === change.commit,
                          topics.has(change.path),
                          now,
                        ),
                      ),
              );

      const paneHead = (title: string, actions: ReadonlyArray<View.Content<Msg, ApiClient>>) =>
        h.div.class("mem-pane-head").children(
          h.button
            .class("mem-back")
            .attr("aria-label", "Back to topics")
            .on("click", Message.ClickedBack())
            .children(icon(h, "back", 16)),
          h.h3.class("mem-pane-title").children(title),
          h.div.class("mem-actions").children(actions),
        );

      // Words that are typed during a save would go away with the editor.
      const waits = h.isRunning(WriteMemory) ? "" : undefined;

      const pane = (() => {
        if (model.mode === "new")
          return h.form
            .class("mem-pane mem-compose")
            .on("submit", Message.ClickedSave({ index: indexContent, taken }), {
              preventDefault: true,
            })
            .children(
              h.input
                .class("mem-title-input")
                .attr("aria-label", "Title")
                .attr("placeholder", "Title, such as Writing style")
                .value(model.title)
                .attr("readonly", waits)
                .on("input", ({ value }) => Message.ChangedTitle({ value }))
                .on("keydown", editorKeys(indexContent, taken), { preventDefault: true }),
              h.textarea
                .class("mem-body-input")
                .attr("aria-label", "What to remember")
                .attr(
                  "placeholder",
                  scoped
                    ? "What should threads in this project remember? Markdown works."
                    : "What should agents remember about you? Markdown works.",
                )
                .value(model.draft)
                .attr("readonly", waits)
                .on("input", ({ value }) => Message.ChangedDraft({ value }))
                .on("keydown", editorKeys(indexContent, taken), { preventDefault: true }),
              h.div
                .class("mem-compose-foot")
                .children(
                  h.span
                    .class("mem-hint")
                    .children(
                      model.notice ??
                        (model.title.trim() === ""
                          ? "Agents find it by its title and words."
                          : `Saved as ${pathFor(model.title.trim(), taken)} and added to the index.`),
                    ),
                  h.button
                    .class("button button-quiet button-small")
                    .attr("type", "button")
                    .on("click", Message.ClickedCancel())
                    .children("Cancel"),
                  h.button
                    .class("button button-primary button-small")
                    .attr("type", "submit")
                    .disabled(h.isRunning(WriteMemory))
                    .children("Save"),
                ),
            );

        if (openFile === null)
          return h.div
            .class("mem-pane mem-pane-blank")
            .children(h.p.class("mem-empty-sub").children("Pick a topic to read it."));

        const topic = topicOf(openFile.path, openFile.content);
        const change = latest.get(openFile.path);

        if (model.mode === "edit")
          return h.div.class("mem-pane").children(
            paneHead(topic.title, []),
            h.textarea
              .class("mem-body-input mono")
              .attr("aria-label", `Edit ${topic.title}`)
              .value(model.draft)
              .attr("readonly", waits)
              .on("input", ({ value }) => Message.ChangedDraft({ value }))
              .on("keydown", editorKeys(indexContent, taken), { preventDefault: true }),
            h.div.class("mem-compose-foot").children(
              h.span
                .class("mem-hint", model.notice !== null && "bad")
                .children(model.notice ?? "⌘S saves. Esc closes."),
              h.button
                .class("button button-quiet button-small")
                .on("click", Message.ClickedCancel())
                .children("Cancel"),
              h.button
                .class("button button-primary button-small")
                .disabled(h.isRunning(WriteMemory))
                .on("click", Message.ClickedSave({ index: indexContent, taken }))
                .children("Save"),
            ),
          );

        const actions = [
          h.button
            .key("edit")
            .class("mem-action")
            .attr("title", "Edit")
            .attr("aria-label", "Edit")
            .on("click", Message.ClickedEdit({ path: openFile.path, content: openFile.content }))
            .children(icon(h, "pen", 15)),
          h.button
            .key("history")
            .class("mem-action", model.mode === "history" && "selected")
            .attr("title", "History")
            .attr("aria-label", "History")
            .on("click", model.mode === "history" ? Message.Escaped() : Message.ClickedHistory())
            .children(icon(h, "clock", 15)),
          topic.isIndex
            ? null
            : h.button
                .key("delete")
                .class("mem-action")
                .attr("title", "Delete")
                .attr("aria-label", "Delete")
                .on(
                  "click",
                  Message.ClickedDelete({
                    path: openFile.path,
                    title: topic.title,
                    content: openFile.content,
                    index: indexContent,
                  }),
                )
                .children(icon(h, "trash", 15)),
        ].filter((item) => item !== null);

        return h.div.class("mem-pane").children(
          paneHead(topic.title, actions),
          h.p
            .class("mem-pane-meta")
            .children(
              h.span.class("mono").children(openFile.path),
              change === undefined
                ? null
                : ` · updated ${ago(change.at, now)} ago by ${change.who}`,
            ),
          model.mode === "history"
            ? FileHistory(h, {
                key: `history-${openFile.path}-${model.commit ?? ""}`,
                props: {
                  projectId: h.props.projectId,
                  path: openFile.path,
                  initial: model.commit,
                },
              })
            : topic.body === ""
              ? h.p.class("mem-empty-sub").children("This topic is empty.")
              : markdown(h, topic.body).class("prose mem-prose"),
        );
      })();

      // A change opened from activity whose file is gone: show its history alone.
      const gonePane =
        model.mode === "history" && model.selected !== null && !topics.has(model.selected)
          ? h.div.class("mem-pane").children(
              paneHead(humanize(model.selected), []),
              h.p
                .class("mem-pane-meta")
                .children(h.span.class("mono").children(model.selected), " · deleted"),
              FileHistory(h, {
                key: `history-${model.selected}-${model.commit ?? ""}`,
                props: {
                  projectId: h.props.projectId,
                  path: model.selected,
                  initial: model.commit,
                },
              }),
            )
          : null;

      return h.div.class("setting mem").children(
        head,
        // For a project the chat turns it off, so only the way back is here.
        AsyncResult.isInitial(h.queries.learning) || (scoped && learning)
          ? null
          : settingsRow(
              h,
              {
                label: "Learn from threads",
                sub: scoped
                  ? "Off. When it is on, a small model saves decisions and facts here from threads that went quiet."
                  : "When a chat goes quiet, a small model saves what you said about how you like work done.",
              },
              toggle(h, "Learn from threads", learning, Message.ToggledLearning({ on: !learning })),
            ),
        toolbar,
        notice,
        empty && model.mode !== "new" && model.view === "topics"
          ? h.div.class("mem-split mem-split-empty").children(emptyState(h, scoped))
          : h.div
              .class("mem-split", model.paneOpen && "pane-open")
              .children(list, gonePane ?? pane),
      );
    },
  })
  .pipe(
    Component.provide([
      ListMemory.layer,
      MemoryHistory.layer,
      WriteMemory.layer,
      DeleteMemory.layer,
      GetMemoryLearning.layer,
      SetMemoryLearning.layer,
    ]),
  );

/* ---------- One file's history ---------- */

const HistoryMessage = UiSchema.TaggedEnum({
  PickedVersion: { commit: Schema.String },
  ClickedRestore: { content: Schema.String },
  Restored: { ok: Schema.Boolean },
});

/** One file's commits, newest first, as a timeline; pick one to read and restore it. */
const FileHistory = Html.component({
  name: "FileHistory",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    path: Schema.String,
    initial: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    commit: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  message: HistoryMessage,
  queries: {
    versions: {
      query: MemoryHistory,
      args: ({ props }) => ({ projectId: projectIdOf(props.projectId), path: props.path }),
    },
    version: {
      query: ReadMemoryVersion,
      args: ({ props, model }) => {
        const commit = model.commit ?? props.initial;

        return commit === null
          ? undefined
          : { projectId: projectIdOf(props.projectId), path: props.path, commit };
      },
    },
  },
})
  .make({
    init: () => ({ commit: null, notice: null }),
    update: {
      PickedVersion: ($, { commit }) => $.set({ commit, notice: null }),
      ClickedRestore: ($, { content }) =>
        $.run(
          WriteMemory.make({
            projectId: projectIdOf($.props.projectId),
            file: { path: $.props.path, content },
          }).pipe(
            Command.match({
              onSuccess: () => HistoryMessage.Restored({ ok: true }),
              onFailure: () => HistoryMessage.Restored({ ok: false }),
            }),
          ),
        ),
      Restored: ($, { ok }) =>
        $.set({ commit: null, notice: ok ? "Restored as a new version." : "Could not restore." }),
    },
    view: (h, model) => {
      const versions = AsyncResult.getOrElse(
        h.queries.versions,
        (): ReadonlyArray<MemoryVersion> => [],
      ).map(changeOf);

      const now = Date.now();
      const latest = versions[0]?.commit ?? null;
      const picked = model.commit ?? h.props.initial ?? latest;
      const content = AsyncResult.getOrElse(h.queries.version, () => null);
      const showing = model.commit ?? h.props.initial;

      return h.div.class("mem-history").children(
        model.notice === null ? null : h.p.class("mem-hint").children(model.notice),
        versions.length === 0
          ? h.p
              .class("mem-empty-sub")
              .children(AsyncResult.isInitial(h.queries.versions) ? "Loading" : "No history yet.")
          : h.ol.class("mem-timeline").children(
              versions.map((version) =>
                h.li.key(version.commit).children(
                  h.button
                    .class("mem-version", version.commit === picked && "selected")
                    .on("click", HistoryMessage.PickedVersion({ commit: version.commit }))
                    .children(
                      h.span.class("mem-change-dot", version.verb === "Deleted" && "deleted"),
                      h.span
                        .class("mem-change-text")
                        .children(
                          h.span
                            .class("mem-change-line")
                            .children(
                              version.verb,
                              version.commit === latest
                                ? h.span.class("mem-tag").children("Current")
                                : null,
                            ),
                          changeMeta(h, version.who, `${ago(version.at, now)} ago`),
                        ),
                    ),
                ),
              ),
            ),
        showing === null
          ? null
          : h.div
              .class("mem-version-view")
              .children(
                content === null
                  ? h.p
                      .class("mem-empty-sub")
                      .children(
                        AsyncResult.isInitial(h.queries.version)
                          ? "Loading"
                          : "The topic was deleted in this version.",
                      )
                  : markdown(h, topicOf(h.props.path, content).body).class("prose mem-prose"),
                content === null || showing === latest
                  ? null
                  : h.div
                      .class("button-row end")
                      .children(
                        h.button
                          .class("button button-primary button-small")
                          .disabled(h.isRunning(WriteMemory))
                          .on("click", HistoryMessage.ClickedRestore({ content }))
                          .children("Restore this version"),
                      ),
              ),
      );
    },
  })
  .pipe(Component.provide([MemoryHistory.layer, ReadMemoryVersion.layer, WriteMemory.layer]));

/* ---------- Agent changes waiting for review ---------- */

/** Lines removed and added between two versions of a file, in order. */
const changedLines = (previous: string | null, next: string | null) => {
  const before = (previous ?? "").split("\n").filter((line) => line.trim() !== "");
  const after = (next ?? "").split("\n").filter((line) => line.trim() !== "");
  const kept = new Set(after);
  const had = new Set(before);

  return [
    ...before.filter((line) => !kept.has(line)).map((line) => ({ added: false, line })),
    ...after.filter((line) => !had.has(line)).map((line) => ({ added: true, line })),
  ];
};

const PendingMessage = UiSchema.TaggedEnum({
  Clicked: { id: Schema.String, approve: Schema.Boolean },
  Resolved: { ok: Schema.Boolean },
});

/**
 * Worker threads' changes to general memory. General memory reaches every project,
 * so a worker (which reads untrusted repositories and web pages) only proposes.
 */
const PendingChanges = Html.component({
  name: "PendingChanges",
  model: Schema.Struct({ notice: Schema.NullOr(Schema.String) }),
  message: PendingMessage,
  queries: {
    pending: { query: ListPendingMemory, args: () => ({}) },
    files: { query: ListMemory, args: () => ({ projectId: null }) },
  },
})
  .make({
    init: () => ({ notice: null }),
    update: {
      Clicked: ($, { id, approve }) =>
        $.run(
          ResolvePendingMemory.make({ id, approve }).pipe(
            Command.match({
              onSuccess: () => PendingMessage.Resolved({ ok: true }),
              onFailure: () => PendingMessage.Resolved({ ok: false }),
            }),
          ),
        ),
      Resolved: ($, { ok }) => $.set({ notice: ok ? null : "Could not save. Try again." }),
    },
    view: (h, model) => {
      const pending = AsyncResult.getOrElse(
        h.queries.pending,
        (): ReadonlyArray<PendingMemory> => [],
      );

      if (pending.length === 0) return h.div.class("memory-pending-none");

      const files = AsyncResult.getOrElse(h.queries.files, (): ReadonlyArray<MemoryFile> => []);
      const now = Date.now();
      const busy = h.isRunning(ResolvePendingMemory);

      const titleOf = (path: string) => {
        const file = files.find((item) => item.path === path);

        return file === undefined ? humanize(path) : topicOf(path, file.content).title;
      };

      return h.div.class("mem-review").children(
        h.div
          .class("mem-review-head")
          .children(
            h.span.class("dot-signal"),
            h.h2
              .class("setting-title")
              .children(
                pending.length === 1 ? "1 change to review" : `${pending.length} changes to review`,
              ),
            h.p
              .class("setting-sub")
              .children(
                "Worker threads read code and pages you did not write, so what they save here waits for you.",
              ),
          ),
        model.notice === null ? null : h.p.class("bad").children(model.notice),
        pending.map((change) => {
          const lines = changedLines(change.previous, change.content);

          const verb =
            change.content === null ? "delete" : change.previous === null ? "add" : "change";

          return h.div
            .key(change.id)
            .class("mem-review-card")
            .children(
              h.div
                .class("mem-review-card-head")
                .children(
                  h.span
                    .class("mem-review-line")
                    .children(
                      h.strong.children(change.threadTitle),
                      ` wants to ${verb} `,
                      h.strong.children(titleOf(change.path)),
                    ),
                  h.span.class("mem-change-meta").children(`${ago(change.at, now)} ago`),
                ),
              h.div.class("mem-diff").children(
                change.content === null
                  ? h.div
                      .class("mem-diff-line removed")
                      .children(`The whole topic (${change.path})`)
                  : lines.length === 0
                    ? h.div.class("mem-diff-line").children("No visible change.")
                    : lines.map((item, n) =>
                        h.div
                          .key(`${n}`)
                          .class("mem-diff-line", item.added ? "added" : "removed")
                          .children(
                            h.span.class("mem-diff-sign").children(item.added ? "+" : "−"),
                            plainLine(item.line) || item.line,
                          ),
                      ),
              ),
              h.div.class("button-row end").children(
                h.button
                  .class("button button-quiet button-small")
                  .disabled(busy)
                  .on("click", PendingMessage.Clicked({ id: change.id, approve: false }))
                  .children("Discard"),
                h.button
                  .class("button button-primary button-small")
                  .disabled(busy)
                  .on("click", PendingMessage.Clicked({ id: change.id, approve: true }))
                  .children("Approve"),
              ),
            );
        }),
      );
    },
  })
  .pipe(Component.provide([ListPendingMemory.layer, ListMemory.layer, ResolvePendingMemory.layer]));

const SummaryMessage = UiSchema.TaggedEnum({ ClickedOpen: {} });

const SummaryEvents = UiSchema.TaggedEnum({ Opened: {} });

/** Topics that the summary shows before "See all memory". */
const SUMMARY_LIMIT = 4;

/** Settings > Preferences: changes to review, and the first topics of the general memory. */
export const MemorySummary = Html.component({
  name: "MemorySummary",
  model: Schema.Struct({}),
  message: SummaryMessage,
  events: SummaryEvents,
  queries: { files: { query: ListMemory, args: () => ({ projectId: null }) } },
})
  .make({
    init: () => ({}),
    update: { ClickedOpen: ($) => $.emit(SummaryEvents.Opened()) },
    view: (h) => {
      const topics = AsyncResult.getOrElse(h.queries.files, () => [])
        .map((file) => topicOf(file.path, file.content))
        .filter((topic) => !topic.isIndex);

      return h.div.class("st-page").children(
        settingsSection(
          h,
          "What Farstep remembers",
          PendingChanges(h, { key: "pending" }),
          ...topics.slice(0, SUMMARY_LIMIT).map((topic) =>
            h.button
              .key(topic.path)
              .class("st-row st-row-button")
              .attr("type", "button")
              .on("click", SummaryMessage.ClickedOpen())
              .children(
                h.div
                  .class("st-text")
                  .children(
                    h.span.class("st-label").children(topic.title),
                    h.span.class("st-sub st-one-line").children(topic.description),
                  ),
                icon(h, "chevronRight", 14, 2),
              ),
          ),
          h.button
            .class("st-more")
            .attr("type", "button")
            .on("click", SummaryMessage.ClickedOpen())
            .children(
              AsyncResult.isInitial(h.queries.files)
                ? "Loading"
                : topics.length === 0
                  ? "Add something to remember"
                  : "See all memory",
            ),
        ),
      );
    },
  })
  .pipe(Component.provide([ListMemory.layer]));

const PageMessage = UiSchema.TaggedEnum({});

/** Settings, Account, Memory: the owner's general memory. */
export const MemoryPage = Html.component({
  name: "MemoryPage",
  model: Schema.Struct({}),
  message: PageMessage,
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.section
      .class("page page-wide settings-page mem-page")
      .children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Memory"),
                h.p
                  .class("page-sub")
                  .children(
                    "What agents know about you, in every project and chat. They start with the notes that fit their work, look up more when they need it, and save what they learn. Every change is kept, so you can undo any of it. Each project also has its own memory in its settings.",
                  ),
              ),
          ),
        PendingChanges(h, { key: "pending" }),
        MemoryBrowser(h, { key: "general", props: { projectId: null, title: null, sub: null } }),
      ),
});

/** Project settings, Memory: what the project's threads know. */
export const ProjectMemoryPage = Html.component({
  name: "ProjectMemoryPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: PageMessage,
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.section.class("page settings-page mem-page").children(
      h.div
        .class("page-head")
        .children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("Memory"),
              h.p
                .class("page-sub")
                .children(
                  "What threads of this project know. They start with the notes that fit their work, look up more when they need it, and save what they learn. The project chat saves your decisions here. Facts about you go in your own memory, in Settings.",
                ),
            ),
        ),
      MemoryBrowser(h, {
        key: `memory-${h.props.projectId}`,
        props: { projectId: h.props.projectId, title: null, sub: null },
      }),
    ),
});
