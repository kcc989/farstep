import type { UpdateChange } from "@farstep/contract/Update";

/**
 * The changelog: one small file for each change that a person notices, in `changelog/`
 * (changelog/README.md). One file each, so that two changes never conflict. Runs in Bun and in a
 * Worker.
 */

const FOLDER = "changelog/";

const KINDS = { New: "new", Better: "better", Fixed: "fixed" } as const;

export interface Entry {
  /** The file, without the folder. It starts with the date, so names sort by time. */
  readonly file: string;
  readonly change: UpdateChange;
}

/** Null for a file that is not an entry, such as the README. */
export const entryOf = (file: string, text: string): Entry | null => {
  const date = /^(\d{4}-\d{2}-\d{2})-[a-z0-9-]+\.md$/.exec(file)?.[1];
  const [first = "", ...rest] = text.trim().split("\n");
  const [, kind, title] = /^(New|Better|Fixed): (.+)$/.exec(first) ?? [];

  if (date === undefined || kind === undefined || title === undefined) return null;

  const more = rest.join(" ").replace(/\s+/g, " ").trim();

  // SAFETY: the pattern lets only the keys of KINDS through.
  const change = { title, at: Date.parse(date), kind: KINDS[kind as keyof typeof KINDS] };

  return { file, change: more === "" ? change : { ...change, text: more } };
};

const newestFirst = (entries: ReadonlyArray<Entry>) =>
  entries.toSorted((a, b) => (a.file < b.file ? 1 : -1));

const BLOCK = 512;

/** More than this before the folder ends is not a Farstep. */
const MOST_BYTES = 40_000_000;

const field = (header: Uint8Array, from: number, to: number) =>
  new TextDecoder().decode(header.subarray(from, to)).split("\0")[0] ?? "";

/**
 * The entries in GitHub's archive of one version. An archive needs no sign-in and has no hourly
 * limit, which GitHub's API has. Its files are in order of name, so this stops after the folder and
 * leaves most of the archive on GitHub.
 */
export const entriesIn = async (archive: ReadableStream<Uint8Array>) => {
  const reader = archive.getReader();
  const entries: Array<Entry> = [];
  let held = new Uint8Array();
  let read = 0;

  /** The next bytes, or null at the end. */
  const take = async (size: number) => {
    if (held.length >= size) {
      const next = held.subarray(0, size);

      held = held.subarray(size);

      return next;
    }

    const parts: Array<Uint8Array> = [held];
    let have = held.length;

    while (have < size) {
      const { done, value } = await reader.read();

      if (done) return null;

      parts.push(value);
      have += value.length;
      read += value.length;

      if (read > MOST_BYTES) throw new Error("The archive is too large.");
    }

    const all = new Uint8Array(have);
    let at = 0;

    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }

    held = all.subarray(size);

    return all.subarray(0, size);
  };

  try {
    for (;;) {
      const header = await take(BLOCK);

      if (header === null) break;

      const name = field(header, 0, 100);

      if (name === "") break;

      // A long path has its first folders in a field of their own.
      const folders = field(header, 345, 500);
      const path = folders === "" ? name : `${folders}/${name}`;

      const size = Number.parseInt(field(header, 124, 136).trim(), 8) || 0;
      const body = await take(Math.ceil(size / BLOCK) * BLOCK);

      if (body === null) break;

      // "g" and "x" are notes on the archive and on the next file.
      if (/[gx]/.test(field(header, 156, 157))) continue;

      // The first folder is the name of the repository with the version.
      const file = path.slice(path.indexOf("/") + 1);

      if (file.startsWith(FOLDER)) {
        const entry = entryOf(
          file.slice(FOLDER.length),
          new TextDecoder().decode(body.subarray(0, size)),
        );

        if (entry !== null) entries.push(entry);
      } else if (file > `${FOLDER}~`) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return newestFirst(entries);
};

/** The entries of one version of a repository on GitHub. */
export const entriesOf = async (repository: string, version: string) => {
  const response = await fetch(`https://codeload.github.com/${repository}/tar.gz/${version}`, {
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok || response.body === null)
    throw new Error(`GitHub answered HTTP ${response.status}`);

  return entriesIn(response.body.pipeThrough(new DecompressionStream("gzip")));
};
