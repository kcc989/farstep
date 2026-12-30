import {
  BACKUP_PATH,
  BackupAnswer,
  BackupAsk,
  BackupState,
  isQuiet,
  RESTORING_HEADER,
  UPLOAD_PART,
} from "@farstep/contract/Backup";
import { PUSH_PATH } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import * as Session from "./Session.ts";

/** Backups of the deployment (docs/backups.md). HTTP, as the bytes are. */

const send = (path: string, init: RequestInit = {}) =>
  Session.accessAwareFetch(`${Session.apiUrl()}${path}`, {
    ...init,
    headers: Session.apiHeaders(),
  });

const NO_ANSWER = "Farstep did not answer. Try again.";

const ask = async (what: BackupAsk) => {
  const response = await send(BACKUP_PATH, {
    method: "POST",
    body: JSON.stringify(Schema.encodeSync(BackupAsk)(what)),
  });

  if (!response.ok) throw new Error(`${BACKUP_PATH}: ${response.status}`);

  return Schema.decodeUnknownSync(BackupAnswer)(await response.json());
};

const refused = Schema.Struct({ refused: Schema.String });

/** Null: this person has no backups to see, or the server is from before them. */
export class GetBackups extends Command.Service<GetBackups>()("farstep/GetBackups", {
  args: {},
  success: Schema.NullOr(BackupState),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.tryPromise(async () => {
        const response = await send(BACKUP_PATH);

        if (!response.ok) return null;

        const state = Schema.decodeUnknownSync(BackupState)(await response.json());

        // From here on nothing else answers.
        if (state.job !== null && !isQuiet(state.job)) Session.noteRestoring();

        return state;
      }).pipe(Effect.orElseSucceed(() => null)),
    ),
  );
}

export class AskBackup extends Command.Service<AskBackup>()("farstep/AskBackup", {
  args: { ask: BackupAsk },
  success: Schema.Union([BackupAnswer, refused]),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ ask: what }) =>
      Effect.tryPromise(() => ask(what)).pipe(Effect.orElseSucceed(() => ({ refused: NO_ANSWER }))),
    ),
  );
}

/** Saves a backup as a file. The browser gets it by a link that works for some minutes. */
export class SaveBackup extends Command.Service<SaveBackup>()("farstep/SaveBackup", {
  args: { id: Schema.String },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ id }) =>
      Effect.tryPromise(async () => {
        const { path, problem } = await ask(BackupAsk.cases.Download.make({ id }));

        if (path === undefined) return problem ?? NO_ANSWER;

        globalThis.location.assign(`${Session.apiUrl()}${path}`);

        return null;
      }).pipe(Effect.orElseSucceed(() => NO_ANSWER)),
    ),
  );
}

/** Sends a backup file, and opens it with the key. The answer has the id of the backup. */
export class SendBackup extends Command.Service<SendBackup>()("farstep/SendBackup", {
  args: { file: Schema.instanceOf(File), key: Schema.String },
  success: Schema.Union([BackupAnswer, refused]),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ file, key }) =>
      Effect.tryPromise(async () => {
        const given = await ask(BackupAsk.cases.Upload.make({ bytes: file.size }));
        const { id } = given;

        if (id === undefined) return given;

        for (let number = 0; number * UPLOAD_PART < file.size; number++) {
          const response = await send(`${BACKUP_PATH}/upload/${id}/${number}`, {
            method: "PUT",
            body: file.slice(number * UPLOAD_PART, (number + 1) * UPLOAD_PART),
          });

          if (!response.ok) return { refused: "The file did not arrive. Try again." };
        }

        return { ...(await ask(BackupAsk.cases.Uploaded.make({ id, key }))), id };
      }).pipe(Effect.orElseSucceed(() => ({ refused: NO_ANSWER }))),
    ),
  );
}

/** Asks again until the restore ends. For someone who may not see backups there is no job to show. */
export class LookAtRestore extends Command.Service<LookAtRestore>()("farstep/LookAtRestore", {
  args: {},
  success: Schema.Union([Schema.Literals(["ended", "going"]), BackupState]),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.tryPromise(async () => {
        const response = await send(BACKUP_PATH);

        if (response.ok) {
          const state = Schema.decodeUnknownSync(BackupState)(await response.json());

          return state.job === null || isQuiet(state.job) ? ("ended" as const) : state;
        }

        const other = await send(PUSH_PATH);

        return other.headers.get(RESTORING_HEADER) === null && other.status < 500
          ? ("ended" as const)
          : ("going" as const);
      }).pipe(Effect.orElseSucceed(() => "going" as const)),
    ),
  );
}
