import { frontmatter } from "@farstep/contract/Customization";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { putFile, UploadResult } from "./Files.ts";
import { CustomizationsTag, FilesTag } from "./Rpc.ts";

/** Limits for one skill archive, checked before anything is stored. */
const ZIP_LIMIT = 30_000_000;
const UNZIPPED_LIMIT = 100_000_000;
const FILE_COUNT_LIMIT = 500;

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** One file of an archive: its path inside the archive and its bytes. */
interface ZipEntry {
  readonly path: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** One skill found in an archive: its folder name and its files, relative to that folder. */
export interface ZipSkill {
  readonly name: string;
  readonly files: ReadonlyArray<ZipEntry>;
}

const inflate = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")),
    ).arrayBuffer(),
  );

/**
 * The files of a .zip archive, read from its central directory. Stored and deflated
 * entries only; ZIP64 and encrypted archives are refused with a message.
 */
const readZip = async (bytes: Uint8Array<ArrayBuffer>): Promise<ReadonlyArray<ZipEntry>> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;

  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at -= 1)
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }

  if (end < 0) throw new Error("This is not a .zip file.");

  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);

  if (count === 0xffff || at === 0xffffffff) throw new Error("ZIP64 archives are not supported.");

  if (count > FILE_COUNT_LIMIT) throw new Error(`An archive may hold ${FILE_COUNT_LIMIT} files.`);

  const decoder = new TextDecoder();
  const entries: Array<ZipEntry> = [];
  let total = 0;

  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("The archive is damaged.");

    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const unzipped = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));

    at += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith("/")) continue;

    if ((flags & 1) === 1) throw new Error("Encrypted archives are not supported.");

    total += unzipped;

    if (total > UNZIPPED_LIMIT) throw new Error("The archive is too large once unpacked.");

    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);

    if (method !== 0 && method !== 8)
      throw new Error(`${path} uses a compression method that is not supported.`);

    entries.push({ path, bytes: method === 0 ? data : await inflate(data) });
  }

  return entries;
};

const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

const isJunk = (path: string) =>
  path.startsWith("__MACOSX/") || path.split("/").some((part) => part === ".DS_Store");

/** A folder name from free text, such as the archive's file name. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/\.zip$/, "")
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 64);

/**
 * The skills of an archive, as Claude's skill upload reads one: each folder with a
 * SKILL.md is a skill, named by its frontmatter `name`, else its folder, else the archive.
 */
export const skillsOf = (entries: ReadonlyArray<ZipEntry>, archive: string) => {
  const files = entries.filter((entry) => !isJunk(entry.path));

  const roots = files
    .flatMap((entry) =>
      entry.path.split("/").at(-1) === "SKILL.md"
        ? [{ root: folderOf(entry.path), text: new TextDecoder().decode(entry.bytes) }]
        : [],
    )
    .toSorted((a, b) => b.root.length - a.root.length);

  const claimed = new Set<string>();

  return roots.map(({ root, text }): ZipSkill => {
    const named = frontmatter(text)["name"] ?? "";
    const prefix = root === "" ? "" : `${root}/`;

    const mine = files.filter((entry) => entry.path.startsWith(prefix) && !claimed.has(entry.path));

    for (const entry of mine) claimed.add(entry.path);

    return {
      name: SKILL_NAME.test(named)
        ? named
        : slug(root.split("/").at(-1) ?? "") || slug(archive) || "skill",
      files: mine.map((entry) => ({ path: entry.path.slice(prefix.length), bytes: entry.bytes })),
    };
  });
};

const TEXT_TYPES = new Map([
  ["md", "text/markdown"],
  ["txt", "text/plain"],
  ["json", "application/json"],
  ["py", "text/x-python"],
  ["sh", "text/x-shellscript"],
  ["js", "text/javascript"],
  ["ts", "text/typescript"],
  ["html", "text/html"],
  ["csv", "text/csv"],
  ["yaml", "text/yaml"],
  ["yml", "text/yaml"],
]);

const typeOf = (path: string) =>
  TEXT_TYPES.get(path.split(".").at(-1)?.toLowerCase() ?? "") ?? "application/octet-stream";

export const SkillZipResult = Schema.Struct({
  ...UploadResult.fields,
  /** The skills stored, by folder name. */
  names: Schema.Array(Schema.String),
});

/** Unpack a skill archive (.zip, as Claude exports skills) into `.claude/skills/<name>/`. */
export class UploadSkillZip extends Command.Service<UploadSkillZip>()("farstep/UploadSkillZip", {
  args: { projectId: Schema.String, file: Schema.instanceOf(File) },
  success: SkillZipResult,
  invalidates: () => [CustomizationsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectId, file }) =>
      Effect.gen(function* () {
        if (file.size > ZIP_LIMIT) return yield* Effect.fail("The archive is larger than 30 MB.");

        const entries = yield* Effect.tryPromise({
          try: async () => readZip(new Uint8Array(await file.arrayBuffer())),
          catch: (cause) =>
            cause instanceof Error ? cause.message : "The archive could not be read.",
        });

        const skills = skillsOf(entries, file.name);

        if (skills.length === 0)
          return yield* Effect.fail("The archive has no SKILL.md, so it holds no skill.");

        yield* Effect.forEach(
          skills.flatMap((skill) =>
            skill.files.map((entry) => ({
              path: `.claude/skills/${skill.name}/${entry.path}`,
              entry,
            })),
          ),
          ({ path, entry }) =>
            putFile(
              projectId,
              path,
              new File([entry.bytes], path.split("/").at(-1) ?? "file", { type: typeOf(path) }),
            ),
          { concurrency: 3, discard: true },
        );

        return skills.map((skill) => skill.name);
      }).pipe(
        Effect.match({
          onSuccess: (names) => ({ ok: true, error: null, names }),
          onFailure: (error) => ({ ok: false, error, names: [] }),
        }),
      ),
    ),
  );
}
