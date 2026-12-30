import {
  type Backup,
  BACKUP_FILE_END,
  BackupAnswer,
  BackupAsk,
  type BackupJob,
  BackupState,
  kindText,
  RESTORE_KEEPS,
  RESTORE_REPLACES,
  sizeText,
  stepText,
} from "@farstep/contract/Backup";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AskBackup, GetBackups, LookAtRestore, SaveBackup, SendBackup } from "../client/Backup.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { serviceDialog, settingsRow, settingsSection, toggle } from "../ui/Settings.ts";

/** Backups of the deployment, for the person who set it up (docs/backups.md). */

const CopyText = Command.make(
  "farstep/CopyRecoveryKey",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const Reload = Command.make("farstep/ReloadRestored", {}, () =>
  Effect.sync(() => globalThis.location.reload()),
);

const Answer = Schema.Union([BackupAnswer, Schema.Struct({ refused: Schema.String })]);

const Message = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { state: Schema.NullOr(BackupState) },
  Asked: { ask: BackupAsk },
  Answered: { answer: Answer },
  Saved: { problem: Schema.NullOr(Schema.String) },
  ClickedSave: { id: Schema.String },
  ClickedCopy: {},
  HidKey: {},
  OpenedRestore: { id: Schema.String },
  OpenedFile: {},
  Closed: {},
  PickedFile: { files: Schema.Array(Schema.instanceOf(File)) },
  TypedKey: { key: Schema.String },
  SentFile: {},
  Sent: { answer: Answer },
});

type H = Html.H<typeof Message.Type>;

/** What the window over the settings is for: a file from outside, or the backup to go back to. */
const Window = Schema.NullOr(
  Schema.Union([Schema.Literal("file"), Schema.Struct({ id: Schema.String })]),
);

const dayText = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const jobText = ({ part, step }: BackupJob) =>
  part > 0 ? `${stepText[step]}, ${Math.round(part * 100)}%` : stepText[step];

const button = (
  h: H,
  text: string,
  message: typeof Message.Type,
  options: { readonly kind?: "primary" | "danger" | "small"; readonly busy?: boolean } = {},
) =>
  h.button
    .key(text)
    .class(
      "button",
      options.kind === "primary" && "button-primary",
      options.kind === "danger" && "button-danger",
      options.kind === "small" && "button-small",
    )
    .attr("type", "button")
    .disabled(options.busy === true)
    .on("click", message)
    .children(text);

const nowRow = (h: H, { backups, job }: BackupState, busy: boolean) => {
  const [last] = backups;

  if (job !== null && job.problem === null)
    return settingsRow(
      h,
      {
        key: "now",
        label: job.kind === "restore" ? "Getting ready to restore" : "Making a backup",
        sub: jobText(job),
      },
      spinner(h, 16),
    );

  if (job !== null)
    return settingsRow(
      h,
      {
        key: "now",
        label: job.kind === "restore" ? "Nothing was restored" : "The backup did not finish",
        sub: job.problem,
      },
      button(h, "Close", Message.Asked({ ask: BackupAsk.cases.Dismiss.make({}) }), { busy }),
      button(h, "Try again", Message.Asked({ ask: BackupAsk.cases.Again.make({}) }), {
        kind: "primary",
        busy,
      }),
    );

  return settingsRow(
    h,
    {
      key: "now",
      label: last === undefined ? "No backup yet" : `Last backup: ${dayText(last.at)}`,
      sub: "A backup has all chats, projects, files, stored code, settings and people of this Farstep.",
    },
    button(h, "Back up now", Message.Asked({ ask: BackupAsk.cases.Make.make({}) }), {
      kind: "primary",
      busy,
    }),
  );
};

const keyRows = (h: H, { keySaved }: BackupState, key: string | null, copied: boolean) =>
  key === null
    ? [
        settingsRow(
          h,
          {
            key: "key",
            label: keySaved ? "Recovery key" : "Save your recovery key",
            sub: "A backup opens only with this key. Without it, you cannot restore on another Farstep.",
          },
          button(h, "Show", Message.Asked({ ask: BackupAsk.cases.Key.make({}) })),
        ),
      ]
    : [
        settingsRow(
          h,
          {
            key: "key",
            label: "Recovery key",
            sub: "Keep it in a password manager, not beside the backup files.",
          },
          button(h, copied ? "Copied" : "Copy", Message.ClickedCopy()),
          button(
            h,
            "I saved it",
            keySaved ? Message.HidKey() : Message.Asked({ ask: BackupAsk.cases.KeySaved.make({}) }),
            { kind: "primary" },
          ),
        ),
        h.code.key("key-text").class("backup-key").children(key),
      ];

const backupRow = (h: H, { at, bytes, id, kind }: Backup, busy: boolean) =>
  settingsRow(
    h,
    { key: id, label: dayText(at), sub: `${kindText[kind]}, ${sizeText(bytes)}` },
    button(h, "Remove", Message.Asked({ ask: BackupAsk.cases.Remove.make({ id }) }), {
      kind: "small",
      busy,
    }),
    button(h, "Download", Message.ClickedSave({ id }), { kind: "small", busy }),
    button(h, "Restore", Message.OpenedRestore({ id }), { kind: "small", busy }),
  );

const fileWindow = (
  h: H,
  model: { readonly file: File | null; readonly key: string; readonly error: string | null },
  sending: boolean,
) =>
  serviceDialog(
    h,
    { service: null, title: "Restore from a file", progress: null, close: Message.Closed() },
    h.form
      .key("form")
      .class("form")
      .on("submit", Message.SentFile(), { preventDefault: true })
      .children(
        h.p
          .class("muted")
          .children("Choose a backup that you downloaded from this Farstep or from another one."),
        h.label.class("button ctx-upload backup-file").children(
          icon(h, "file", 15),
          model.file === null
            ? "Choose a file"
            : `${model.file.name}, ${sizeText(model.file.size)}`,
          h.input
            .attr("type", "file")
            .attr("accept", BACKUP_FILE_END)
            .class("ctx-file-input")
            .value("")
            .on("change", ({ files }) => Message.PickedFile({ files })),
        ),
        h.label.class("field").children(
          h.span.class("field-label small").children("Recovery key of that Farstep"),
          h.input
            .class("backup-key-input")
            .attr("type", "text")
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .value(model.key)
            .on("input", ({ value }) => Message.TypedKey({ key: value })),
        ),
        model.error === null
          ? null
          : h.p.key("error").class("bad").attr("role", "alert").children(model.error),
        h.div.class("form-actions").children(
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(sending || model.file === null || model.key.trim() === "")
            .children(sending ? "Sending the file" : "Continue"),
        ),
      ),
  );

const restoreWindow = (h: H, { at, id }: Backup, error: string | null, busy: boolean) =>
  serviceDialog(
    h,
    {
      service: null,
      title: `Go back to ${dayText(at)}?`,
      progress: null,
      close: Message.Closed(),
    },
    h.p.key("replaces").children(RESTORE_REPLACES),
    h.p.key("keeps").children(RESTORE_KEEPS),
    error === null ? null : h.p.key("error").class("bad").attr("role", "alert").children(error),
    h.div
      .key("actions")
      .class("form-actions")
      .children(
        button(h, "Restore", Message.Asked({ ask: BackupAsk.cases.Restore.make({ id }) }), {
          kind: "danger",
          busy,
        }),
        button(h, "Cancel", Message.Closed()),
      ),
  );

/** Settings > General > Backups. */
export const BackupsSection = Html.component({
  name: "BackupsSection",
  model: Schema.Struct({
    state: Schema.NullOr(BackupState),
    error: Schema.NullOr(Schema.String),
    /** The recovery key, while it is in view. */
    shown: Schema.NullOr(Schema.String),
    copied: Schema.Boolean,
    window: Window,
    file: Schema.NullOr(Schema.instanceOf(File)),
    key: Schema.String,
  }),
  message: Message,
})
  .make({
    init: ($) =>
      $.set({
        state: null,
        error: null,
        shown: null,
        copied: false,
        window: null,
        file: null,
        key: "",
      }).run(GetBackups.make({}).pipe(Command.map((state) => Message.Loaded({ state })))),
    update: {
      Ticked: ($) =>
        $.run(GetBackups.make({}).pipe(Command.map((state) => Message.Loaded({ state })))),
      // Nothing for one moment is no reason to take the section away.
      Loaded: ($, { state }) => (state === null ? $ : $.evolve({ state })),
      Asked: ($, { ask }) =>
        $.evolve({ error: null }).run(
          AskBackup.make({ ask }).pipe(Command.map((answer) => Message.Answered({ answer }))),
        ),
      Answered: ($, { answer }) =>
        "refused" in answer
          ? $.evolve({ error: answer.refused })
          : $.evolve({
              state: answer.state,
              error: answer.problem ?? null,
              shown: answer.key ?? null,
              copied: false,
              window: (now) => (answer.problem === undefined ? null : now),
            }),
      ClickedSave: ($, { id }) =>
        $.evolve({ error: null }).run(
          SaveBackup.make({ id }).pipe(Command.map((problem) => Message.Saved({ problem }))),
        ),
      Saved: ($, { problem }) => $.evolve({ error: problem }),
      ClickedCopy: ($) =>
        $.evolve({ copied: true }).run(
          CopyText.make({ text: $.model.shown ?? "" }).pipe(Command.asNoop),
        ),
      HidKey: ($) => $.evolve({ shown: null }),
      OpenedRestore: ($, { id }) => $.evolve({ window: { id }, error: null }),
      OpenedFile: ($) => $.evolve({ window: "file", error: null, file: null, key: "" }),
      Closed: ($) => $.evolve({ window: null, error: null }),
      PickedFile: ($, { files }) => $.evolve({ file: files[0] ?? null, error: null }),
      TypedKey: ($, { key }) => $.evolve({ key }),
      SentFile: ($) =>
        $.model.file === null
          ? $
          : $.evolve({ error: null }).run(
              SendBackup.make({ file: $.model.file, key: $.model.key }).pipe(
                Command.map((answer) => Message.Sent({ answer })),
              ),
            ),
      Sent: ($, { answer }) => {
        if ("refused" in answer) return $.evolve({ error: answer.refused });

        const { id, problem, state } = answer;

        return problem === undefined && id !== undefined
          ? $.evolve({ state, window: { id }, file: null, key: "" })
          : $.evolve({ state, error: problem ?? null });
      },
    },
    subscriptions: ({ model }) => [
      model.state?.job?.problem === null &&
        Subscription.make(
          "job",
          Stream.tick("1500 millis").pipe(Stream.drop(1), Stream.as(Message.Ticked())),
        ),
    ],
    view: (h, model) => {
      const { state, window } = model;

      // Not the person who set this Farstep up, or a server from before this.
      if (state === null) return h.div.class("update-none");

      const working = state.job !== null && state.job.problem === null;
      const busy = h.isRunning(AskBackup) || h.isRunning(SaveBackup);

      const picked =
        window === null || window === "file"
          ? undefined
          : state.backups.find(({ id }) => id === window.id);

      return settingsSection(
        h,
        "Backups",
        nowRow(h, state, busy),
        settingsRow(
          h,
          { key: "daily", label: "Back up every day", sub: "The newest 7 are kept." },
          toggle(
            h,
            "Back up every day",
            state.daily,
            Message.Asked({ ask: BackupAsk.cases.Daily.make({ on: !state.daily }) }),
          ),
        ),
        ...keyRows(h, state, model.shown, model.copied),
        settingsRow(
          h,
          {
            key: "file",
            label: "Restore from a file",
            sub: "To move to this Farstep from another one, or to go back.",
          },
          button(h, "Choose a file", Message.OpenedFile(), { busy: working }),
        ),
        ...state.backups.map((backup) => backupRow(h, backup, busy || working)),
        model.error === null || window !== null
          ? null
          : h.p.key("error").class("st-note bad").attr("role", "alert").children(model.error),
        window === "file" ? fileWindow(h, model, h.isRunning(SendBackup)) : null,
        picked === undefined ? null : restoreWindow(h, picked, model.error, busy),
      );
    },
  })
  .pipe(Component.provide([GetBackups.layer, AskBackup.layer, SaveBackup.layer, SendBackup.layer]));

const PageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Looked: { found: Schema.Union([Schema.Literals(["ended", "going"]), BackupState]) },
  Asked: { ask: BackupAsk },
  Answered: { answer: Answer },
});

/** In place of the whole app, while a restore replaces all that it would show. */
export const RestoringPage = Html.component({
  name: "RestoringPage",
  model: Schema.Struct({ state: Schema.NullOr(BackupState), error: Schema.NullOr(Schema.String) }),
  message: PageMessage,
})
  .make({
    init: ($) =>
      $.set({ state: null, error: null }).run(
        LookAtRestore.make({}).pipe(Command.map((found) => PageMessage.Looked({ found }))),
      ),
    update: {
      Ticked: ($) =>
        $.run(LookAtRestore.make({}).pipe(Command.map((found) => PageMessage.Looked({ found })))),
      Looked: ($, { found }) => {
        if (found === "ended") return $.run(Reload.make({}).pipe(Command.asNoop));

        return found === "going" ? $ : $.evolve({ state: found });
      },
      Asked: ($, { ask }) =>
        $.evolve({ error: null }).run(
          AskBackup.make({ ask }).pipe(Command.map((answer) => PageMessage.Answered({ answer }))),
        ),
      Answered: ($, { answer }) =>
        "refused" in answer
          ? $.evolve({ error: answer.refused })
          : $.evolve({ state: answer.state, error: answer.problem ?? null }),
    },
    subscriptions: () => [
      Subscription.make(
        "look",
        Stream.tick("1500 millis").pipe(Stream.drop(1), Stream.as(PageMessage.Ticked())),
      ),
    ],
    view: (h, model) => {
      const job = model.state?.job ?? null;
      const problem = job?.problem ?? null;
      const busy = h.isRunning(AskBackup);

      return h.div.class("gate").children(
        h.div.class("gate-card").children(
          h.h1.children(
            problem === null ? "Farstep is being restored" : "The restore stopped halfway",
          ),
          h.p
            .class("muted")
            .attr("role", "status")
            .children(
              problem ??
                "A backup is put back. This can take some minutes, and this page opens again by itself.",
            ),
          job === null || problem !== null
            ? null
            : h.p.key("step").class("restore-step").children(spinner(h, 15), jobText(job)),
          problem === null
            ? null
            : h.p
                .key("next")
                .class("muted")
                .children(
                  "Try again first. If it stops again, put back the backup that was made before the restore.",
                ),
          model.error === null
            ? null
            : h.p.key("error").class("bad").attr("role", "alert").children(model.error),
          problem === null
            ? null
            : h.div
                .key("actions")
                .class("form-actions")
                .children(
                  h.button
                    .class("button button-primary")
                    .attr("type", "button")
                    .disabled(busy)
                    .on("click", PageMessage.Asked({ ask: BackupAsk.cases.Again.make({}) }))
                    .children("Try again"),
                  h.button
                    .class("button")
                    .attr("type", "button")
                    .disabled(busy)
                    .on("click", PageMessage.Asked({ ask: BackupAsk.cases.PutBack.make({}) }))
                    .children("Put back what was here"),
                ),
        ),
      );
    },
  })
  .pipe(Component.provide([LookAtRestore.layer, AskBackup.layer]));
