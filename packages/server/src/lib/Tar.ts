/**
 * The smallest reader and writer of tar archives: the bytes of each file, one at a time, so a
 * large archive never is in memory as a whole. Names are not read: `CodeFiles` knows a file by
 * the hash of its bytes.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const BLOCK = 512;
const SIZE = { at: 124, length: 12 } as const;
const KIND_AT = 156;
const FILE = "0".charCodeAt(0);

const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;

/** The header of a file with no name. */
export const header = (size: number): Bytes => {
  const out = new Uint8Array(BLOCK);

  out.set(
    new TextEncoder().encode(`${size.toString(8).padStart(SIZE.length - 1, "0")}\0`),
    SIZE.at,
  );
  out[KIND_AT] = FILE;

  return out;
};

/** What comes after a file's bytes, up to the next header. */
export const filler = (size: number): Bytes => new Uint8Array(padded(size) - size);

/** The bytes of each file of an archive that has at most `limit` bytes; larger ones are left out. */
export async function* files(
  archive: ReadableStream<Uint8Array>,
  limit: number,
): AsyncGenerator<Bytes> {
  const reader = archive.getReader();
  let chunk: Uint8Array = new Uint8Array(0);
  let at = 0;

  /** Fill `into`, or pass over `count` bytes. False when the archive ends first. */
  const take = async (count: number, into: Uint8Array | null) => {
    let done = 0;

    while (done < count) {
      if (at === chunk.length) {
        const next = await reader.read();

        if (next.done) return false;

        chunk = next.value;
        at = 0;
        continue;
      }

      const part = chunk.subarray(at, at + count - done);

      into?.set(part, done);
      at += part.length;
      done += part.length;
    }

    return true;
  };

  try {
    const head = new Uint8Array(BLOCK);

    while (await take(BLOCK, head)) {
      const kind = head[KIND_AT] ?? 0;
      const digits = new TextDecoder().decode(head.subarray(SIZE.at, SIZE.at + SIZE.length));
      const size = Number.parseInt(digits.replaceAll("\0", " ").trim() || "0", 8);

      if (!Number.isSafeInteger(size)) throw new Error("the archive could not be read");

      const wanted = (kind === FILE || kind === 0) && size > 0 && size <= limit;
      const bytes = wanted ? new Uint8Array(size) : null;

      if (!(await take(size, bytes)) || !(await take(padded(size) - size, null)))
        throw new Error("the archive ended too early");

      if (bytes !== null) yield bytes;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
