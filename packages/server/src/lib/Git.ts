import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * The smallest git writer that memory needs: build one commit that changes a few
 * files and push it over smart HTTP. Cloudflare Artifacts' Worker binding reads
 * repositories (trees, files, log) but cannot write them, so writes go through
 * `git-receive-pack` like any git client. Objects that do not change are not sent:
 * the server already has them.
 */

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  message: Schema.String,
  /** True when the branch moved under us: read again and retry. */
  stale: Schema.Boolean,
}) {}

export interface TreeEntry {
  readonly name: string;
  readonly mode: string;
  readonly hash: string;
}

/** Reads trees the remote already has. */
export interface TreeReader<R> {
  readonly tree: (hash: string) => Effect.Effect<ReadonlyArray<TreeEntry>, GitError, R>;
}

/** One file change: content null deletes the file. */
export interface FileChange {
  readonly path: string;
  readonly content: string | null;
}

export interface Head {
  readonly commit: string;
  readonly tree: string;
}

export interface CommitRequest {
  readonly remote: string;
  readonly token: string;
  readonly branch: string;
  /** null: the branch does not exist yet. */
  readonly head: Head | null;
  readonly changes: ReadonlyArray<FileChange>;
  readonly message: string;
  readonly author: { readonly name: string; readonly email: string };
  /** Unix seconds. */
  readonly at: number;
}

const ZERO = "0".repeat(40);
const FILE_MODE = "100644";
const TREE_MODE = "40000";
const encoder = new TextEncoder();

const encode = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text);
const decoder = new TextDecoder();

type Kind = "commit" | "tree" | "blob";

const PACK_TYPE: Record<Kind, number> = { commit: 1, tree: 2, blob: 3 };

export type Bytes = Uint8Array<ArrayBuffer>;

interface GitObject {
  readonly kind: Kind;
  readonly body: Bytes;
  readonly hash: string;
}

const concat = (parts: ReadonlyArray<Bytes>): Bytes => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
};

export const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const unhex = (text: string): Bytes =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

const sha1 = (bytes: Bytes) =>
  Effect.promise(() => crypto.subtle.digest("SHA-1", bytes)).pipe(
    Effect.map((digest) => new Uint8Array(digest)),
  );

const makeObject = (kind: Kind, body: Bytes) =>
  sha1(concat([encode(`${kind} ${body.length}\0`), body])).pipe(
    Effect.map((digest): GitObject => ({ kind, body, hash: hex(digest) })),
  );

/** The hash that git gives an object: it names this content, and no other. */
export const hashOf = (kind: Kind, body: Bytes) =>
  makeObject(kind, body).pipe(Effect.map(({ hash }) => hash));

/** What a tree object holds. Null when it cannot be read. */
export const entriesOf = (body: Uint8Array): ReadonlyArray<TreeEntry> | null => {
  const entries: Array<TreeEntry> = [];

  for (let at = 0; at < body.length;) {
    const end = body.indexOf(0, at);
    const [, mode, name] = /^(\d+) (.+)$/s.exec(decoder.decode(body.subarray(at, end))) ?? [];
    const hash = body.subarray(end + 1, end + 21);

    if (end === -1 || mode === undefined || name === undefined || hash.length < 20) return null;

    entries.push({ name, mode, hash: hex(hash) });
    at = end + 21;
  }

  return entries;
};

/** Git orders tree entries by name, with a tree's name compared as `name/`. */
const sortKey = (entry: TreeEntry) => (entry.mode === TREE_MODE ? `${entry.name}/` : entry.name);

const treeBody = (entries: ReadonlyArray<TreeEntry>) =>
  concat(
    entries
      .toSorted((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0))
      .flatMap((entry) => [encode(`${entry.mode} ${entry.name}\0`), unhex(entry.hash)]),
  );

/**
 * The new root tree after the changes, and every new object it needs.
 * Returns null for a tree that ends up empty.
 */
const rewrite = <R>(
  reader: TreeReader<R>,
  treeHash: string | null,
  changes: ReadonlyArray<{ readonly parts: ReadonlyArray<string>; readonly blob: string | null }>,
  out: Array<GitObject>,
): Effect.Effect<string | null, GitError, R> =>
  Effect.gen(function* () {
    const current = treeHash === null ? [] : yield* reader.tree(treeHash);
    const entries = new Map(current.map((entry) => [entry.name, entry]));
    const nested = new Map<string, Array<(typeof changes)[number]>>();

    for (const change of changes) {
      const [head = "", ...rest] = change.parts;

      if (rest.length === 0) {
        if (change.blob === null) entries.delete(head);
        else entries.set(head, { name: head, mode: FILE_MODE, hash: change.blob });
        continue;
      }

      nested.set(head, [...(nested.get(head) ?? []), { parts: rest, blob: change.blob }]);
    }

    for (const [name, inner] of nested) {
      const existing = entries.get(name);

      const sub = yield* rewrite(
        reader,
        existing?.mode === TREE_MODE ? existing.hash : null,
        inner,
        out,
      );

      if (sub === null) entries.delete(name);
      else entries.set(name, { name, mode: TREE_MODE, hash: sub });
    }

    if (entries.size === 0) return null;

    const tree = yield* makeObject("tree", treeBody([...entries.values()]));

    out.push(tree);

    return tree.hash;
  });

const deflate = (bytes: Bytes) =>
  Effect.promise(async () => {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));

    return new Uint8Array(await new Response(stream).arrayBuffer());
  });

/** Pack object header: type and size as git's little-endian varint. */
const packHeader = (kind: Kind, size: number): Bytes => {
  const bytes: Array<number> = [];
  let rest = size >> 4;
  let first = (PACK_TYPE[kind] << 4) | (size & 0x0f);

  if (rest > 0) first |= 0x80;

  bytes.push(first);

  while (rest > 0) {
    let byte = rest & 0x7f;

    rest >>= 7;

    if (rest > 0) byte |= 0x80;

    bytes.push(byte);
  }

  return Uint8Array.from(bytes);
};

export const pack = (objects: ReadonlyArray<GitObject>) =>
  Effect.gen(function* () {
    const header = new Uint8Array(12);
    const view = new DataView(header.buffer);

    header.set(encode("PACK"), 0);
    view.setUint32(4, 2);
    view.setUint32(8, objects.length);

    const parts: Array<Bytes> = [header];

    for (const object of objects) {
      parts.push(packHeader(object.kind, object.body.length), yield* deflate(object.body));
    }

    const body = concat(parts);

    return concat([body, yield* sha1(body)]);
  });

export const pktLine = (text: string) => {
  const bytes = encode(text);

  return concat([encode((bytes.length + 4).toString(16).padStart(4, "0")), bytes]);
};

/** The text of each pkt-line in a response body. */
export const pktLines = (bytes: Uint8Array) => {
  const lines: Array<string> = [];
  let offset = 0;

  while (offset + 4 <= bytes.length) {
    const size = Number.parseInt(decoder.decode(bytes.subarray(offset, offset + 4)), 16);

    if (Number.isNaN(size)) break;

    if (size === 0) {
      offset += 4;
      continue;
    }

    lines.push(decoder.decode(bytes.subarray(offset + 4, offset + size)));
    offset += size;
  }

  return lines;
};

/** Build the commit for the changes. Returns its hash and the objects to send. */
export const buildCommit = <R>(request: CommitRequest, reader: TreeReader<R>) =>
  Effect.gen(function* () {
    const objects: Array<GitObject> = [];

    const changes: Array<{ readonly parts: ReadonlyArray<string>; readonly blob: string | null }> =
      [];

    for (const change of request.changes) {
      if (change.content === null) {
        changes.push({ parts: change.path.split("/"), blob: null });
        continue;
      }

      const blob = yield* makeObject("blob", encode(change.content));

      objects.push(blob);
      changes.push({ parts: change.path.split("/"), blob: blob.hash });
    }

    const tree =
      (yield* rewrite(reader, request.head?.tree ?? null, changes, objects)) ??
      (yield* makeObject("tree", new Uint8Array()).pipe(
        Effect.tap((empty) => Effect.sync(() => objects.push(empty))),
        Effect.map((empty) => empty.hash),
      ));

    const who = `${request.author.name} <${request.author.email}> ${request.at} +0000`;

    const commit = yield* makeObject(
      "commit",
      encode(
        [
          `tree ${tree}`,
          ...(request.head === null ? [] : [`parent ${request.head.commit}`]),
          `author ${who}`,
          `committer ${who}`,
          "",
          `${request.message.trimEnd()}\n`,
        ].join("\n"),
      ),
    );

    objects.push(commit);

    return { commit: commit.hash, tree, objects };
  });

/** Commit the changes and push them. Fails stale when the branch moved since `head`. */
export const commit = <R>(request: CommitRequest, reader: TreeReader<R>) =>
  Effect.gen(function* () {
    const built = yield* buildCommit(request, reader);
    const packed = yield* pack(built.objects);
    const ref = `refs/heads/${request.branch}`;

    const body = concat([
      pktLine(`${request.head?.commit ?? ZERO} ${built.commit} ${ref}\0report-status\n`),
      encode("0000"),
      packed,
    ]);

    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${request.remote}/git-receive-pack`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${request.token}`,
            "content-type": "application/x-git-receive-pack-request",
            accept: "application/x-git-receive-pack-result",
          },
          body,
        }),
      catch: (cause) => new GitError({ message: `push: ${String(cause)}`, stale: false }),
    });

    const result = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));

    const lines = pktLines(result).map((line) => line.trimEnd());

    if (!response.ok || !lines.includes("unpack ok") || !lines.includes(`ok ${ref}`)) {
      const report = lines.join("; ") || `HTTP ${response.status}`;

      return yield* new GitError({
        message: `push refused: ${report}`,
        stale: /non-fast-forward|fetch first|stale|lock/.test(report),
      });
    }

    return built;
  });
