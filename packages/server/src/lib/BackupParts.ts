import * as Effect from "effect/Effect";
import * as StorageCopy from "./StorageCopy.ts";

/** What each Durable Object with data does for a backup and a restore (Backups.ts, docs/backups.md). */
export const make = ({ raw }: { readonly raw: DurableObjectState }) => ({
  copyStorage: (from: StorageCopy.Cursor | null) =>
    Effect.sync(() => StorageCopy.read(raw.storage, from)),

  writeStorage: (text: string, first: boolean) =>
    Effect.sync(() => StorageCopy.write(raw.storage, text, first)),

  wipeStorage: () =>
    Effect.promise(async () => {
      await raw.storage.deleteAlarm();
      await raw.storage.deleteAll();
    }),

  /** The object starts again from its storage. The call itself fails: its caller expects that. */
  startAgain: () => Effect.sync(() => raw.abort("farstep: the storage was replaced")),
});
