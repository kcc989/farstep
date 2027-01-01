import { Entry } from "@farstep/contract/Thread";
import type { SqlLike } from "./Auth.ts";
import { conversationLines } from "./Recent.ts";

/** Every message, reply, tool result and report of a thread, append-only (docs/architecture.md). */

/** SQLite in a Durable Object takes 2 MB a row, and a character can be 3 bytes. */
const ROW = 500_000;

const REWOUND = "Rewound";

const REACTED = "Reacted";

/** The rest of a result that is too long for one row. */
const MORE = "More";

export const migrate = (sql: SqlLike) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, data TEXT, text TEXT NOT NULL)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS events_seq ON events (seq)");

  for (const change of ["UPDATE", "DELETE"])
    sql.exec(
      `CREATE TRIGGER IF NOT EXISTS events_no_${change.toLowerCase()} BEFORE ${change} ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END`,
    );
};

const insert = (
  sql: SqlLike,
  seq: number,
  kind: string,
  at: number,
  data: string | null,
  text: string,
) =>
  void sql.exec(
    "INSERT INTO events (seq, kind, at, data, text) VALUES (?, ?, ?, ?, ?)",
    seq,
    kind,
    at,
    data,
    text,
  );

/** `whole`: the output of a tool result that the transcript keeps only in part. */
export const append = (sql: SqlLike, entry: Entry, whole?: string) => {
  const { _tag: kind } = entry;

  const text = Entry.guards.ToolResult(entry)
    ? (whole ?? entry.output)
    : Entry.guards.ToolCall(entry)
      ? `${entry.name} ${entry.input}`
      : conversationLines([entry], WHOLE).join("\n\n");

  insert(sql, Number(entry.id), kind, entry.at, JSON.stringify(entry), text.slice(0, ROW));

  for (let at = ROW; at < text.length; at += ROW)
    insert(sql, Number(entry.id), MORE, entry.at, null, text.slice(at, at + ROW));
};

const WHOLE = {
  input: Number.POSITIVE_INFINITY,
  result: Number.POSITIVE_INFINITY,
  report: Number.POSITIVE_INFINITY,
};

/** What came from entry `from` on was taken back: it stays here, and no search finds it. */
export const rewind = (sql: SqlLike, from: number, at: number) =>
  insert(sql, from, REWOUND, at, null, "");

/** People or the agent put an emoji on the entry, or took it off. */
export const react = (sql: SqlLike, entry: Entry, at: number) =>
  insert(sql, Number(entry.id), REACTED, at, JSON.stringify(entry), "");

export const lastSeq = (sql: SqlLike) =>
  Number(sql.exec("SELECT MAX(seq) AS seq FROM events").toArray()[0]?.["seq"] ?? 0);

/** The newest message above a part can be one that was taken back, so a few of them are named. */
const LAST_TURNS = 2;

/**
 * The entries above `from` that a part of the transcript is not right without (`above` of a
 * `Beat`), also those that were taken back.
 */
export const neededAbove = (sql: SqlLike, from: number): ReadonlyArray<number> => {
  const seqs = (query: string, ...bindings: ReadonlyArray<SqlStorageValue>) =>
    sql
      .exec(query, ...bindings)
      .toArray()
      .map((row) => Number(row["seq"]));

  const asked = "coalesce(json_extract(data, '$.approvalId'), json_extract(data, '$.inputId'))";

  return [
    ...new Set([
      ...seqs(
        `SELECT seq FROM events WHERE seq < ? AND kind IN ('Approval', 'McpInput') AND ${asked} NOT IN (SELECT ${asked} FROM events WHERE seq < ? AND kind IN ('ApprovalDone', 'McpInputDone'))`,
        from,
        from,
      ),
      ...seqs(
        "SELECT seq FROM events WHERE seq < ? AND kind = 'ToolCall' AND (text LIKE 'TaskCreate %' OR text LIKE 'TaskUpdate %')",
        from,
      ),
      ...seqs(
        "SELECT seq FROM events WHERE seq < ? AND kind = 'ToolCall' AND (text LIKE 'TodoWrite %' OR text LIKE 'update_plan %') ORDER BY seq DESC LIMIT 1",
        from,
      ),
      ...seqs(
        `SELECT seq FROM events WHERE seq < ? AND kind IN ('User', 'Report') ORDER BY seq DESC LIMIT ${LAST_TURNS}`,
        from,
      ),
    ]),
  ].toSorted((one, other) => one - other);
};

const STANDS = `kind != '${REWOUND}' AND NOT EXISTS (SELECT 1 FROM events AS back WHERE back.kind = '${REWOUND}' AND back.id > events.id AND back.seq <= events.seq)`;

/** What a search asked and found before is no source. */
const SEARCHES =
  "SELECT json_extract(data, '$.callId') FROM events WHERE kind = 'ToolCall' AND text LIKE '%search_history %'";

const OF_SEARCH = `coalesce(kind IN ('ToolCall', 'ToolResult') AND json_extract(data, '$.callId') IN (${SEARCHES}), 0)`;

const HITS = 12;
const AROUND = 700;
const MOST_WORDS = 12;

const excerpt = (text: string, words: ReadonlyArray<string>) => {
  if (text.length <= AROUND) return text;

  const lower = text.toLowerCase();

  const places = words.flatMap((word) => {
    const at = lower.indexOf(word);

    return at < 0 ? [] : [at];
  });

  const start = Math.max(0, Math.min(...places) - AROUND / 4);
  const end = start + AROUND;

  return `${start > 0 ? "[...] " : ""}${text.slice(start, end)}${end < text.length ? " [...]" : ""}`;
};

const headOf = (row: Record<string, SqlStorageValue>) =>
  `Event ${row["seq"]}, ${row["kind"] === MORE ? "ToolResult" : row["kind"]}, ${new Date(Number(row["at"])).toISOString()}`;

export const NO_HITS = "Nothing in the history has these words. Try other words.";

// Other threads share conversation entries, not private tool output or approvals.
const MESSAGES = "AND kind IN ('User', 'Assistant', 'Message', 'Report', 'Routed')";

export const search = (sql: SqlLike, query: string, before: number, messagesOnly = false) => {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])]
    .filter((word) => word.length > 2)
    .slice(0, MOST_WORDS);

  if (words.length === 0) return "Give words to search for.";

  const found = words.map(() => "(instr(lower(text), ?) > 0)").join(" + ");

  const rows = sql
    .exec(
      `SELECT seq, kind, at, text, ${found} AS found FROM events WHERE seq < ? AND kind NOT IN ('StateChanged', 'Notice', '${REACTED}') ${messagesOnly ? MESSAGES : `AND NOT ${OF_SEARCH}`} AND ${STANDS} AND found > 0 ORDER BY found DESC, id DESC LIMIT ${HITS}`,
      ...words,
      before,
    )
    .toArray();

  return rows.length === 0
    ? NO_HITS
    : rows.map((row) => `${headOf(row)}:\n${excerpt(String(row["text"]), words)}`).join("\n\n");
};

const PAGE = 20_000;

/** One event whole, in pages. */
export const read = (sql: SqlLike, seq: number, page: number, messagesOnly = false) => {
  const rows = sql
    .exec(
      `SELECT seq, kind, at, text FROM events WHERE seq = ? ${messagesOnly ? MESSAGES : ""} AND ${STANDS} ORDER BY id`,
      seq,
    )
    .toArray();

  const [first] = rows;

  if (first === undefined) return `There is no event ${seq}.`;

  const text = rows.map((row) => String(row["text"])).join("");
  const pages = Math.max(1, Math.ceil(text.length / PAGE));

  return page < 1 || page > pages
    ? `Event ${seq} has ${pages} pages.`
    : `${headOf(first)}, page ${page} of ${pages}:\n${text.slice((page - 1) * PAGE, page * PAGE)}`;
};
