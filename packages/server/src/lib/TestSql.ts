import { DatabaseSync } from "node:sqlite";
import type { SqlLike } from "./Auth.ts";

/** SqlStorage's exec, on node:sqlite. */
export const memorySql = (): SqlLike => {
  const db = new DatabaseSync(":memory:");

  return {
    exec: (query, ...bindings) => {
      const statement = db.prepare(query);

      const params = bindings.map((value) =>
        value instanceof ArrayBuffer ? new Uint8Array(value) : value,
      );

      if (statement.columns().length > 0) {
        const rows = statement.all(...params);

        // SAFETY: node:sqlite returns the same scalar kinds SqlStorage does.
        const out = rows.map((row) => ({ ...row })) as Array<Record<string, SqlStorageValue>>;

        return { toArray: () => out, rowsWritten: 0 };
      }

      const result = statement.run(...params);

      return { toArray: () => [], rowsWritten: Number(result.changes) };
    },
  };
};
