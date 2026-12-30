import { pktLine, pktLines } from "./Git.ts";
import { type Bytes, concat } from "./BackupFile.ts";

/**
 * All branches and tags of a Git repository as one pack, and back, over Git's own HTTP protocol
 * (version 0). So a backup needs no container and no clone.
 *
 * Plain async code, as in lib/BackupFile.ts.
 */

export interface Remote {
  readonly url: string;
  readonly token: string;
}

export interface Refs {
  readonly refs: Readonly<Record<string, string>>;
  readonly branch: string;
}

const NONE = "0".repeat(40);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const FLUSH = encoder.encode("0000");

const ask = async ({ url, token }: Remote, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);

  headers.set("authorization", `Bearer ${token}`);

  const response = await fetch(`${url.replace(/\/$/, "")}/${path}`, { ...init, headers });

  if (!response.ok) throw new Error(`Git answered ${response.status} to ${path}`);

  return response;
};

/** Where the branches and tags stand. A repository with no commit has none. */
export const refsOf = async (remote: Remote, service: "upload" | "receive"): Promise<Refs> => {
  const answer = await ask(remote, `info/refs?service=git-${service}-pack`);
  const lines = pktLines(new Uint8Array(await answer.arrayBuffer()));
  const refs: Record<string, string> = {};
  let branch = "main";

  for (const line of lines) {
    const [about = "", abilities = ""] = line.split("\0");
    const [, hash = "", name = ""] = /^([0-9a-f]{40,64}) (\S+)\s*$/.exec(about) ?? [];

    branch = /symref=HEAD:refs\/heads\/(\S+)/.exec(abilities)?.[1] ?? branch;

    // `^{}` names what a tag points to: it comes with the tag.
    if (/^refs\/(?:heads|tags)\//.test(name) && !name.endsWith("^{}")) refs[name] = hash;
  }

  return { refs, branch };
};

/**
 * Everything that these refs need and `has` does not have. The pack is whole in itself, but its
 * commits can have parents that only a repository with `has` knows.
 */
export const packOf = async (
  remote: Remote,
  { refs }: Refs,
  has: ReadonlyArray<string>,
): Promise<ReadableStream<Uint8Array>> => {
  const wants = [...new Set(Object.values(refs))];

  const answer = await ask(remote, "git-upload-pack", {
    method: "POST",
    headers: {
      "content-type": "application/x-git-upload-pack-request",
      accept: "application/x-git-upload-pack-result",
    },
    body: concat([
      ...wants.map((hash, index) => pktLine(`want ${hash}${index === 0 ? " ofs-delta" : ""}\n`)),
      FLUSH,
      ...has.map((hash) => pktLine(`have ${hash}\n`)),
      pktLine("done\n"),
    ]),
  });

  if (answer.body === null) throw new Error("Git sent no pack");

  return afterLines(answer.body);
};

/** Git says first which commits it knows, in lines of its own, and then sends the pack. */
const afterLines = (body: ReadableStream<Uint8Array>) => {
  let start: Uint8Array | null = new Uint8Array();

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        if (start === null) return controller.enqueue(chunk);

        start = concat([start, chunk]);

        while (start.length >= 4) {
          const word = decoder.decode(start.subarray(0, 4));

          if (word === "PACK") {
            controller.enqueue(start);
            start = null;

            return;
          }

          const size = Number.parseInt(word, 16);

          if (Number.isNaN(size)) return controller.error(new Error("Git's answer has no pack"));

          const line = Math.max(4, size);

          if (start.length < line) return;

          const text = decoder.decode(start.subarray(4, line));

          if (text.startsWith("ERR ")) return controller.error(new Error(text.trim()));

          start = start.slice(line);
        }
      },
      flush: (controller) => {
        if (start !== null) controller.error(new Error("Git's answer ended before the pack"));
      },
    }),
  );
};

/** A pack with nothing in it, for a push that only moves or removes branches. */
const emptyPack = async () => {
  const head = concat([encoder.encode("PACK"), new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0])]);

  return concat([head, new Uint8Array(await crypto.subtle.digest("SHA-1", head))]);
};

/**
 * Make the branches and tags of the repository exactly `refs`. `pack` gives the parts of the pack
 * in order, and null after the last one.
 */
export const push = async (
  remote: Remote,
  { refs }: Pick<Refs, "refs">,
  pack: () => Promise<Bytes | null>,
) => {
  const { refs: now } = await refsOf(remote, "receive");

  const moves = [...new Set([...Object.keys(now), ...Object.keys(refs)])]
    .values()
    .map((name) => ({ name, old: now[name] ?? NONE, next: refs[name] ?? NONE }))
    .filter(({ old, next }) => old !== next)
    .toArray();

  if (moves.length === 0) return;

  const lines = concat([
    ...moves.map(({ name, old, next }, index) =>
      pktLine(`${old} ${next} ${name}${index === 0 ? "\0report-status delete-refs" : ""}\n`),
    ),
    FLUSH,
  ]);

  // With removals only, Git wants no pack at all.
  const removesOnly = moves.every(({ next }) => next === NONE);
  const first = removesOnly ? null : ((await pack()) ?? (await emptyPack()));
  let waiting: Bytes | null = first;

  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(lines),
    pull: async (controller) => {
      if (waiting === null) return controller.close();

      controller.enqueue(waiting);
      waiting = await pack();
    },
  });

  const init: RequestInit & { readonly duplex: "half" } = {
    method: "POST",
    headers: {
      "content-type": "application/x-git-receive-pack-request",
      accept: "application/x-git-receive-pack-result",
    },
    body,
    // Node wants it for a body that is a stream; Workers ignore it.
    duplex: "half",
  };

  const answer = await ask(remote, "git-receive-pack", init);
  const report = pktLines(new Uint8Array(await answer.arrayBuffer())).map((line) => line.trimEnd());
  const refused = report.filter((line) => line.startsWith("ng "));

  if (!report.includes("unpack ok") || refused.length > 0)
    throw new Error(`Git refused the push: ${[...refused, ...report].slice(0, 3).join("; ")}`);
};

/** A stream in parts of this many bytes; the last one can be smaller. */
export async function* inParts(stream: ReadableStream<Uint8Array>, size: number) {
  let waiting: Array<Uint8Array> = [];
  let length = 0;

  for await (const chunk of stream) {
    waiting.push(chunk);
    length += chunk.length;

    if (length >= size) {
      yield concat(waiting);
      waiting = [];
      length = 0;
    }
  }

  if (length > 0) yield concat(waiting);
}
