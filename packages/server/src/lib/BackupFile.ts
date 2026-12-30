import { newId } from "./Crypto.ts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

/**
 * The file of a backup (docs/backups.md): a line of text that says what it is, then frames. Each
 * frame is packed (gzip) and sealed (AES-GCM) with a key that comes from the recovery key and the
 * file's own salt. The seal covers the first line, the frame's number and whether it is the last
 * one, so a file that was cut, mixed or changed does not open.
 *
 * Plain async code: it is all WebCrypto and streams, with no service and no typed error.
 */

export const FORMAT = 1;

export const Head = Schema.Struct({
  farstep: Schema.Literal("backup"),
  format: Schema.Number,
  id: Schema.String,
  at: Schema.Number,
  /** Hex. */
  salt: Schema.String,
});

export type Head = typeof Head.Type;

const HeadText = Schema.fromJsonString(Head);

/** Longer than any first line. */
export const HEAD_LIMIT = 1024;

export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const newHead = (at: number): Head => ({
  farstep: "backup",
  format: FORMAT,
  id: newId("bak"),
  at,
  salt: hex(crypto.getRandomValues(new Uint8Array(32))),
});

export const headLine = (head: Head) => `${Schema.encodeSync(HeadText)(head)}\n`;

/** The first line of a file and its length in bytes. Null: this is no backup of Farstep. */
export const readHead = (
  start: Uint8Array,
): { readonly head: Head; readonly size: number } | null => {
  const end = start.subarray(0, HEAD_LIMIT).indexOf(10);

  if (end === -1) return null;

  const head = Schema.decodeUnknownOption(HeadText)(decoder.decode(start.subarray(0, end)));

  return Option.isNone(head) ? null : { head: head.value, size: end + 1 };
};

/* ---------- the recovery key ---------- */

// No I, L, O or U: a person can have to read it from paper.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const KEY_LETTERS = 52;

/** 260 random bits in groups of four. */
export const newRecoveryKey = () => {
  const letters = Array.from(
    crypto.getRandomValues(new Uint8Array(KEY_LETTERS)),
    (byte) => LETTERS[byte & 31] ?? "0",
  ).join("");

  return (letters.match(/.{4}/g) ?? []).join("-");
};

/** The key as it was made, from what a person typed. Null: it cannot be one. */
export const readRecoveryKey = (typed: string): string | null => {
  const letters = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll("O", "0")
    .replaceAll(/[IL]/g, "1");

  return letters.length === KEY_LETTERS && [...letters].every((letter) => LETTERS.includes(letter))
    ? (letters.match(/.{4}/g) ?? []).join("-")
    : null;
};

/* ---------- frames ---------- */

export interface Seal {
  readonly key: CryptoKey;
  readonly line: string;
}

/** The recovery key is random and long, so it needs no slow derivation. */
export const sealOf = async (recoveryKey: string, head: Head): Promise<Seal> => {
  const base = await crypto.subtle.importKey("raw", encoder.encode(recoveryKey), "HKDF", false, [
    "deriveKey",
  ]);

  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(head.salt),
      info: encoder.encode("farstep backup"),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );

  return { key, line: headLine(head) };
};

/** The first part of a frame says what the rest of it is. */
export const FrameHead = Schema.TaggedUnion({
  /** The first frame. The key opens the sealed values in the objects. */
  Start: { dataKey: Schema.String, build: Schema.String },
  /** Some of the storage of a Durable Object, as lines (lib/StorageCopy.ts). */
  Object: { kind: Schema.String, name: Schema.String, first: Schema.Boolean, last: Schema.Boolean },
  /** Some of a project file. */
  File: {
    key: Schema.String,
    size: Schema.Number,
    offset: Schema.Number,
    contentType: Schema.NullOr(Schema.String),
    custom: Schema.Record(Schema.String, Schema.String),
  },
  /** Some of the Git pack of a repository, and at its end where its branches stand. */
  Repo: {
    space: Schema.Literals(["memory", "code"]),
    name: Schema.String,
    /** The repository that this one is a copy of: the pack has only what that one lacks. */
    base: Schema.NullOr(Schema.String),
    branch: Schema.String,
    refs: Schema.Record(Schema.String, Schema.String),
    first: Schema.Boolean,
    last: Schema.Boolean,
  },
  /** The last frame, with the number of all of them. */
  End: { frames: Schema.Number },
});

export type FrameHead = typeof FrameHead.Type;

const FrameHeadText = Schema.fromJsonString(FrameHead);

export interface Frame {
  readonly head: FrameHead;
  readonly body: Bytes;
}

const NO_BODY = new Uint8Array();

export const concat = (parts: ReadonlyArray<Uint8Array>): Bytes => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
};

const lengthOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);

const withLength = (bytes: Uint8Array): Bytes => {
  const size = new Uint8Array(4);

  new DataView(size.buffer).setUint32(0, bytes.length);

  return concat([size, bytes]);
};

const through = async (bytes: Bytes, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

const covered = (seal: Seal, number: number, last: boolean) =>
  encoder.encode(`${seal.line}${number}${last ? " last" : ""}`);

/** The bytes of frame `number` in the file, with their length in front. */
export const sealFrame = async (
  seal: Seal,
  number: number,
  head: FrameHead,
  body: Uint8Array = NO_BODY,
) => {
  const plain = concat([withLength(encoder.encode(Schema.encodeSync(FrameHeadText)(head))), body]);

  // Random, so that a frame made again after a crash never uses one twice with other text.
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: covered(seal, number, FrameHead.guards.End(head)) },
    seal.key,
    await through(plain, new CompressionStream("gzip")),
  );

  return withLength(concat([iv, new Uint8Array(sealed)]));
};

/** How many bytes the frame has after its length. */
export const frameSize = (start: Uint8Array) => (start.length < 4 ? null : lengthOf(start));

/** A frame without its length. Null: the key is wrong, or the file is not whole. */
export const openFrame = async (
  seal: Seal,
  number: number,
  last: boolean,
  sealed: Bytes,
): Promise<Frame | null> => {
  const packed = await crypto.subtle
    .decrypt(
      { name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: covered(seal, number, last) },
      seal.key,
      sealed.slice(12),
    )
    .catch(() => null);

  if (packed === null) return null;

  const plain = await through(new Uint8Array(packed), new DecompressionStream("gzip"));
  const size = lengthOf(plain);

  const head = Schema.decodeUnknownOption(FrameHeadText)(
    decoder.decode(plain.subarray(4, 4 + size)),
  );

  // A kind of frame that this version does not know: a newer Farstep made the file.
  return Option.isNone(head) ? null : { head: head.value, body: plain.slice(4 + size) };
};
