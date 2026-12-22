import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import {
  isCodeRepoName,
  type ProjectFile,
  Repository,
  RepositoryHost,
  repositoryHost,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { DownloadFile, UploadFiles } from "../client/Files.ts";
import {
  CreateCodeRepo,
  DeleteFile,
  GetProject,
  ListFiles,
  PinFile,
  UpdateProject,
  WriteTextFile,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { type Entry, entriesIn, formatBytes } from "../ui/Files.ts";
import { ago } from "../ui/View.ts";
import { RepoPicker } from "./Repositories.ts";

/** Drag type for a file row dragged onto the Pinned zone. */
const PATH_TYPE = "application/x-farstep-path";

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
  SubmittedNote: {},
  ClickedCancel: {},
  Finished: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  DroppedFiles: { files: Schema.Array(Schema.instanceOf(File)), pin: Schema.Boolean },
  DroppedPath: { path: Schema.String },
  OpenedFolder: { path: Schema.String },
  ClickedPin: { path: Schema.String, pinned: Schema.Boolean },
  ClickedDownload: { path: Schema.String },
  ClickedDelete: { path: Schema.String },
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
  /** The path whose Delete was pressed once; a second press deletes. */
  confirmDelete: Schema.NullOr(Schema.String),
  over: Schema.NullOr(Schema.Literals(["pin", "all"])),
  notice: Schema.NullOr(Schema.String),
});

const FilePicker = Html.ref("ContextFilePicker", "input");

/* ---------- Pure helpers ---------- */

const kindOf = (file: ProjectFile) => {
  const extension = file.path.includes(".")
    ? (file.path.split(".").at(-1)?.toLowerCase() ?? "")
    : "";

  if (extension === "md" || extension === "markdown") return "Markdown";

  if (file.contentType.startsWith("image/")) return "Image";

  if (file.contentType === "application/pdf") return "PDF";

  return extension === "" ? "File" : `${extension.toUpperCase()} file`;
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
            .attr("placeholder", "Tell Claude how to work in this project.")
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
        .class("ctx-card")
        .attr("type", "button")
        .on("click", Message.ClickedInstructions({ current: instructions }))
        .children(
          h.span.class("ctx-card-title").children("Instructions"),
          h.span
            .class("ctx-card-text", instructions.trim() === "" && "ctx-placeholder")
            .children(
              instructions.trim() === ""
                ? "Tell Claude how to work in this project."
                : instructions,
            ),
        );

const HOST_LABEL = { github: "GitHub", farstep: "Store in Farstep" } as const;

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
          .children("Add repositories every thread can read: from GitHub, or stored in Farstep.")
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
                      .attr("title", "This repository is stored in Farstep, not on GitHub")
                      .children("Farstep")
                  : null,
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
                    .attr("autofocus", "autofocus")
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

const fileRow = (h: H, entry: Entry, now: number, confirmDelete: string | null) => {
  if (entry.kind === "folder")
    return h.li.key(`d:${entry.path}`).children(
      h.button
        .class("ctx-row")
        .attr("type", "button")
        .on("click", Message.OpenedFolder({ path: entry.path }))
        .children(
          h.span.class("ctx-row-icon").children(icon(h, "folder", 18)),
          h.span
            .class("ctx-row-text")
            .children(
              h.span.class("ctx-row-name").children(entry.name),
              h.span
                .class("ctx-row-meta")
                .children(`Folder · ${entry.count === 1 ? "1 file" : `${entry.count} files`}`),
            ),
          h.span.class("ctx-row-time").children(ago(entry.updatedAt, now)),
        ),
    );

  const { file } = entry;
  const confirming = confirmDelete === file.path;

  return h.li
    .key(`f:${file.path}`)
    .class("ctx-row")
    .draggable({ [PATH_TYPE]: file.path, "text/plain": file.path }, { effectAllowed: "link" })
    .children(
      h.span.class("ctx-row-icon").children(icon(h, "file", 18)),
      h.span
        .class("ctx-row-text")
        .children(
          h.span.class("ctx-row-name").attr("title", file.path).children(entry.name),
          h.span
            .class("ctx-row-meta")
            .children(
              `${kindOf(file)} · ${formatBytes(file.size)}${file.pinned ? " · Pinned" : ""}`,
            ),
        ),
      h.span.class("ctx-row-time").children(ago(file.updatedAt, now)),
      h.span.class("ctx-row-actions").children(
        h.button
          .class("icon-button ctx-small", file.pinned && "ctx-on")
          .attr("aria-label", file.pinned ? `Unpin ${entry.name}` : `Pin ${entry.name}`)
          .attr("aria-pressed", file.pinned ? "true" : "false")
          .on("click", Message.ClickedPin({ path: file.path, pinned: !file.pinned }))
          .children(icon(h, "pin", 14)),
        h.button
          .class("icon-button ctx-small")
          .attr("aria-label", `Download ${entry.name}`)
          .disabled(h.isRunning(DownloadFile))
          .on("click", Message.ClickedDownload({ path: file.path }))
          .children(icon(h, "download", 14)),
        h.button
          .class("icon-button ctx-small", confirming && "ctx-confirm")
          .attr("aria-label", confirming ? `Delete ${entry.name} for good` : `Delete ${entry.name}`)
          .on("click", Message.ClickedDelete({ path: file.path }))
          .children(confirming ? "Delete" : icon(h, "trash", 14)),
      ),
    );
};

const noteForm = (h: H, name: string, body: string) =>
  h.form
    .class("ctx-card ctx-card-open")
    .on("submit", Message.SubmittedNote(), { preventDefault: true })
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

const storageMeter = (h: H, used: number, quota: number) => {
  const share = quota === 0 ? 0 : Math.min(1, used / quota);

  return h.div
    .class("ctx-storage")
    .attr("title", `${formatBytes(used)} of ${formatBytes(quota)} used`)
    .children(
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
    confirmDelete: null,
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
        noteName: $.model.folder === "" ? "" : `${$.model.folder}/`,
        noteBody: "",
        notice: null,
      }),
    ChangedNoteName: ($, { value }) => $.evolve({ noteName: value }),
    ChangedNoteBody: ($, { value }) => $.evolve({ noteBody: value }),
    SubmittedNote: ($) => {
      const name = $.model.noteName.trim();

      if (name === "" || name.endsWith("/"))
        return $.evolve({ notice: "Give the note a file name." });

      const path = name.includes(".") ? name : `${name}.md`;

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
        ? $.model
        : $.evolve({ notice: null }).run(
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
    OpenedFolder: ($, { path }) => $.evolve({ folder: path, confirmDelete: null }),
    ClickedPin: ($, { path, pinned }) =>
      $.run(
        PinFile.make({ projectId: ProjectId.make($.props.projectId), path, pinned }).pipe(finish),
      ),
    ClickedDownload: ($, { path }) =>
      $.run(DownloadFile.make({ projectId: $.props.projectId, path }).pipe(Command.asNoop)),
    ClickedDelete: ($, { path }) =>
      $.model.confirmDelete === path
        ? $.evolve({ confirmDelete: null }).run(
            DeleteFile.make({ projectId: ProjectId.make($.props.projectId), path }).pipe(finish),
          )
        : $.evolve({ confirmDelete: path }),
    EnteredZone: ($, { zone }) => $.evolve({ over: zone }),
    LeftZone: ($) => $.evolve({ over: null }),
  },
  view: (h, model) => {
    const project = AsyncResult.getOrElse(h.queries.project, () => null);
    const storage = AsyncResult.getOrElse(h.queries.storage, () => null);
    const files = storage?.files ?? [];
    const pinned = files.filter((file) => file.pinned);
    const entries = entriesIn(files, model.folder);
    const crumbs = model.folder === "" ? [] : model.folder.split("/");
    const uploading = h.isRunning(UploadFiles);

    return h.div.class("ctx").children(
      instructionsCard(
        h,
        project?.instructions ?? "",
        model.editor === "instructions",
        model.instructions,
      ),
      reposCard(
        h,
        project?.repositories ?? [],
        model.editor === "repo",
        model.repoDraft,
        model.repoHost,
        model.repoImport,
      ),
      model.notice === null
        ? null
        : h.p.class("ctx-notice").attr("role", "alert").children(model.notice),
      h.section.class("ctx-section").children(
        h.h3.class("ctx-label").children("Pinned"),
        h.div
          .class(
            "ctx-dropzone",
            model.over === "pin" && "ctx-over",
            pinned.length > 0 && "ctx-dropzone-filled",
          )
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
                        h.span.class("ctx-pin-name").attr("title", file.path).children(file.path),
                        h.button
                          .class("icon-button ctx-small ctx-hover")
                          .attr("aria-label", `Unpin ${file.path}`)
                          .on("click", Message.ClickedPin({ path: file.path, pinned: false }))
                          .children(icon(h, "close", 12)),
                      ),
                  ),
                ),
          ),
      ),
      model.editor === "note" ? noteForm(h, model.noteName, model.noteBody) : null,
      h.section
        .class("ctx-section ctx-files", model.over === "all" && "ctx-over")
        .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
        .on("dragenter", Message.EnteredZone({ zone: "all" }))
        .on("dragleave", Message.LeftZone())
        .on("drop", ({ files: dropped }) => Message.DroppedFiles({ files: dropped, pin: false }))
        .children(
          h.div.class("ctx-files-head").children(
            h.nav
              .class("ctx-crumbs")
              .attr("aria-label", "Folder")
              .children(
                h.button
                  .class("ctx-crumb", crumbs.length === 0 && "ctx-crumb-current")
                  .attr("type", "button")
                  .on("click", Message.OpenedFolder({ path: "" }))
                  .children("All files"),
                crumbs.map((name, index) =>
                  h.span
                    .key(`${index}:${name}`)
                    .class("ctx-crumb-part")
                    .children(
                      h.span.class("ctx-crumb-sep").children("/"),
                      h.button
                        .class("ctx-crumb", index === crumbs.length - 1 && "ctx-crumb-current")
                        .attr("type", "button")
                        .on(
                          "click",
                          Message.OpenedFolder({ path: crumbs.slice(0, index + 1).join("/") }),
                        )
                        .children(name),
                    ),
                ),
              ),
            h.button
              .class("icon-button ctx-small")
              .attr("aria-label", "New note")
              .on("click", Message.ClickedNewNote())
              .children(icon(h, "pen", 15)),
            h.label
              .class("icon-button ctx-small ctx-upload")
              .attr("aria-label", "Upload files")
              .attr("title", "Upload files")
              .children(
                uploading ? icon(h, "clock", 15) : icon(h, "plus", 16),
                h.input
                  .ref(FilePicker)
                  .attr("type", "file")
                  .attr("multiple", "multiple")
                  .class("ctx-file-input")
                  .value("")
                  .on("change", ({ files: chosen }) => Message.ChoseFiles({ files: chosen })),
              ),
          ),
          h.div
            .class("ctx-columns")
            .attr("aria-hidden", "true")
            .children(h.span.children("Name"), h.span.children("Edited ↓")),
          storage === null
            ? h.p.class("ctx-empty").children("Loading files")
            : entries.length === 0
              ? h.p
                  .class("ctx-empty")
                  .children(
                    model.folder === ""
                      ? "No files yet. Drop files here, or press + to upload. Every thread can read them."
                      : "This folder is empty.",
                  )
              : h.ul
                  .class("ctx-list")
                  .children(
                    entries.map((entry) => fileRow(h, entry, h.props.now, model.confirmDelete)),
                  ),
        ),
      storage === null ? null : storageMeter(h, storage.usedBytes, storage.quotaBytes),
    );
  },
});

export const ContextPanel = ContextPanelNoDeps.pipe(
  Component.provide([
    GetProject.layer,
    ListFiles.layer,
    UpdateProject.layer,
    CreateCodeRepo.layer,
    WriteTextFile.layer,
    PinFile.layer,
    DeleteFile.layer,
    UploadFiles.layer,
  ]),
);
