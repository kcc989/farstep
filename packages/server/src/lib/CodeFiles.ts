import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RE2JS } from "re2js";
import type { SqlLike } from "./Auth.ts";
import * as Git from "./Git.ts";
import * as Tar from "./Tar.ts";
import * as WorkspaceTools from "./WorkspaceTools.ts";

/**
 * The files of a project's repositories in the SQLite of a Durable Object, so a project chat
 * lists, reads and searches code without a container. A file is kept by its git hash: the next
 * look at the repository gets only what changed, and what a host sent is what git has.
 * A repository that does not fit here is read in the workspace (`Unfit`).
 */

/** The files cannot be had here. The caller goes to the workspace, which has a real checkout. */
export class Unfit extends Schema.TaggedError<Unfit>()("Unfit", { message: Schema.String }) {}

/** The largest file that is kept: in UTF-8 it must fit a row (2 MB), also when bytes are replaced. */
export const FILE_LIMIT = 640_000;

/** The largest file that is read from its source, to look at a part of it. */
const READ_LIMIT = 5_000_000;

/** The largest repository: its files, and the bytes of those that are kept. */
export const REPO_LIMIT = { files: 20_000, bytes: 100_000_000 } as const;

/** The archive has every file. For up to this many, one request each is faster. */
const FEW = 40;

const AT_ONCE = 8;

/** What one search gives, as in the workspace. */
const FOUND = { lines: 300, length: 400, files: 500 } as const;

export interface FileEntry {
  readonly path: string;
  /** The git hash of its bytes. */
  readonly hash: string;
  /** Null when the place it comes from does not say. */
  readonly size: number | null;
  /** A symbolic link: its bytes are the path it leads to. */
  readonly link: boolean;
}

/** Where a repository's files come from, at the newest commit of its default branch. */
export interface Source<R> {
  readonly tree: Effect.Effect<
    { readonly hash: string; readonly files: ReadonlyArray<FileEntry> },
    Unfit,
    R
  >;
  /** The most files to ask of one archive. */
  readonly atOnce: number;
  /** A tar archive with at least the files of these hashes. */
  readonly archive: (
    hashes: ReadonlyArray<string>,
  ) => Effect.Effect<ReadableStream<Uint8Array>, Unfit, R>;
  readonly blob: (hash: string) => Effect.Effect<Uint8Array<ArrayBuffer>, Unfit, R>;
}

/** A repository, and its folder under /workspace. */
export interface Root<R> {
  readonly slug: string;
  readonly dir: string;
  readonly source: Source<R>;
}

export interface Said {
  readonly text: string;
  readonly failed: boolean;
}

/** The tools of an agent that reads code. */
export interface Reader<R> {
  readonly read: (path: string, offset?: number, limit?: number) => Effect.Effect<Said, Unfit, R>;
  /** The bytes of a file up to a size, for a picture; else why not. */
  readonly bytes: (
    path: string,
    limit: number,
  ) => Effect.Effect<Said | Uint8Array<ArrayBuffer>, Unfit, R>;
  readonly glob: (pattern: string, path: string) => Effect.Effect<Said, Unfit, R>;
  readonly grep: (pattern: string, path: string, only?: string) => Effect.Effect<Said, Unfit, R>;
}

const said = (text: string): Said => ({ text, failed: false });

const failed = (text: string): Said => ({ text, failed: true });

const missingAt = (path: string) => failed(`There is no file or folder ${path}.`);

const WORKSPACE = "/workspace";

/** An absolute path without `.`, `..` and double slashes. */
export const resolve = (path: string, from = WORKSPACE) => {
  const out: Array<string> = [];

  for (const part of (path.startsWith("/") ? path : `${from}/${path}`).split("/")) {
    if (part === "..") out.pop();
    else if (part !== "" && part !== ".") out.push(part);
  }

  return `/${out.join("/")}`;
};

const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** The repositories that a path needs; null for a path outside the workspace folder. */
export const rootsFor = <T extends { readonly dir: string }>(
  all: ReadonlyArray<T>,
  path: string,
): ReadonlyArray<T> | null => {
  const full = resolve(path);

  if (!under(full, WORKSPACE)) return null;

  return all.filter((root) => full === WORKSPACE || under(full, `${WORKSPACE}/${root.dir}`));
};

/** The hash that git gives a file with these bytes. */
const hashOf = async (bytes: Uint8Array) => {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const whole = new Uint8Array(head.length + bytes.length);

  whole.set(head);
  whole.set(bytes, head.length);

  return Git.hex(new Uint8Array(await crypto.subtle.digest("SHA-1", whole)));
};

/** The text of a file, or null for one that is not text. */
const textOf = (bytes: Uint8Array) =>
  bytes.subarray(0, 8000).includes(0) ? null : new TextDecoder().decode(bytes);

/** A search pattern of grep -E. RE2 needs no more time than the text is long, whatever the pattern. */
const compile = (pattern: string) => {
  try {
    return RE2JS.compile(
      pattern.replaceAll(/\\[^]|\{,(?=\d)/g, (part) =>
        part === "{," ? "{0," : part === "\\<" || part === "\\>" ? "\\b" : part,
      ),
    );
  } catch {
    return null;
  }
};

const globOf = (glob: string) => compile(`^${WorkspaceTools.globPattern(glob)}$`);

/** Lets other work of the object run in between. */
const breathe = Effect.promise(() => new Promise<void>((done) => setTimeout(done, 0)));

const BREATHE_EVERY = 200;

export const make = (sql: SqlLike) => {
  sql.exec("CREATE TABLE IF NOT EXISTS code_repos (slug TEXT PRIMARY KEY, tree TEXT NOT NULL)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS code_files (slug TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, link INTEGER NOT NULL, PRIMARY KEY (slug, path)) WITHOUT ROWID",
  );
  // `text` is null for a file that is not text, or is too large to keep.
  sql.exec(
    "CREATE TABLE IF NOT EXISTS code_blobs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, text TEXT)",
  );

  const keep = (hash: string, size: number, text: string | null) =>
    void sql.exec(
      "INSERT OR IGNORE INTO code_blobs (hash, size, text) VALUES (?, ?, ?)",
      hash,
      size,
      text,
    );

  const keepBytes = (hash: string, bytes: Uint8Array) =>
    keep(hash, bytes.length, bytes.length > FILE_LIMIT ? null : textOf(bytes));

  const blobOf = (hash: string) => {
    const [row] = sql.exec("SELECT size, text FROM code_blobs WHERE hash = ?", hash).toArray();

    return row === undefined
      ? null
      : { size: Number(row["size"]), text: row["text"] === null ? null : String(row["text"]) };
  };

  const filesOf = (slug: string) =>
    sql
      .exec("SELECT path, hash, link FROM code_files WHERE slug = ? ORDER BY path", slug)
      .toArray()
      .map((row) => ({
        path: String(row["path"]),
        hash: String(row["hash"]),
        link: row["link"] === 1,
      }));

  /** Forget the repositories that the project no longer has, and the files that none has. */
  const tidy = (slugs: ReadonlyArray<string>) => {
    for (const row of sql.exec("SELECT slug FROM code_repos").toArray()) {
      const slug = String(row["slug"]);

      if (slugs.includes(slug)) continue;

      sql.exec("DELETE FROM code_repos WHERE slug = ?", slug);
      sql.exec("DELETE FROM code_files WHERE slug = ?", slug);
    }

    sql.exec("DELETE FROM code_blobs WHERE hash NOT IN (SELECT hash FROM code_files)");
  };

  /** Take in the newest files of a repository. */
  const sync = <R>({ slug, source }: Root<R>) =>
    Effect.gen(function* () {
      const tree = yield* source.tree;
      const [had] = sql.exec("SELECT tree FROM code_repos WHERE slug = ?", slug).toArray();

      if (had?.["tree"] === tree.hash) return;

      const missing = new Set<string>();
      const large: Array<FileEntry> = [];
      let bytes = 0;

      for (const file of tree.files) {
        const size = file.size ?? 0;

        if (size <= FILE_LIMIT) bytes += size;

        // A link is read when somebody follows it.
        if (file.link) continue;

        if (size > FILE_LIMIT) large.push(file);
        else missing.add(file.hash);
      }

      if (tree.files.length > REPO_LIMIT.files || bytes > REPO_LIMIT.bytes)
        return yield* new Unfit({ message: `${slug} is too large` });

      for (const { hash } of sql.exec("SELECT hash FROM code_blobs").toArray())
        missing.delete(String(hash));

      if (missing.size > FEW) {
        for (const hashes of Arr.chunksOf([...missing], source.atOnce)) {
          const archive = yield* source.archive(hashes);

          yield* Effect.tryPromise({
            try: async () => {
              for await (const file of Tar.files(archive, FILE_LIMIT)) {
                const hash = await hashOf(file);

                if (missing.delete(hash)) keepBytes(hash, file);
              }
            },
            catch: (cause) => new Unfit({ message: `${slug}: ${String(cause)}` }),
          });
        }
      }

      // An archive can leave files out or change them (.gitattributes): those come one by one.
      if (missing.size > FEW)
        return yield* new Unfit({
          message: `${slug}: ${missing.size} files are not in its archive`,
        });

      yield* Effect.forEach(
        missing,
        (hash) => Effect.map(source.blob(hash), (file) => keepBytes(hash, file)),
        { concurrency: AT_ONCE, discard: true },
      );

      // From here on nothing waits, so the object writes all of it or nothing.
      for (const file of large) keep(file.hash, file.size ?? 0, null);

      sql.exec("DELETE FROM code_files WHERE slug = ?", slug);

      for (const file of tree.files)
        sql.exec(
          "INSERT INTO code_files (slug, path, hash, link) VALUES (?, ?, ?, ?)",
          slug,
          file.path,
          file.hash,
          file.link ? 1 : 0,
        );

      sql.exec("INSERT OR REPLACE INTO code_repos (slug, tree) VALUES (?, ?)", slug, tree.hash);
    });

  /** The tools, on repositories that `sync` took in. */
  const reader = <R>(roots: ReadonlyArray<Root<R>>): Reader<R> => {
    interface Found {
      readonly path: string;
      readonly hash: string;
      readonly link: boolean;
      readonly source: Source<R>;
    }

    const all = roots.flatMap(({ slug, dir, source }) =>
      filesOf(slug).map((file): Found => ({
        ...file,
        path: `${WORKSPACE}/${dir}/${file.path}`,
        source,
      })),
    );

    const links = all.filter((file) => file.link);

    const bytesOf = ({ path, hash, source }: Found) =>
      (blobOf(hash)?.size ?? 0) > READ_LIMIT
        ? Effect.fail(new Unfit({ message: `${path} is too large` }))
        : source.blob(hash);

    /** The path with its symbolic links followed. */
    const follow = (path: string) =>
      Effect.gen(function* () {
        let full = resolve(path);

        for (let hops = 0; hops < 10; hops++) {
          const link = links.find((item) => under(full, item.path));

          if (link === undefined) break;

          const target = new TextDecoder().decode(yield* bytesOf(link));

          full = `${resolve(target, resolve(`${link.path}/..`))}${full.slice(link.path.length)}`;
        }

        return full;
      });

    /** The files at a path and below it, without links. */
    const at = (path: string) =>
      Effect.map(follow(path), (full) => ({
        full,
        files: all.filter((file) => !file.link && under(file.path, full)),
      }));

    const isFolder = (full: string) =>
      full === WORKSPACE ||
      roots.some((root) => full === `${WORKSPACE}/${root.dir}`) ||
      all.some((file) => file.path.startsWith(`${full}/`));

    const namesIn = (full: string) => {
      const names = new Set(full === WORKSPACE ? roots.map((root) => `${root.dir}/`) : []);

      for (const { path } of all) {
        if (!path.startsWith(`${full}/`)) continue;

        const [name = "", ...rest] = path.slice(full.length + 1).split("/");

        names.add(rest.length === 0 ? name : `${name}/`);
      }

      return [...names].toSorted();
    };

    const isPath = (full: string) => isFolder(full) || all.some((file) => file.path === full);

    return {
      read: (path, offset, limit) =>
        Effect.gen(function* () {
          const full = yield* follow(path);

          if (isFolder(full)) return said(WorkspaceTools.folderText(path, namesIn(full)));

          const file = all.find((item) => item.path === full);

          if (file === undefined) return failed(`There is no file ${path}.`);

          const kept = blobOf(file.hash);

          const text =
            kept?.text ??
            (kept !== null && kept.size <= FILE_LIMIT ? null : textOf(yield* bytesOf(file)));

          return text === null
            ? failed(`${path} is not a text file (${kept?.size ?? 0} bytes).`)
            : said(WorkspaceTools.readText(text, offset, limit));
        }),

      bytes: (path, limit) =>
        Effect.gen(function* () {
          const full = yield* follow(path);
          const file = all.find((item) => item.path === full);

          if (file === undefined) return failed(`There is no file ${path}.`);

          if ((blobOf(file.hash)?.size ?? 0) > limit)
            return failed(WorkspaceTools.tooLarge(path, limit));

          return yield* bytesOf(file);
        }),

      glob: (pattern, path) =>
        Effect.gen(function* () {
          const { full, files } = yield* at(path);

          if (!isPath(full)) return missingAt(path);

          const wanted = globOf(pattern);

          const found = files
            .map((file) => file.path)
            .filter((name) => {
              const inner = name.slice(full.length + 1);

              return !inNodeModules(inner) && wanted?.test(inner) === true;
            })
            .toSorted()
            .slice(0, FOUND.files);

          return said(found.length === 0 ? "No match." : found.join("\n"));
        }),

      grep: (pattern, path, only) =>
        Effect.gen(function* () {
          const wanted = compile(pattern);

          if (wanted === null)
            return failed(
              `The pattern is not valid here: ${pattern}. Use an extended regular expression, with no look-around and no back-references.`,
            );

          const { full, files } = yield* at(path);

          if (!isPath(full)) return missingAt(path);

          const names = only === undefined ? null : globOf(only);
          const lines: Array<string> = [];
          const unread: Array<string> = [];
          let looked = 0;

          for (const file of files) {
            const inner = file.path === full ? file.path : file.path.slice(full.length + 1);

            if (inNodeModules(inner)) continue;

            if (names !== null && !names.test(inner)) continue;

            const blob = blobOf(file.hash);

            if (blob === null || blob.text === null) {
              if (
                blob !== null &&
                blob.size > FILE_LIMIT &&
                WorkspaceTools.imageTypeOf(file.path) === null
              )
                unread.push(file.path);

              continue;
            }

            looked += 1;

            if (looked % BREATHE_EVERY === 0) yield* breathe;

            const rows = blob.text.split("\n");

            if (rows.at(-1) === "") rows.pop();

            for (const [index, row] of rows.entries()) {
              if (!wanted.test(row)) continue;

              lines.push(`${file.path}:${index + 1}:${row}`.slice(0, FOUND.length));

              if (lines.length === FOUND.lines) return said(lines.join("\n"));
            }
          }

          return said(
            [
              ...(lines.length === 0 ? ["No match."] : lines),
              ...(unread.length === 0
                ? []
                : [
                    `[Not searched, because they are large: ${unread.slice(0, 20).join(", ")}${unread.length > 20 ? ` and ${unread.length - 20} more` : ""}. Use read for them.]`,
                  ]),
            ].join("\n"),
          );
        }),
    };
  };

  return { sync, tidy, reader };
};

const inNodeModules = (path: string) => path.split("/").slice(0, -1).includes("node_modules");

export type CodeFiles = ReturnType<typeof make>;
