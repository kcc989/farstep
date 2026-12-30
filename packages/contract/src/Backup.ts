import * as Schema from "effect/Schema";

/**
 * Backups of a whole deployment (docs/backups.md). HTTP and not an RPC: a backup is a file.
 *
 * - GET `/backup`: a `BackupState`
 * - POST `/backup` with a `BackupAsk`: a `BackupAnswer`
 * - PUT `/backup/upload/<id>/<part>`: the next `UPLOAD_PART` bytes of a backup file
 * - GET `/backup/file/<ticket>`: the file, with the ticket of a `Download`
 *
 * Only the person who claimed the deployment may use them.
 */
export const BACKUP_PATH = "/backup";

/** Set on each refusal while a restore replaces the data. */
export const RESTORING_HEADER = "x-farstep-restoring";

export const UPLOAD_PART = 16 * 1024 * 1024;

export const BACKUP_FILE_END = ".farstep-backup";

/**
 * - manual: a person asked for it
 * - daily: made by itself
 * - before: made right before a restore, from what the restore replaces
 * - uploaded: a file that came from outside
 */
export const BackupKind = Schema.Literals(["manual", "daily", "before", "uploaded"]);

export type BackupKind = typeof BackupKind.Type;

export const Backup = Schema.Struct({
  id: Schema.String,
  kind: BackupKind,
  /** When its data was read, in epoch milliseconds. */
  at: Schema.Number,
  bytes: Schema.Number,
});

export type Backup = typeof Backup.Type;

/** What a restore or a backup does now. */
export const BackupStep = Schema.Literals(["read", "check", "before", "clear", "write", "finish"]);

export type BackupStep = typeof BackupStep.Type;

export const BackupJob = Schema.Struct({
  kind: Schema.Literals(["backup", "restore"]),
  step: BackupStep,
  /** From 0 to 1, of this step. */
  part: Schema.Number,
  startedAt: Schema.Number,
  /** Why it stopped. Null: it goes on. */
  problem: Schema.NullOr(Schema.String),
  /** A restore that stopped halfway: the data is mixed until it is tried again or put back. */
  halfway: Schema.Boolean,
});

export type BackupJob = typeof BackupJob.Type;

export const BackupState = Schema.Struct({
  backups: Schema.Array(Backup),
  daily: Schema.Boolean,
  /** The person said that they saved the recovery key. */
  keySaved: Schema.Boolean,
  job: Schema.NullOr(BackupJob),
  /** The last restore that ended well: when, and from the data of which time. */
  restored: Schema.NullOr(Schema.Struct({ at: Schema.Number, from: Schema.Number })),
});

export type BackupState = typeof BackupState.Type;

export const BackupAsk = Schema.TaggedUnion({
  Make: {},
  Daily: { on: Schema.Boolean },
  /** Show the recovery key. */
  Key: {},
  KeySaved: {},
  Remove: { id: Schema.String },
  Download: { id: Schema.String },
  /** A file of this many bytes comes in parts. */
  Upload: { bytes: Schema.Number },
  /** All parts are there. The key must open the file. */
  Uploaded: { id: Schema.String, key: Schema.String },
  Restore: { id: Schema.String },
  /** Go on with a job that stopped. */
  Again: {},
  /** After a restore that stopped halfway: put back what was there before it. */
  PutBack: {},
  /** Forget a job that stopped before it changed anything. */
  Dismiss: {},
});

export type BackupAsk = typeof BackupAsk.Type;

export const BackupAnswer = Schema.Struct({
  /** Why it was refused, for the person. */
  problem: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
  /** Of an upload. */
  id: Schema.optionalKey(Schema.String),
  /** Of a download, after the address of the Api. */
  path: Schema.optionalKey(Schema.String),
  state: BackupState,
});

export type BackupAnswer = typeof BackupAnswer.Type;

export const stepText: Record<BackupStep, string> = {
  read: "Reading your data",
  check: "Checking the backup file",
  before: "Making a backup of what is here now",
  clear: "Stopping the agents",
  write: "Putting the data back",
  finish: "Finishing",
};

export const kindText: Record<BackupKind, string> = {
  manual: "Made by you",
  daily: "Daily",
  before: "Before a restore",
  uploaded: "From a file",
};

export const sizeText = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : bytes < 1_000_000_000
      ? `${(bytes / 1_000_000).toFixed(1)} MB`
      : `${(bytes / 1_000_000_000).toFixed(1)} GB`;

/** What a person must know before a restore. Said in the window that asks for it. */
export const RESTORE_REPLACES =
  "Everything after that is replaced: chats, projects, files, code that is stored in Farstep, settings and people. Agents stop, and work that they did not push is lost. Code on GitHub or another Git host does not change.";

export const RESTORE_KEEPS =
  "Farstep first makes a backup of what is here now, so you can go back. Nobody can use Farstep while it works.";

/** The steps in which the data is still whole, so everyone can work on. */
export const isQuiet = ({ halfway, step }: BackupJob) =>
  !halfway && (step === "read" || step === "check" || step === "before");
