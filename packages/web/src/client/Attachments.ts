import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  Attachment,
  attachmentPath,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  PASTED_TEXT_LIMIT,
} from "@farstep/contract/Thread";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Command, Query } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { Answering, keepAnswering, keepDraft, readDraft } from "./Drafts.ts";
import { SendResult } from "./Feeds.ts";
import { readFile } from "./Files.ts";
import { FilesTag, ProjectsTag, ThreadsTag } from "./Rpc.ts";
import * as Session from "./Session.ts";
import { giveBack } from "./Words.ts";

/**
 * A file the person added to the composer and has not sent yet. The `File`
 * stays out of the Model: it waits here, by id, until the message is sent.
 */
export const StagedFile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Number,
  contentType: Schema.String,
  /** Where the file is already stored, when it comes from a message that was taken back. */
  stored: Schema.optionalKey(Schema.String),
});

export type StagedFile = typeof StagedFile.Type;

const staged = new Map<string, File>();

const STAGED = "staged:";

/** A file in the composer as an attachment, so that it shows and opens as a sent one does. */
export const attachmentOf = (file: StagedFile): Attachment => ({
  // The name at the end says how the file shows, as in storage.
  path: file.stored ?? `${STAGED}${file.id}/${file.name}`,
  name: file.name,
  contentType: file.contentType,
  size: file.size,
});

/** A file that waits in the composer is not in storage: there is nothing to download. */
export const isStored = ({ path }: Attachment) => !path.startsWith(STAGED);

/** The bytes of an attachment: from the composer before it is sent, else from storage. */
export const readAttachment = (
  projectId: string,
  path: string,
  as?: Readonly<Record<string, string>>,
) =>
  Effect.suspend((): ReturnType<typeof readFile> => {
    const waiting = path.startsWith(STAGED)
      ? staged.get(path.slice(STAGED.length).split("/")[0] ?? "")
      : undefined;

    return waiting === undefined ? readFile(projectId, path, as) : Effect.succeed(waiting);
  });

/** A failure that names its own error class is for the console, not for the person. */
const isTechnical = (text: string) => /^\w*Error\b|\bTransport error\b/.test(text);

/** A failure as one line for the composer. */
const reasonOf = <E>(error: E) =>
  Predicate.isString(error) && error !== "" && !isTechnical(error)
    ? error
    : Predicate.hasProperty(error, "message") &&
        Predicate.isString(error.message) &&
        error.message !== "" &&
        !isTechnical(error.message)
      ? error.message
      : "Try again.";

const fileUrl = (projectId: string, path: string) =>
  `${Session.apiUrl()}/files/${encodeURIComponent(projectId)}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

const authorization = () => Session.apiHeaders();

/** Pasted screenshots come as "image.png"; give each its own name. */
const nameOf = (file: File, index: number) =>
  file.name === "" || file.name === "image.png"
    ? `pasted-${Date.now()}-${index}.${file.type.split("/")[1] ?? "png"}`
    : file.name;

/** "Pasted text.txt", then "Pasted text 2.txt": two pastes on one message stay apart. */
const pastedName = (taken: ReadonlyArray<string>) => {
  let name = "Pasted text.txt";

  for (let count = 2; taken.includes(name); count += 1) name = `Pasted text ${count}.txt`;

  return name;
};

/**
 * What a paste in the composer adds as files: the files it holds, or a long text as one file.
 * Empty when the text goes in the box: it is short, it is part of a `!` command, which takes no
 * files, or the message has no room for one more file.
 */
export const filesOfPaste = (
  pasted: { readonly text: string; readonly files: ReadonlyArray<File> },
  draft: string,
  waiting: ReadonlyArray<StagedFile>,
): ReadonlyArray<File> => {
  if (pasted.files.length > 0) return pasted.files;

  if (
    pasted.text.length <= PASTED_TEXT_LIMIT ||
    draft.trimStart().startsWith("!") ||
    waiting.length >= MAX_ATTACHMENTS
  )
    return [];

  const name = pastedName(waiting.map((file) => file.name));

  return [new File([pasted.text], name, { type: "text/plain" })];
};

export const StageResult = Schema.Struct({
  files: Schema.Array(StagedFile),
  error: Schema.NullOr(Schema.String),
});

/** Keep files for the next message. Over-large files and files past the limit are left out. */
export const StageFiles = Command.make(
  "farstep/StageFiles",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      already: Schema.Number,
    },
  },
  ({ files, already }) =>
    Effect.sync((): typeof StageResult.Type => {
      const room = Math.max(0, MAX_ATTACHMENTS - already);
      const tooLarge = files.filter((file) => file.size > MAX_ATTACHMENT_BYTES);
      const fitting = files.filter((file) => file.size <= MAX_ATTACHMENT_BYTES);
      const kept = fitting.slice(0, room);

      const result = kept.map((file, index): StagedFile => {
        const id = crypto.randomUUID().slice(0, 8);

        staged.set(id, file);

        return {
          id,
          name: nameOf(file, index),
          size: file.size,
          contentType: file.type || "application/octet-stream",
        };
      });

      const error =
        tooLarge.length > 0
          ? `${tooLarge[0]?.name ?? "A file"} is over ${MAX_ATTACHMENT_BYTES / 1_000_000} MB.`
          : fitting.length > room
            ? `Attach at most ${MAX_ATTACHMENTS} files.`
            : null;

      return { files: result, error };
    }),
);

/** The files of a message that was taken back, for the composer. */
export const stagedAgain = (attachments: ReadonlyArray<Attachment>): ReadonlyArray<StagedFile> =>
  attachments.map((item) => ({
    id: item.path,
    name: item.name,
    size: item.size,
    contentType: item.contentType,
    stored: item.path,
  }));

/** Forget a staged file, as when the person removes it from the composer. */
export const UnstageFile = Command.make(
  "farstep/UnstageFile",
  { args: { file: StagedFile } },
  ({ file }) =>
    Effect.sync(() => {
      staged.delete(file.id);
    }),
);

/** Upload staged files into the thread's attachments folder. */
const upload = (projectId: string, threadId: string, files: ReadonlyArray<StagedFile>) =>
  Effect.forEach(
    files,
    (item) =>
      Effect.gen(function* () {
        if (item.stored !== undefined)
          return {
            path: item.stored,
            name: item.name,
            contentType: item.contentType,
            size: item.size,
          };

        const file = staged.get(item.id);

        if (file === undefined) return yield* Effect.fail(`${item.name} is no longer available.`);

        const path = attachmentPath(threadId, item.id, item.name);

        const response = yield* Effect.tryPromise(() =>
          fetch(fileUrl(projectId, path), {
            method: "PUT",
            headers: { ...authorization(), "content-type": item.contentType },
            body: file,
          }),
        ).pipe(Effect.mapError(() => `${item.name} was not uploaded.`));

        if (!response.ok) {
          const text = yield* Effect.tryPromise(() => response.text()).pipe(
            Effect.orElseSucceed(() => ""),
          );

          return yield* Effect.fail(text.trim() || `${item.name}: upload failed.`);
        }

        return { path, name: item.name, contentType: item.contentType, size: item.size };
      }),
    { concurrency: 3 },
  );

/** Upload the staged files, then send the message. The request ID makes a retried send land once. */
export class SendWithFiles extends Command.Service<SendWithFiles>()("farstep/SendWithFiles", {
  args: {
    projectId: Schema.String,
    threadId: ThreadId,
    text: Schema.String,
    files: Schema.Array(StagedFile),
    /** The message that it answers. */
    answering: Schema.optional(Schema.NullOr(Answering)),
    /** The server takes a message with the same id once. Missing: a new one. */
    requestId: Schema.optional(Schema.String),
  },
  success: SendResult,
  invalidates: () => [ThreadsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ projectId, threadId, text, files, answering = null, requestId }) =>
        Effect.gen(function* () {
          const attachments: ReadonlyArray<Attachment> = yield* upload(projectId, threadId, files);

          yield* client
            .SendMessage({
              threadId,
              text,
              requestId: requestId ?? crypto.randomUUID(),
              attachments: [...attachments],
              ...(answering !== null && { replyTo: answering.id }),
            })
            .pipe(
              // A dead connection gives no answer and no error.
              Effect.timeout("20 seconds"),
              Effect.retry({ times: 2, schedule: Schedule.exponential("300 millis") }),
              Effect.mapError(reasonOf),
            );

          for (const file of files) staged.delete(file.id);
        }).pipe(
          // The person may have opened another chat meanwhile: the text waits in this one.
          Effect.tapCause(() =>
            Effect.suspend(() =>
              readDraft(threadId) === ""
                ? Effect.andThen(keepDraft(threadId, text), keepAnswering(threadId, answering))
                : Effect.void,
            ),
          ),
          // A crash on the way (a bad answer from the Api, say) is a failed send, not a dead page.
          Effect.matchCause({
            onSuccess: () => ({ ok: true, error: null }),
            onFailure: (cause) => ({ ok: false, error: reasonOf(Cause.squash(cause)) }),
          }),
        );
    }),
  );
}

/**
 * Take a sent message back with all that came after it, and send another one in its place. A
 * command ends with its page, but from the first step on the old messages are gone: so the work
 * goes on without the page, and gives the text back itself when it fails.
 */
export class SendInstead extends Command.Service<SendInstead>()("farstep/SendInstead", {
  args: {
    projectId: Schema.String,
    threadId: ThreadId,
    /** The message that goes. */
    entryId: Schema.String,
    /** Bring a worker's files back too. */
    filesBack: Schema.Boolean,
    text: Schema.String,
    files: Schema.Array(StagedFile),
    requestId: Schema.String,
  },
  success: SendResult,
  invalidates: () => [ThreadsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ projectId, threadId, entryId, filesBack, text, files, requestId }) =>
        Effect.gen(function* () {
          let left = false;

          const work = client.RewindThread({ threadId, entryId, files: filesBack }).pipe(
            // A dead connection gives no answer and no error. To bring files back takes a while.
            Effect.timeout("2 minutes"),
            Effect.mapError(() => "The old message could not be taken back."),
            Effect.andThen(upload(projectId, threadId, files)),
            Effect.flatMap((attachments) =>
              client
                .SendMessage({ threadId, text, requestId, attachments: [...attachments] })
                .pipe(
                  Effect.timeout("20 seconds"),
                  Effect.retry({ times: 2, schedule: Schedule.exponential("300 millis") }),
                  Effect.mapError(reasonOf),
                ),
            ),
            Effect.matchCause({
              onSuccess: () => ({ ok: true, error: null }),
              onFailure: (cause) => ({ ok: false, error: reasonOf(Cause.squash(cause)) }),
            }),
            Effect.tap(({ ok }) => (left && !ok ? giveBack(threadId, text) : Effect.void)),
          );

          return yield* Effect.forkDetach(work).pipe(
            Effect.flatMap(Fiber.join),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                left = true;
              }),
            ),
          );
        });
    }),
  );
}

/**
 * Copies a thread up to an entry, and sends a message to the copy. When only the message fails, it
 * waits in the message box of the copy.
 */
export class GoOnInCopy extends Command.Service<GoOnInCopy>()("farstep/GoOnInCopy", {
  args: {
    threadId: ThreadId,
    upTo: Schema.NullOr(Schema.String),
    /** Null: the copy waits for a new message. */
    text: Schema.NullOr(Schema.String),
    files: Schema.Array(StagedFile),
  },
  success: Schema.Struct({ projectId: Schema.String, threadId: Schema.String }),
  error: Schema.String,
  invalidates: () => [ThreadsTag, ProjectsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ threadId, upTo, text, files }) =>
        Effect.gen(function* () {
          const copy = yield* client.ForkThread({ threadId, upTo }).pipe(Effect.mapError(reasonOf));

          if (text !== null)
            yield* upload(copy.projectId, copy.threadId, files).pipe(
              Effect.flatMap((attachments) =>
                client.SendMessage({
                  threadId: copy.threadId,
                  text,
                  requestId: crypto.randomUUID(),
                  attachments: [...attachments],
                }),
              ),
              Effect.catch(() => keepDraft(copy.threadId, text)),
            );

          return { projectId: copy.projectId, threadId: copy.threadId };
        });
    }),
  );
}

/** An object URL for an attached image, fetched with the session's token. */
export class AttachmentUrl extends Query.Service<AttachmentUrl>()("farstep/AttachmentUrl", {
  args: { projectId: ProjectId, path: Schema.String },
  success: Schema.String,
  error: Schema.String,
  staleTime: "1 hour",
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectId, path }) =>
      readAttachment(projectId, path).pipe(
        Effect.map((blob) => URL.createObjectURL(blob)),
        Effect.mapError(() => "not loaded"),
      ),
    ),
  );
}
