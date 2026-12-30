import * as Effect from "effect/Effect";
import type { SqlLike } from "./Auth.ts";

/**
 * The lists of a job of Backups.ts, in SQLite: a deployment can have many thousands of objects.
 *
 * - work: what is here now. `done`: it is copied (a backup) or erased (a restore).
 * - found: what the file of a restore has. `kept`: what is here now is newer, and stays.
 */

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS work (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, tip TEXT, done INTEGER NOT NULL DEFAULT 0, UNIQUE (kind, name))",
  "CREATE TABLE IF NOT EXISTS found (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, kept INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, UNIQUE (kind, name))",
];

export const OBJECT_KINDS = [
  "users",
  "owner",
  "project",
  "thread",
  "credential",
  "pipeline",
] as const;

export type ObjectKind = (typeof OBJECT_KINDS)[number];

export type Item = readonly [kind: string, name: string];

export interface Row {
  readonly id: number;
  readonly kind: string;
  readonly name: string;
}

const count = (value: SqlStorageValue | undefined) => Number(value ?? 0);

export const make = (sql: SqlLike) => {
  for (const statement of SCHEMA) sql.exec(statement);

  const list = (table: "work" | "found") => ({
    clear: Effect.sync(() => void sql.exec(`DELETE FROM ${table}`)),

    add: (items: ReadonlyArray<Item>) =>
      Effect.sync(() => {
        for (const [kind, name] of items)
          sql.exec(`INSERT OR IGNORE INTO ${table} (kind, name) VALUES (?, ?)`, kind, name);
      }),

    has: (kind: string, name: string) =>
      Effect.sync(
        () =>
          sql.exec(`SELECT 1 FROM ${table} WHERE kind = ? AND name = ?`, kind, name).toArray()
            .length > 0,
      ),

    /** The next one of these kinds that is not done. */
    next: (kinds: ReadonlyArray<string>) =>
      Effect.sync((): Row | null => {
        const row = sql
          .exec(
            `SELECT id, kind, name FROM ${table} WHERE done = 0 AND kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY id LIMIT 1`,
            ...kinds,
          )
          .toArray()[0];

        return row === undefined
          ? null
          : { id: count(row["id"]), kind: String(row["kind"]), name: String(row["name"]) };
      }),

    done: (id: number) =>
      Effect.sync(() => void sql.exec(`UPDATE ${table} SET done = 1 WHERE id = ?`, id)),

    allAgain: Effect.sync(() => void sql.exec(`UPDATE ${table} SET done = 0`)),

    /** From 0 to 1. */
    part: (kinds: ReadonlyArray<string>) =>
      Effect.sync(() => {
        const row = sql
          .exec(
            `SELECT count(*) AS total, sum(done) AS done FROM ${table} WHERE kind IN (${kinds.map(() => "?").join(", ")})`,
            ...kinds,
          )
          .toArray()[0];

        const total = count(row?.["total"]);

        return total === 0 ? 1 : count(row?.["done"]) / total;
      }),
  });

  return {
    work: {
      ...list("work"),

      /** Where the default branch of a repository stood when it was copied. */
      setTip: (id: number, tip: string | null) =>
        Effect.sync(() => void sql.exec("UPDATE work SET tip = ? WHERE id = ?", tip, id)),

      tipOf: (kind: string, name: string) =>
        Effect.sync(() => {
          const row = sql
            .exec("SELECT tip FROM work WHERE kind = ? AND name = ?", kind, name)
            .toArray()[0];

          const tip = row?.["tip"] ?? null;

          return tip === null ? null : String(tip);
        }),
    },

    found: {
      ...list("found"),

      keep: (kind: string, name: string) =>
        Effect.sync(
          () => void sql.exec("UPDATE found SET kept = 1 WHERE kind = ? AND name = ?", kind, name),
        ),

      isKept: (kind: string, name: string) =>
        Effect.sync(
          () =>
            sql
              .exec("SELECT 1 FROM found WHERE kept = 1 AND kind = ? AND name = ?", kind, name)
              .toArray().length > 0,
        ),
    },

    /** Before a second restore over a first one that stopped: all that both of them had can be here. */
    merge: Effect.sync(() => {
      sql.exec("INSERT OR IGNORE INTO work (kind, name) SELECT kind, name FROM found");
      sql.exec("UPDATE work SET done = 0");
      sql.exec("DELETE FROM found");
    }),
  };
};
