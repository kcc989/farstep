/* oxlint-disable anti-slop/no-unknown-returns, anti-slop/no-unknown-parameters, anti-slop/no-known-value-widening, anti-slop/no-runtime-typeof -- a copy of a storage holds any value that a Durable Object can keep; nothing here knows its type. */
import { gzipSync } from "node:zlib";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

/**
 * A Durable Object's whole storage as lines of JSON, and back. It knows no key and no table of
 * Farstep, so new ones are in the backup by themselves.
 *
 * `read` runs in one go, with no wait in it: nothing else can write in between, so the copy is of
 * one moment. Only a storage that is larger than `AT_ONCE` when packed takes more than one call.
 */

type Value = string | number | null | ArrayBuffer;

export interface StorageLike {
  readonly sql: {
    exec(
      query: string,
      ...bindings: Array<Value>
    ): { toArray(): ReadonlyArray<Record<string, SqlStorageValue>> };
  };
  readonly kv: {
    list(options: {
      readonly start?: string;
      readonly limit?: number;
    }): Iterable<[string, unknown]>;
    put(key: string, value: unknown): void;
    delete(key: string): unknown;
  };
  transactionSync<T>(run: () => T): T;
}

/** The timers of alchemy: a copy starts no work by itself. And the code that a chat keeps to read. */
const LEFT_OUT = /^(?:_cf_|sqlite_|alchemy_|code_(?:repos|files|blobs)$)/;

const PART = 8 * 1024 * 1024;

/** With one more part it is still less than the 32 MB of a call between objects. */
export const AT_ONCE = 16 * 1024 * 1024;

/** One value can have 2 MB, and a page is in memory at once. */
const PAGE = 25;

/** Where the next call goes on: a source (0 is the key-value part), and its place in it. */
export interface Cursor {
  readonly source: number;
  readonly after: string | number | null;
}

export interface Copied {
  /** Packed lines. */
  readonly parts: ReadonlyArray<Uint8Array>;
  readonly next: Cursor | null;
}

/* ---------- values ---------- */

const bytesText = (bytes: Uint8Array) => ({ $: "bytes", v: Base64.encode(bytes) });

/** What JSON cannot hold gets a mark. An object of its own is marked too, so no key is a mark. */
export const pack = (value: unknown): unknown => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;

  if (typeof value === "number")
    return Number.isFinite(value) ? value : { $: "number", v: String(value) };

  if (value === undefined) return { $: "undefined" };

  if (typeof value === "bigint") return { $: "bigint", v: String(value) };

  if (value instanceof Date) return { $: "date", v: value.getTime() };

  if (value instanceof ArrayBuffer) return { ...bytesText(new Uint8Array(value)), $: "buffer" };

  if (value instanceof Uint8Array) return bytesText(value);

  if (Array.isArray(value)) return value.map(pack);

  if (value instanceof Map) return { $: "map", v: [...value].map(([k, v]) => [pack(k), pack(v)]) };

  if (value instanceof Set) return { $: "set", v: [...value].map(pack) };

  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    return { $: "object", v: Object.entries(value).map(([k, v]) => [k, pack(v)]) };

  // Better no backup than one that lost something without a word.
  throw new Error(
    `A stored value of the kind ${Object.prototype.toString.call(value)} cannot be backed up.`,
  );
};

interface Marked {
  readonly $: string;
  // oxlint-disable-next-line typescript/no-explicit-any -- the mark says what it is.
  readonly v: any;
}

const bytesOf = (text: string) => new Uint8Array(Result.getOrThrow(Base64.decode(text)));

export const unpack = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(unpack);

  if (value === null || typeof value !== "object") return value;

  // SAFETY: `pack` wrote each object of these lines.
  const { $, v } = value as Marked;

  switch ($) {
    case "number":
      return Number(v);
    case "undefined":
      return undefined;
    case "bigint":
      return BigInt(v);
    case "date":
      return new Date(v);
    case "buffer":
      return bytesOf(v).buffer;
    case "bytes":
      return bytesOf(v);
    case "map":
      return new Map(unpackPairs(v));
    case "set":
      return new Set(v.map(unpack));
    case "object":
      return Object.fromEntries(unpackPairs(v));
    default:
      throw new Error(`The backup has a value of an unknown kind: ${$}`);
  }
};

const unpackPairs = (pairs: ReadonlyArray<readonly [unknown, unknown]>): Array<[string, unknown]> =>
  // SAFETY: a key of an object is a string; one of a Map can be another value, and Map takes it.
  pairs.map(([k, v]) => [unpack(k) as string, unpack(v)]);

/* ---------- reading ---------- */

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

const textAt = (row: Record<string, SqlStorageValue>, key: string) => {
  const value = row[key];

  return typeof value === "string" ? value : "";
};

const schemaOf = ({ sql }: StorageLike) => {
  const all = sql
    .exec("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid")
    .toArray()
    .map((row) => ({
      type: textAt(row, "type"),
      name: textAt(row, "name"),
      sql: textAt(row, "sql"),
    }))
    .filter(({ name }) => !LEFT_OUT.test(name));

  const tables = all.filter(({ type }) => type === "table");

  return {
    tables,
    // On a table that is left out, they are left out too.
    rest: sql
      .exec(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type <> 'table' AND sql IS NOT NULL ORDER BY rowid",
      )
      .toArray()
      .filter((row) => tables.some(({ name }) => name === textAt(row, "tbl_name")))
      .map((row) => textAt(row, "sql")),
  };
};

type Line = readonly [string, ...ReadonlyArray<unknown>];

type Place = Cursor["after"];

/** The next rows of a source, each with the place after it. None: the source is at its end. */
const page = (
  storage: StorageLike,
  table: ReturnType<typeof schemaOf>["tables"][number] | null,
  after: Place,
): ReadonlyArray<readonly [Line, Place]> => {
  if (table === null)
    return Array.from(
      storage.kv.list({
        limit: PAGE,
        ...(after === null ? undefined : { start: `${after}\0` }),
      }),
      ([key, value]) => [["k", key, pack(value)], key],
    );

  const name = quoted(table.name);

  // With no row number, the place is a count. Its rows come in the order of its key.
  if (/\bWITHOUT\s+ROWID\b/i.test(table.sql)) {
    const from = Number(after ?? 0);

    return storage.sql
      .exec(`SELECT * FROM ${name} LIMIT ? OFFSET ?`, PAGE, from)
      .toArray()
      .map((row, index) => [["r", table.name, pack({ ...row })], from + index + 1]);
  }

  return storage.sql
    .exec(
      `SELECT rowid AS "farstep_row", * FROM ${name} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
      Number(after ?? Number.MIN_SAFE_INTEGER),
      PAGE,
    )
    .toArray()
    .map(({ farstep_row: number, ...row }) => [
      ["r", table.name, pack(row), number],
      Number(number),
    ]);
};

export const read = (storage: StorageLike, from: Cursor | null): Copied => {
  const schema = schemaOf(storage);
  const parts: Array<Uint8Array> = [];
  let cursor = from ?? { source: 0, after: null };
  let lines: Array<string> = [];
  let size = 0;
  let packed = 0;

  const flush = () => {
    if (lines.length === 0) return;

    const part = new Uint8Array(gzipSync(lines.join("\n")));

    parts.push(part);
    packed += part.length;
    lines = [];
    size = 0;
  };

  const add = (line: Line) => {
    const text = JSON.stringify(line);

    lines.push(text);
    size += text.length;

    if (size >= PART) flush();
  };

  while (cursor.source <= schema.tables.length) {
    const table = schema.tables[cursor.source - 1] ?? null;

    if (table !== null && cursor.after === null) add(["t", table.name, table.sql]);

    const rows = page(storage, table, cursor.after);

    for (const [line, after] of rows) {
      add(line);
      cursor = { source: cursor.source, after };

      if (packed >= AT_ONCE) {
        flush();

        return { parts, next: cursor };
      }
    }

    if (rows.length === 0) cursor = { source: cursor.source + 1, after: null };
  }

  // After the rows: a trigger can refuse them, and an index is made faster at the end.
  for (const sql of schema.rest) add(["x", sql]);

  flush();

  return { parts, next: null };
};

/* ---------- writing ---------- */

const clear = (storage: StorageLike) => {
  // From the last one: a table can point to one that was made before it.
  const tables = storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid DESC")
    .toArray()
    .map((row) => textAt(row, "name"))
    .filter((name) => !/^(?:_cf_|sqlite_|alchemy_)/.test(name));

  for (const name of tables) storage.sql.exec(`DROP TABLE ${quoted(name)}`);

  for (;;) {
    const keys = [...storage.kv.list({ limit: PAGE })].map(([key]) => key);

    if (keys.length === 0) return;

    for (const key of keys) storage.kv.delete(key);
  }
};

/** Put one part of the lines into the storage. The first part takes away all that was there. */
export const write = (storage: StorageLike, text: string, first: boolean) =>
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys = ON");

    if (first) clear(storage);

    for (const line of text.split("\n")) {
      if (line === "") continue;

      // SAFETY: `read` wrote these lines, and the file's seal says that nobody changed them.
      const [kind, ...rest] = JSON.parse(line) as [string, ...Array<unknown>];

      switch (kind) {
        case "k":
          storage.kv.put(String(rest[0]), unpack(rest[1]));
          break;
        case "t":
          storage.sql.exec(String(rest[1]));
          break;
        case "x":
          storage.sql.exec(String(rest[0]));
          break;
        case "r": {
          // SAFETY: the values of a row are what SQLite gave.
          const row = Object.entries(unpack(rest[1]) as Record<string, Value>);
          const number = rest[2];

          const columns = [
            ...(typeof number === "number" ? ["rowid"] : []),
            ...row.map(([name]) => quoted(name)),
          ];

          storage.sql.exec(
            `INSERT INTO ${quoted(String(rest[0]))} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
            ...(typeof number === "number" ? [number] : []),
            ...row.map(([, value]) => value),
          );
          break;
        }

        default:
          throw new Error(`The backup has a line of an unknown kind: ${kind}`);
      }
    }
  });
