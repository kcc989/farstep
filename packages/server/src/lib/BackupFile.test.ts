import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import * as Auth from "./Auth.ts";
import * as BackupFile from "./BackupFile.ts";
import * as Crypto from "./Crypto.ts";
import * as History from "./History.ts";
import { reseal } from "./Reseal.ts";
import * as StorageCopy from "./StorageCopy.ts";
import { memorySql } from "./TestSql.ts";

const storage = () => {
  const values = new Map<string, unknown>();

  return {
    sql: memorySql(),
    kv: {
      list: ({ start = "", limit = Number.POSITIVE_INFINITY }) =>
        [...values]
          .filter(([key]) => key >= start)
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .slice(0, limit),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: (key) => values.delete(key),
    },
    transactionSync: (run) => run(),
  } satisfies StorageCopy.StorageLike;
};

const textOf = (part: Uint8Array) => gunzipSync(part).toString();

const copy = (from: ReturnType<typeof storage>, to: ReturnType<typeof storage>) => {
  const { parts } = StorageCopy.read(from, null);

  for (const [index, part] of parts.entries()) StorageCopy.write(to, textOf(part), index === 0);
};

const kept = ({ kv, sql }: StorageCopy.StorageLike) => ({
  values: [...kv.list({})],
  tables: ["user", "device", "events", "pairs"].map((table) =>
    sql.exec(`SELECT * FROM "${table}"`).toArray(),
  ),
  schema: sql.exec("SELECT name FROM sqlite_master ORDER BY name").toArray(),
});

it("copies a whole storage over another one, and nothing of the other stays", () => {
  const from = storage();

  Auth.migrate(from.sql);
  Auth.addMember(from.sql, { name: "Ada", email: "ada@example.com", role: "admin" });
  History.migrate(from.sql);

  for (let id = 1; id <= 60; id++)
    from.sql.exec(
      "INSERT INTO events (id, seq, kind, at, text) VALUES (?, ?, 'User', 1, ?)",
      id * 3,
      id,
      `line one\nline "two" ${id}`,
    );

  from.sql.exec("CREATE TABLE pairs (a TEXT, b BLOB, PRIMARY KEY (a)) WITHOUT ROWID");

  for (let n = 0; n < 60; n++) from.sql.exec("INSERT INTO pairs VALUES (?, ?)", `p${n}`, null);

  from.sql.exec("CREATE TABLE alchemy_alarm_callbacks (id TEXT)");

  for (let n = 0; n < 60; n++) from.kv.put(`key:${n}`, `{"n":${n}}`);

  from.kv.put("odd", {
    $: "bytes",
    v: [1n, new Date(5), new Uint8Array([1, 2]), undefined, new Map([["a", new Set([1])]])],
  });

  const to = storage();

  Auth.migrate(to.sql);
  Auth.addMember(to.sql, { name: "Eve", email: "eve@example.com", role: "admin" });
  to.kv.put("old", "gone");
  copy(from, to);

  const { schema, ...rest } = kept(from);

  expect(kept(to)).toEqual({
    ...rest,
    schema: schema.filter(({ name }) => !String(name).startsWith("alchemy_")),
  });
  expect(() => to.sql.exec("DELETE FROM events")).toThrow("append-only");
});

it("gives sealed values the new key wherever they are, and changes nothing else", async () => {
  const [old, own] = ["ab".repeat(32), "cd".repeat(32)];
  const seal = (text: string) => Effect.runPromise(Crypto.encrypt(Redacted.make(old), text));
  const [first, second, third] = await Promise.all(["one", "", "three".repeat(50)].map(seal));
  const inner = JSON.stringify({ token: second, about: `id\n${third}`, path: "a/b".repeat(20) });
  const text = JSON.stringify(["k", "x", { a: first, inner, raw: `client\n${first}` }]);
  const next = JSON.parse(await reseal(old, own, text));
  const nextInner = JSON.parse(next[2].inner);

  const open = (sealed: string) => Effect.runPromise(Crypto.opened(Redacted.make(own), sealed));

  expect(await open(next[2].a)).toBe("one");
  expect(await open(next[2].raw.split("\n")[1])).toBe("one");
  expect(await open(nextInner.token)).toBe("");
  expect(await open(nextInner.about.split("\n")[1])).toBe("three".repeat(50));
  expect(nextInner.path).toBe("a/b".repeat(20));
});

it("opens a frame only with its key, in its place and unchanged", async () => {
  const head = BackupFile.newHead(1);
  const key = BackupFile.newRecoveryKey();
  const seal = await BackupFile.sealOf(key, head);
  const body = new TextEncoder().encode("secret");

  const about = BackupFile.FrameHead.cases.File.make({
    key: "a",
    size: 6,
    offset: 0,
    contentType: null,
    custom: {},
  });

  const sealed = (await BackupFile.sealFrame(seal, 3, about, body)).slice(4);
  const other = await BackupFile.sealOf(BackupFile.newRecoveryKey(), head);
  const changed = sealed.slice();

  changed[20] = (changed[20] ?? 0) ^ 1;

  expect(await BackupFile.openFrame(seal, 3, false, sealed)).toEqual({ head: about, body });
  expect(await BackupFile.openFrame(seal, 4, false, sealed)).toBeNull();
  // A file that ends before its last frame.
  expect(await BackupFile.openFrame(seal, 3, true, sealed)).toBeNull();
  expect(await BackupFile.openFrame(other, 3, false, sealed)).toBeNull();
  expect(await BackupFile.openFrame(seal, 3, false, changed)).toBeNull();
  expect(BackupFile.readRecoveryKey(` ${key.toLowerCase().replaceAll("-", " ")}`)).toBe(key);
});
