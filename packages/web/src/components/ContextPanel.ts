import { Invalid } from "@farstep/contract/Errors";
import { ArtifactId, type ArtifactSummary } from "@farstep/contract/Artifact";
import { ProjectId } from "@farstep/contract/Ids";
import {
  isCodeRepoName,
  MAX_FILE_BYTES,
  type ProjectFile,
  Repository,
  RepositoryHost,
  isOnGitHub,
  repositoryHost,
  serverOf,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { DownloadFile, UploadFiles } from "../client/Files.ts";
import {
  CreateCodeRepo,
  DeleteArtifact,
  DeleteFile,
  GetProject,
  ListArtifacts,
  ListFiles,
  PinFile,
  UpdateProject,
  WriteTextFile,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName, spinner } from "../ui/Icons.ts";
import { type Entry, entriesIn, filesMatching, type FileSort, formatBytes } from "../ui/Files.ts";
import { ago } from "../ui/View.ts";
import { FileThumb, fileView, hasThumb } from "./FileView.ts";
import { RepoPicker } from "./Repositories.ts";
import { FocusField } from "./Focus.ts";

/** Drag type for a file row dragged onto the Pinned zone. */
const PATH_TYPE = "application/x-farstep-path";

const Sort = Schema.Literals(["edited", "name", "size"]);

const SORT_LABEL: Record<FileSort, string> = {
  edited: "Last edited",
  name: "Name",
  size: "Size",
};

const Editor = Schema.Literals(["none", "instructions", "repo", "note"]);

const Message = UiSchema.TaggedEnum({
  ClickedInstructions: { current: Schema.String },
  ChangedInstructions: { value: Schema.String },
  SubmittedInstructions: {},
  ClickedAddRepo: {},
  ChangedRepoDraft: { value: Schema.String },
  PickedRepoHost: { host: RepositoryHost },
  ChangedRepoImport: { value: Schema.String },
  /** Make a repository stored in Farstep. */
  SubmittedRepo: {},
  PickedRepo: { repos: Schema.Array(Repository), repository: Repository },
  ClickedRemoveRepo: { repos: Schema.Array(Repository), slug: Schema.String },
  ClickedNewNote: {},
  ChangedNoteName: { value: Schema.String },
  ChangedNoteBody: { value: Schema.String },
  /** `taken`: a file already has that path. */
  SubmittedNote: { taken: Schema.Boolean },
  ClickedCancel: {},
  Finished: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  DroppedFiles: { files: Schema.Array(Schema.instanceOf(File)), pin: Schema.Boolean },
  DroppedPath: { path: Schema.String },
  OpenedFolder: { path: Schema.String },
  OpenedFile: { path: Schema.String },
  ToggledMenu: { menu: Schema.Literals(["add", "sort"]) },
  ClosedMenu: {},
  PickedSort: { sort: Sort },
  /** A press on a column's head: order by it, or turn its order around. */
  ClickedColumn: { sort: Sort },
  ToggledStorage: {},
  ToggledSearch: {},
  ChangedQuery: { value: Schema.String },
  ClickedPin: { path: Schema.String, pinned: Schema.Boolean },
  ClickedDownload: { path: Schema.String },
  ClickedDelete: { path: Schema.String },
  ClickedDeletePage: { id: Schema.String },
  EnteredZone: { zone: Schema.Literals(["pin", "all"]) },
  LeftZone: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Model = Schema.Struct({
  editor: Editor,
  instructions: Schema.String,
  repoDraft: Schema.String,
  repoHost: RepositoryHost,
  repoImport: Schema.String,
  noteName: Schema.String,
  noteBody: Schema.String,
  /** The open folder, "" for the top. */
  folder: Schema.String,
  /** The file open in the panel, or null for the list. */
  file: Schema.NullOr(Schema.String),
  /** The search text; null while the search field is closed. */
  query: Schema.NullOr(Schema.String),
  sort: Sort,
  /** The list runs the other way: oldest, Z or smallest first. */
  reversed: Schema.Boolean,
  /** The storage box shows its details. */
  storageOpen: Schema.Boolean,
  menu: Schema.NullOr(Schema.Literals(["add", "sort"])),
  /** The path whose Delete was pressed once; a second press deletes. */
  confirmDelete: Schema.NullOr(Schema.String),
  /** The same for a page: its id. */
  confirmPage: Schema.NullOr(Schema.String),
  over: Schema.NullOr(Schema.Literals(["pin", "all"])),
  notice: Schema.NullOr(Schema.String),
});

const FilePicker = Html.ref("ContextFilePicker", "input");
const FolderPicker = Html.ref("ContextFolderPicker", "input");

/* ---------- Pure helpers ---------- */

const kindOf = (file: ProjectFile) => {
  const extension = file.path.includes(".")
    ? (file.path.split(".").at(-1)?.toLowerCase() ?? "")
    : "";

  if (extension === "md" || extension === "markdown") return "Markdown";

  return extension === "" ? "File" : extension.toUpperCase();
};

/** "6h ago", "now". */
const agoText = (at: number, now: number) => {
  const text = ago(at, now);

  return text === "now" ? text : `${text} ago`;
};

const finish = Command.match({
  onSuccess: () => Message.Finished({ ok: true, error: null }),
  onFailure: () => Message.Finished({ ok: false, error: "That did not work. Try again." }),
});

/* ---------- View parts ---------- */

const instructionsCard = (h: H, instructions: string, editing: boolean, draft: string) =>
  editing
    ? h.form
        .class("ctx-card ctx-card-open")
        .on("submit", Message.SubmittedInstructions(), { preventDefault: true })
        .children(
          h.span.class("ctx-card-title").children("Instructions"),
          h.textarea
            .class("ctx-textarea")
            .attr("rows", "8")
            .attr("aria-label", "Project instructions")
            .attr("placeholder", "Tell your agent how to work in this project.")
            .value(draft)
            .on("input", ({ value }) => Message.ChangedInstructions({ value })),
          h.div
            .class("ctx-actions")
            .children(
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .on("click", Message.ClickedCancel())
                .children("Cancel"),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(h.isRunning(UpdateProject))
                .children("Save"),
            ),
        )
    : h.button
        .class("ctx-doc")
        .attr("type", "button")
        .attr("title", "Edit the instructions")
        .on("click", Message.ClickedInstructions({ current: instructions }))
        .children(
          h.span
            .class("ctx-doc-page")
            .children(
              h.span.class("ctx-card-title").children("Instructions"),
              h.span
                .class("ctx-doc-text", instructions.trim() === "" && "ctx-placeholder")
                .children(
                  instructions.trim() === ""
                    ? "Tell your agent how to work in this project."
                    : instructions,
                ),
            ),
        );

const HOST_LABEL = { github: "Git host", farstep: "Store in Farstep" } as const;

const reposCard = (
  h: H,
  repos: ReadonlyArray<typeof Repository.Type>,
  editing: boolean,
  draft: string,
  host: typeof RepositoryHost.Type,
  importUrl: string,
) =>
  h.section.class("ctx-card ctx-card-static").children(
    h.div.class("ctx-card-head").children(
      h.span.class("ctx-card-title").children("Repositories"),
      editing
        ? null
        : h.button
            .class("icon-button ctx-small")
            .attr("aria-label", "Add a repository")
            .on("click", Message.ClickedAddRepo())
            .children(icon(h, "plus", 15)),
    ),
    repos.length === 0 && !editing
      ? h.span
          .class("ctx-card-text ctx-placeholder")
          .children(
            "Add repositories every thread can read: from GitHub or GitLab, or stored in Farstep.",
          )
      : h.ul.class("ctx-repos").children(
          repos.map((repo) =>
            h.li
              .key(repo.slug)
              .class("ctx-repo")
              .children(
                h.span.class("ctx-repo-slug").children(repo.slug),
                repositoryHost(repo) === "farstep"
                  ? h.span
                      .class("ctx-repo-host")
                      .attr("title", "This repository is stored in Farstep, not on a Git host")
                      .children("Farstep")
                  : isOnGitHub(repo)
                    ? null
                    : h.span.class("ctx-repo-host").children(serverOf(repo)?.address ?? ""),
                h.span.class("ctx-repo-branch").children(repo.defaultBranch),
                h.button
                  .class("icon-button ctx-small ctx-hover")
                  .attr("aria-label", `Remove ${repo.slug}`)
                  .on("click", Message.ClickedRemoveRepo({ repos, slug: repo.slug }))
                  .children(icon(h, "close", 13)),
              ),
          ),
        ),
    editing
      ? h.div.class("ctx-inline-form").children(
          h.div
            .class("segmented")
            .attr("role", "radiogroup")
            .attr("aria-label", "Where the code lives")
            .children(
              (["github", "farstep"] as const).map((item) =>
                h.button
                  .key(item)
                  .class("segment", host === item && "selected")
                  .attr("type", "button")
                  .attr("role", "radio")
                  .attr("aria-checked", host === item ? "true" : "false")
                  .on("click", Message.PickedRepoHost({ host: item }))
                  .children(HOST_LABEL[item]),
              ),
            ),
          host === "github"
            ? RepoPicker(h, {
                key: "picker",
                props: { taken: repos.map((repo) => repo.slug) },
                onEmit: {
                  Picked: ({ repository }) => Message.PickedRepo({ repos, repository }),
                  Closed: () => Message.ClickedCancel(),
                },
              })
            : h.form
                .class("ctx-inline-form")
                .on("submit", Message.SubmittedRepo(), { preventDefault: true })
                .children(
                  h.input
                    .attr("aria-label", "Repository name")
                    .attr("placeholder", "name, such as field-notes")
                    .onMount(FocusField())
                    .value(draft)
                    .on("input", ({ value }) => Message.ChangedRepoDraft({ value })),
                  h.input
                    .attr("aria-label", "Import from a public git URL (optional)")
                    .attr("placeholder", "Import from a public https git URL (optional)")
                    .value(importUrl)
                    .on("input", ({ value }) => Message.ChangedRepoImport({ value })),
                  h.p
                    .class("ctx-hint")
                    .children(
                      "The code is kept in this Farstep. Threads work on branches; you read and merge each change in its thread.",
                    ),
                  h.div.class("ctx-actions").children(
                    h.button
                      .class("button button-quiet")
                      .attr("type", "button")
                      .on("click", Message.ClickedCancel())
                      .children("Cancel"),
                    h.button
                      .class("button button-primary")
                      .attr("type", "submit")
                      .disabled(h.isRunning(CreateCodeRepo))
                      .children(
                        h.isRunning(CreateCodeRepo)
                          ? importUrl.trim() === ""
                            ? "Creating"
                            : "Importing"
                          : "Create",
                      ),
                  ),
                ),
        )
      : null,
  );

const deleteButton = (h: H, name: string, confirming: boolean, press: typeof Message.Type) =>
  h.button
    .class("icon-button ctx-small", confirming && "ctx-confirm")
    .attr("aria-label", confirming ? `Delete ${name} for good` : `Delete ${name}`)
    .attr("title", confirming ? "Press again to delete" : "Delete")
    .on("click", press)
    .children(confirming ? "Delete" : icon(h, "trash", 14));

const fileActions = (h: H, file: ProjectFile, name: string, confirming: boolean) => [
  h.button
    .class("icon-button ctx-small", file.pinned && "ctx-on")
    .attr("aria-label", file.pinned ? `Unpin ${name}` : `Pin ${name}`)
    .attr("title", file.pinned ? "Unpin" : "Pin: agents see it in every message")
    .attr("aria-pressed", file.pinned ? "true" : "false")
    .on("click", Message.ClickedPin({ path: file.path, pinned: !file.pinned }))
    .children(icon(h, "pin", 14)),
  h.button
    .class("icon-button ctx-small")
    .attr("aria-label", `Download ${name}`)
    .attr("title", "Download")
    .disabled(h.isRunning(DownloadFile))
    .on("click", Message.ClickedDownload({ path: file.path }))
    .children(icon(h, "download", 14)),
  deleteButton(h, name, confirming, Message.ClickedDelete({ path: file.path })),
];

/** A folder or a file. `searching` shows the folder a found file is in. */
const entryRow = (
  h: H,
  projectId: string,
  entry: Entry,
  now: number,
  confirmDelete: string | null,
  searching: boolean,
) => {
  const isFolder = entry.kind === "folder";
  const path = isFolder ? entry.path : entry.file.path;
  const confirming = confirmDelete === path;
  const parent = path.slice(0, Math.max(0, path.length - entry.name.length - 1));

  const meta = isFolder
    ? `Folder · ${entry.count === 1 ? "1 file" : `${entry.count} files`}`
    : [
        searching && parent !== "" ? parent : kindOf(entry.file),
        formatBytes(entry.file.size),
        ...(entry.file.pinned ? ["Pinned"] : []),
      ].join(" · ");

  const row = h.li
    .key(`${isFolder ? "d" : "f"}:${path}`)
    .class("ctx-row", !isFolder && "ctx-row-file");

  return (
    isFolder
      ? row
      : row.draggable({ [PATH_TYPE]: path, "text/plain": path }, { effectAllowed: "link" })
  ).children(
    h.button
      .class("ctx-row-open")
      .attr("type", "button")
      .attr("title", path)
      .on("click", isFolder ? Message.OpenedFolder({ path }) : Message.OpenedFile({ path }))
      .children(
        h.span.class("ctx-row-icon", isFolder && "ctx-row-folder").children(
          entry.kind === "file" && hasThumb(entry.file)
            ? FileThumb(h, {
                key: `thumb-${path}`,
                props: { projectId, path, updatedAt: entry.file.updatedAt },
              })
            : icon(h, isFolder ? "folder" : "file", 22),
        ),
        h.span
          .class("ctx-row-text")
          .children(
            h.span.class("ctx-row-name").children(entry.name),
            h.span.class("ctx-row-meta").children(meta),
          ),
        h.span
          .class("ctx-row-time")
          .children(agoText(isFolder ? entry.updatedAt : entry.file.updatedAt, now)),
      ),
    h.span
      .class("ctx-row-actions", confirming && "ctx-row-asking")
      .children(
        isFolder
          ? deleteButton(h, entry.name, confirming, Message.ClickedDelete({ path }))
          : fileActions(h, entry.file, entry.name, confirming),
      ),
  );
};

/** A menu under a button of the panel's head, closed by a press anywhere else. */
const menuOf = (
  h: H,
  menu: "add" | "sort",
  glyph: IconName,
  label: string,
  open: boolean,
  items: () => ReadonlyArray<View.Content<Msg, never>>,
) =>
  h.div.class("ctx-menu-anchor").children(
    h.button
      .class("icon-button ctx-small", open && "ctx-on")
      .attr("type", "button")
      .attr("aria-label", label)
      .attr("title", label)
      .attr("aria-haspopup", "menu")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", Message.ToggledMenu({ menu }))
      .children(icon(h, glyph, 17)),
    open
      ? h.button
          .class("menu-scrim")
          .attr("type", "button")
          .attr("tabindex", "-1")
          .attr("aria-label", "Close menu")
          .on("click", Message.ClosedMenu())
      : null,
    open
      ? h.div
          .class("msg-menu ctx-menu")
          .attr("role", "menu")
          .attr("aria-label", label)
          .on("keydown", ({ key }) => (key === "Escape" ? Message.ClosedMenu() : undefined))
          .children(items())
      : null,
  );

const addMenu = (h: H, open: boolean) =>
  menuOf(h, "add", "plus", "Add files", open, () => [
    h.label.class("msg-menu-item ctx-upload").children(
      icon(h, "file", 15),
      "Upload files",
      h.input
        .ref(FilePicker)
        .attr("type", "file")
        .attr("multiple", "multiple")
        .class("ctx-file-input")
        .value("")
        .on("change", ({ files }) => Message.ChoseFiles({ files })),
    ),
    h.label.class("msg-menu-item ctx-upload").children(
      icon(h, "folder", 15),
      "Upload a folder",
      h.input
        .ref(FolderPicker)
        .attr("type", "file")
        .attr("webkitdirectory", "")
        .class("ctx-file-input")
        .value("")
        .on("change", ({ files }) => Message.ChoseFiles({ files })),
    ),
    h.button
      .class("msg-menu-item")
      .attr("type", "button")
      .attr("role", "menuitem")
      .on("click", Message.ClickedNewNote())
      .children(icon(h, "pen", 15), "New note"),
  ]);

const sortMenu = (h: H, open: boolean, sort: FileSort) =>
  menuOf(h, "sort", "sort", "Sort files", open, () =>
    Sort.literals.map((item) =>
      h.button
        .key(item)
        .class("msg-menu-item")
        .attr("type", "button")
        .attr("role", "menuitemradio")
        .attr("aria-checked", item === sort ? "true" : "false")
        .on("click", Message.PickedSort({ sort: item }))
        .children(
          h.span.class("ctx-menu-label").children(SORT_LABEL[item]),
          item === sort ? icon(h, "check", 14) : null,
        ),
    ),
  );

/** "All files > design > plan.md": each part opens that folder. */
const crumbsOf = (h: H, path: string) => {
  const parts = path === "" ? [] : path.split("/");

  return h.nav
    .class("ctx-crumbs")
    .attr("aria-label", "Folder")
    .children(
      h.button
        .class("ctx-crumb", parts.length === 0 && "ctx-crumb-current")
        .attr("type", "button")
        .on("click", Message.OpenedFolder({ path: "" }))
        .children("All files"),
      parts.map((name, index) =>
        h.span
          .key(`${index}:${name}`)
          .class("ctx-crumb-part")
          .children(
            h.span.class("ctx-crumb-sep").children(icon(h, "chevronRight", 13)),
            index === parts.length - 1
              ? h.span.class("ctx-crumb ctx-crumb-current").attr("title", path).children(name)
              : h.button
                  .class("ctx-crumb")
                  .attr("type", "button")
                  .on("click", Message.OpenedFolder({ path: parts.slice(0, index + 1).join("/") }))
                  .children(name),
          ),
      ),
    );
};

const pinnedZone = (h: H, pinned: ReadonlyArray<ProjectFile>, over: boolean) =>
  h.section.class("ctx-section").children(
    h.h3.class("ctx-label").children("Pinned"),
    h.div
      .class("ctx-dropzone", over && "ctx-over", pinned.length > 0 && "ctx-dropzone-filled")
      .dropTarget({ accepts: ["Files", PATH_TYPE], dropEffect: "link" })
      .on("dragenter", Message.EnteredZone({ zone: "pin" }))
      .on("dragleave", Message.LeftZone())
      .on("drop", ({ data, files: dropped }) =>
        dropped.length > 0
          ? Message.DroppedFiles({ files: dropped, pin: true })
          : data[PATH_TYPE] === undefined
            ? Message.LeftZone()
            : Message.DroppedPath({ path: data[PATH_TYPE] }),
      )
      .children(
        pinned.length === 0
          ? h.span.class("ctx-dropzone-text").children("Drag a file here to pin it")
          : h.ul.class("ctx-pinned").children(
              pinned.map((file) =>
                h.li
                  .key(file.path)
                  .class("ctx-pin")
                  .children(
                    icon(h, "pin", 13),
                    h.button
                      .class("ctx-pin-name")
                      .attr("type", "button")
                      .attr("title", file.path)
                      .on("click", Message.OpenedFile({ path: file.path }))
                      .children(file.path),
                    h.button
                      .class("icon-button ctx-small ctx-hover")
                      .attr("aria-label", `Unpin ${file.path}`)
                      .on("click", Message.ClickedPin({ path: file.path, pinned: false }))
                      .children(icon(h, "close", 12)),
                  ),
              ),
            ),
      ),
  );

/** The pages the agents made. The chat has a card for each, but a card scrolls away. */
const pagesSection = (
  h: H,
  projectId: string,
  pages: ReadonlyArray<ArtifactSummary>,
  now: number,
  confirmPage: string | null,
) =>
  pages.length === 0
    ? null
    : h.section.class("ctx-section").children(
        h.h3.class("ctx-label").children("Artifacts"),
        h.ul.class("ctx-list ctx-pages").children(
          pages
            .toSorted((a, b) => b.updatedAt - a.updatedAt)
            .map((page) =>
              h.li
                .key(page.id)
                .class("ctx-row")
                .children(
                  h.a
                    .class("ctx-row-open")
                    .attr(
                      "href",
                      AppRoute.Artifact.href({ params: { projectId, artifactId: page.id } }),
                    )
                    .children(
                      h.span
                        .class("ctx-row-icon")
                        .children(icon(h, page.format === "markdown" ? "file" : "artifact", 16)),
                      h.span
                        .class("ctx-row-text")
                        .children(h.span.class("ctx-row-name").children(page.title)),
                      h.span.class("ctx-row-time").children(agoText(page.updatedAt, now)),
                    ),
                  h.span
                    .class("ctx-row-actions", confirmPage === page.id && "ctx-row-asking")
                    .children(
                      deleteButton(
                        h,
                        page.title,
                        confirmPage === page.id,
                        Message.ClickedDeletePage({ id: page.id }),
                      ),
                    ),
                ),
            ),
        ),
      );

/** Where a new note is saved: Markdown, unless the name says something else. */
const notePath = (name: string) =>
  name.slice(name.lastIndexOf("/") + 1).includes(".") ? name : `${name}.md`;

const noteForm = (h: H, name: string, body: string, taken: boolean) =>
  h.form
    .class("ctx-card ctx-card-open")
    .on("submit", Message.SubmittedNote({ taken }), { preventDefault: true })
    .children(
      h.span.class("ctx-card-title").children("New note"),
      h.input
        .attr("aria-label", "File name")
        .attr("placeholder", "notes/plan.md")
        .value(name)
        .on("input", ({ value }) => Message.ChangedNoteName({ value })),
      h.textarea
        .class("ctx-textarea")
        .attr("rows", "6")
        .attr("aria-label", "Note text")
        .value(body)
        .on("input", ({ value }) => Message.ChangedNoteBody({ value })),
      h.div
        .class("ctx-actions")
        .children(
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClickedCancel())
            .children("Cancel"),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(h.isRunning(WriteTextFile))
            .children("Save note"),
        ),
    );

/** The head of a column: a press orders the list by it, a second press turns the order around. */
const columnHead = (h: H, sort: "name" | "edited", current: FileSort, reversed: boolean) => {
  const on = sort === current;

  return h.button
    .class("ctx-column", `ctx-column-${sort}`, on && "ctx-column-on")
    .attr("type", "button")
    .attr("aria-label", `Sort by ${SORT_LABEL[sort].toLowerCase()}`)
    .attr("aria-pressed", on ? "true" : "false")
    .on("click", Message.ClickedColumn({ sort }))
    .children(sort === "name" ? "Name" : "Edited", on ? (reversed ? " ↑" : " ↓") : null);
};

const storageMeter = (h: H, used: number, quota: number, count: number, open: boolean) => {
  const share = quota === 0 ? 0 : Math.min(1, used / quota);

  return h.div.class("ctx-storage").children(
    h.div.class("ctx-storage-line").children(
      h.span.class("ctx-storage-label").children("Project storage"),
      h.span.class("ctx-storage-left").children(`${formatBytes(Math.max(0, quota - used))} left`),
      h.span
        .class("ctx-meter")
        .attr("role", "meter")
        .attr("aria-label", "Project storage used")
        .attr("aria-valuemin", "0")
        .attr("aria-valuemax", String(quota))
        .attr("aria-valuenow", String(used))
        .children(
          h.span
            .class("ctx-meter-fill")
            .style({ width: `${Math.max(share * 100, used > 0 ? 2 : 0)}%` }),
        ),
      h.button
        .class("icon-button ctx-small", open && "ctx-on")
        .attr("type", "button")
        .attr("aria-label", "About project storage")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", Message.ToggledStorage())
        .children(icon(h, "info", 16)),
    ),
    open
      ? h.p
          .class("ctx-storage-about")
          .children(
            `${formatBytes(used)} of ${formatBytes(quota)} used by ${count === 1 ? "1 file" : `${count} files`}. A file can be up to ${formatBytes(MAX_FILE_BYTES)}.`,
          )
      : null,
  );
};

/**
 * A project's standing context: instructions, repositories, pinned files,
 * all files and the storage meter. Agents read all of it at any time.
 */
const ContextPanelNoDeps = Html.component({
  name: "ContextPanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Model,
  message: Message,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    pages: {
      query: ListArtifacts,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    storage: {
      query: ListFiles,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
}).make({
  init: () => ({
    editor: "none" as const,
    instructions: "",
    repoDraft: "",
    repoHost: "github" as const,
    repoImport: "",
    noteName: "",
    noteBody: "",
    folder: "",
    file: null,
    query: null,
    sort: "edited" as const,
    reversed: false,
    storageOpen: false,
    menu: null,
    confirmDelete: null,
    confirmPage: null,
    over: null,
    notice: null,
  }),
  update: {
    ClickedInstructions: ($, { current }) =>
      $.evolve({ editor: "instructions", instructions: current, notice: null }),
    ChangedInstructions: ($, { value }) => $.evolve({ instructions: value }),
    SubmittedInstructions: ($) =>
      $.evolve({ editor: "none" }).run(
        UpdateProject.make({
          projectId: ProjectId.make($.props.projectId),
          instructions: $.model.instructions,
        }).pipe(finish),
      ),
    ClickedAddRepo: ($) =>
      $.evolve({ editor: "repo", repoDraft: "", repoImport: "", notice: null }),
    ChangedRepoDraft: ($, { value }) => $.evolve({ repoDraft: value }),
    PickedRepoHost: ($, { host }) => $.evolve({ repoHost: host, notice: null }),
    ChangedRepoImport: ($, { value }) => $.evolve({ repoImport: value }),
    SubmittedRepo: ($) => {
      const name = $.model.repoDraft.trim().toLowerCase();

      if (!isCodeRepoName(name))
        return $.evolve({
          notice: "Use lower-case letters, digits, '.', '_' or '-' for the name.",
        });

      const importUrl = $.model.repoImport.trim();

      // The form stays open while the repository is made: an import can take a while.
      return $.evolve({ notice: null }).run(
        CreateCodeRepo.make(
          importUrl === ""
            ? { projectId: ProjectId.make($.props.projectId), name }
            : { projectId: ProjectId.make($.props.projectId), name, importUrl },
        ).pipe(
          Command.match({
            onSuccess: () => Message.Finished({ ok: true, error: null }),
            onFailure: (error) =>
              Message.Finished({
                ok: false,
                error: error instanceof Invalid ? error.message : "The repository was not made.",
              }),
          }),
        ),
      );
    },
    PickedRepo: ($, { repos, repository }) =>
      $.evolve({ editor: "none", notice: null }).run(
        UpdateProject.make({
          projectId: ProjectId.make($.props.projectId),
          repositories: [...repos.filter((item) => item.slug !== repository.slug), repository],
        }).pipe(finish),
      ),
    ClickedRemoveRepo: ($, { repos, slug }) =>
      $.run(
        UpdateProject.make({
          projectId: ProjectId.make($.props.projectId),
          repositories: repos.filter((item) => item.slug !== slug),
        }).pipe(finish),
      ),
    ClickedNewNote: ($) =>
      $.evolve({
        editor: "note",
        menu: null,
        noteName: $.model.folder === "" ? "" : `${$.model.folder}/`,
        noteBody: "",
        notice: null,
      }),
    ChangedNoteName: ($, { value }) => $.evolve({ noteName: value }),
    ChangedNoteBody: ($, { value }) => $.evolve({ noteBody: value }),
    SubmittedNote: ($, { taken }) => {
      const name = $.model.noteName.trim();

      if (name === "" || name.endsWith("/"))
        return $.evolve({ notice: "Give the note a file name." });

      if (taken) return $.evolve({ notice: "A file with this name exists. Pick another name." });

      const path = notePath(name);

      return $.evolve({ editor: "none" }).run(
        WriteTextFile.make({
          projectId: ProjectId.make($.props.projectId),
          path,
          content: $.model.noteBody,
        }).pipe(
          Command.match({
            onSuccess: () => Message.Finished({ ok: true, error: null }),
            onFailure: (error) =>
              Message.Finished({
                ok: false,
                error: error instanceof Invalid ? error.message : "The note was not saved.",
              }),
          }),
        ),
      );
    },
    ClickedCancel: ($) => $.evolve({ editor: "none", notice: null }),
    Finished: ($, { ok, error }) =>
      ok && $.model.editor === "repo"
        ? $.evolve({ editor: "none", repoDraft: "", repoImport: "", notice: null })
        : $.evolve({ notice: ok ? null : error }),
    ChoseFiles: ($, { files }) =>
      files.length === 0
        ? $.evolve({ menu: null })
        : $.evolve({ menu: null, notice: null }).run(
            UploadFiles.make({
              projectId: $.props.projectId,
              folder: $.model.folder,
              files,
              pin: false,
            }).pipe(Command.map((result) => Message.Finished(result))),
          ),
    DroppedFiles: ($, { files, pin }) =>
      files.length === 0
        ? $.evolve({ over: null })
        : $.evolve({ over: null, notice: null }).run(
            UploadFiles.make({
              projectId: $.props.projectId,
              folder: pin ? "" : $.model.folder,
              files,
              pin,
            }).pipe(Command.map((result) => Message.Finished(result))),
          ),
    DroppedPath: ($, { path }) =>
      $.evolve({ over: null }).run(
        PinFile.make({ projectId: ProjectId.make($.props.projectId), path, pinned: true }).pipe(
          finish,
        ),
      ),
    OpenedFolder: ($, { path }) =>
      $.evolve({ folder: path, file: null, query: null, confirmDelete: null, notice: null }),
    OpenedFile: ($, { path }) => $.evolve({ file: path, confirmDelete: null, notice: null }),
    ToggledMenu: ($, { menu }) => $.evolve({ menu: (open) => (open === menu ? null : menu) }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    PickedSort: ($, { sort }) => $.evolve({ sort, reversed: false, menu: null }),
    ClickedColumn: ($, { sort }) =>
      $.evolve({ sort, reversed: $.model.sort === sort && !$.model.reversed }),
    ToggledStorage: ($) => $.evolve({ storageOpen: (open) => !open }),
    ToggledSearch: ($) => $.evolve({ query: (query) => (query === null ? "" : null) }),
    ChangedQuery: ($, { value }) => $.evolve({ query: value, confirmDelete: null }),
    ClickedPin: ($, { path, pinned }) =>
      $.run(
        PinFile.make({ projectId: ProjectId.make($.props.projectId), path, pinned }).pipe(finish),
      ),
    ClickedDownload: ($, { path }) =>
      $.run(DownloadFile.make({ projectId: $.props.projectId, path }).pipe(Command.asNoop)),
    ClickedDelete: ($, { path }) =>
      $.model.confirmDelete === path
        ? $.evolve({ confirmDelete: null, file: null }).run(
            DeleteFile.make({ projectId: ProjectId.make($.props.projectId), path }).pipe(finish),
          )
        : $.evolve({ confirmDelete: path }),
    ClickedDeletePage: ($, { id }) =>
      $.model.confirmPage === id
        ? $.evolve({ confirmPage: null }).run(
            DeleteArtifact.make({
              projectId: ProjectId.make($.props.projectId),
              artifactId: ArtifactId.make(id),
            }).pipe(finish),
          )
        : $.evolve({ confirmPage: id }),
    EnteredZone: ($, { zone }) => $.evolve({ over: zone }),
    LeftZone: ($) => $.evolve({ over: null }),
  },
  view: (h, model) => {
    const project = AsyncResult.getOrElse(h.queries.project, () => null);
    const storage = AsyncResult.getOrElse(h.queries.storage, () => null);
    const files = storage?.files ?? [];
    const uploading = h.isRunning(UploadFiles);
    const open = files.find((file) => file.path === model.file) ?? null;

    const notice =
      model.notice === null
        ? null
        : h.p.class("ctx-notice").attr("role", "alert").children(model.notice);

    // Files dropped anywhere on the panel go to the project, not to the message of the chat around it.
    const panel = h.div
      .class("ctx", model.over === "all" && "ctx-takes")
      .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
      .on("dragenter", Message.EnteredZone({ zone: "all" }))
      .on("dragleave", Message.LeftZone())
      .on("drop", ({ files: dropped }) => Message.DroppedFiles({ files: dropped, pin: false }));

    if (open !== null) {
      const name = open.path.slice(open.path.lastIndexOf("/") + 1);

      return panel.children(
        h.div
          .class("ctx-files-head")
          .children(
            crumbsOf(h, open.path),
            ...fileActions(h, open, name, model.confirmDelete === open.path),
          ),
        notice,
        h.p
          .class("ctx-file-meta")
          .children(
            `${kindOf(open)} · ${formatBytes(open.size)} · edited ${agoText(open.updatedAt, h.props.now)}`,
          ),
        fileView(h, h.props.projectId, open),
      );
    }

    const query = model.query ?? "";
    const searching = query.trim() !== "";
    // The cards show what the project holds, so they wait for it.
    const known = !AsyncResult.isInitial(h.queries.project);
    const top = model.folder === "" && !searching;

    const inOrder = searching
      ? filesMatching(files, model.folder, query, model.sort)
      : entriesIn(files, model.folder, model.sort);

    const entries = model.reversed ? inOrder.toReversed() : inOrder;

    const taken = files.some((file) => file.path === notePath(model.noteName.trim()));

    return panel.children(
      h.div.class("ctx-files-head").children(
        crumbsOf(h, model.folder),
        uploading ? h.span.class("ctx-uploading").children(spinner(h, 13), "Uploading") : null,
        addMenu(h, model.menu === "add"),
        h.button
          .class("icon-button ctx-small", model.query !== null && "ctx-on")
          .attr("type", "button")
          .attr("aria-label", "Search files")
          .attr("title", "Search files")
          .attr("aria-pressed", model.query === null ? "false" : "true")
          .on("click", Message.ToggledSearch())
          .children(icon(h, "search", 16)),
        sortMenu(h, model.menu === "sort", model.sort),
      ),
      model.query === null
        ? null
        : h.input
            .class("ctx-search")
            .attr("type", "search")
            .attr("aria-label", "Search files")
            .attr("placeholder", model.folder === "" ? "Search files" : `Search in ${model.folder}`)
            .onMount(FocusField())
            .value(model.query)
            .on("input", ({ value }) => Message.ChangedQuery({ value }))
            .on("keydown", ({ key }) => (key === "Escape" ? Message.ToggledSearch() : undefined)),
      notice,
      model.editor === "note" ? noteForm(h, model.noteName, model.noteBody, taken) : null,
      top && known
        ? instructionsCard(
            h,
            project?.instructions ?? "",
            model.editor === "instructions",
            model.instructions,
          )
        : null,
      top && known
        ? reposCard(
            h,
            project?.repositories ?? [],
            model.editor === "repo",
            model.repoDraft,
            model.repoHost,
            model.repoImport,
          )
        : null,
      top
        ? pinnedZone(
            h,
            files.filter((file) => file.pinned),
            model.over === "pin",
          )
        : null,
      top
        ? pagesSection(
            h,
            h.props.projectId,
            AsyncResult.getOrElse(h.queries.pages, () => []),
            h.props.now,
            model.confirmPage,
          )
        : null,
      h.section
        .class("ctx-section ctx-files")
        .children(
          h.div
            .class("ctx-columns")
            .children(
              columnHead(h, "name", model.sort, model.reversed),
              columnHead(h, "edited", model.sort, model.reversed),
            ),
          storage === null
            ? h.p.class("ctx-empty").children("Loading files")
            : entries.length === 0
              ? h.p
                  .class("ctx-empty")
                  .children(
                    searching
                      ? "No file matches."
                      : model.folder === ""
                        ? "No files yet. Drop files here, or press + to add them. Every thread can read them."
                        : "This folder is empty.",
                  )
              : h.ul
                  .class("ctx-list")
                  .children(
                    entries.map((entry) =>
                      entryRow(
                        h,
                        h.props.projectId,
                        entry,
                        h.props.now,
                        model.confirmDelete,
                        searching,
                      ),
                    ),
                  ),
        ),
      storage === null
        ? null
        : storageMeter(h, storage.usedBytes, storage.quotaBytes, files.length, model.storageOpen),
    );
  },
});

export const ContextPanel = ContextPanelNoDeps.pipe(
  Component.provide([
    GetProject.layer,
    ListFiles.layer,
    ListArtifacts.layer,
    UpdateProject.layer,
    CreateCodeRepo.layer,
    WriteTextFile.layer,
    PinFile.layer,
    DeleteFile.layer,
    DeleteArtifact.layer,
    UploadFiles.layer,
  ]),
);
