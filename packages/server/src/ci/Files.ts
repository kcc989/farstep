import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { quote } from "../lib/Box.ts";

/**
 * How the files of a step get into the bucket and out of it. A step's container packs them and sends
 * the parts side by side with curl to a host that only this Worker answers, which hands them to the
 * bucket's binding. So no key for the bucket is in the container, and the bytes do not go through the
 * memory of a Durable Object, which was most of the time of a step.
 *
 * The objects have the names and the form that the SDK gives them, because its cache reads them.
 */

/** Plain http: the request does not leave the machine that runs the container. */
export const FILES_HOST = "files.farstep.internal";

const PART_BYTES = 64 * 1024 * 1024;

/** Transfers at the same time. */
const LANES = 6;

const DIR = "/var/backups";

export const archiveKey = (id: string) => `backups/${id}/data.sqsh`;

export const metaKey = (id: string) => `backups/${id}/meta.json`;

/** What a container may do with the bucket, and only while its files move: one archive, one way. */
export const Move = Schema.Struct({
  id: Schema.String,
  /** The upload that takes the parts; null: the container reads. */
  upload: Schema.NullOr(Schema.String),
});

export type Move = typeof Move.Type;

const partsOf = (bytes: number) => Math.max(1, Math.ceil(bytes / PART_BYTES));

/** The requests of `saveScript` and `loadScript`. */
export const answer = async (bucket: R2Bucket, move: Option.Option<Move>, request: Request) => {
  if (Option.isNone(move)) return new Response("no files\n", { status: 403 });

  const { id, upload } = move.value;
  const part = Number(new URL(request.url).pathname.slice(1));

  if (!Number.isInteger(part) || part < 1 || part > 10_000)
    return new Response("no such part\n", { status: 400 });

  if (upload === null) {
    if (request.method !== "GET") return new Response("read only\n", { status: 405 });

    const found = await bucket.get(archiveKey(id), {
      range: { offset: (part - 1) * PART_BYTES, length: PART_BYTES },
    });

    return found === null ? new Response("gone\n", { status: 404 }) : new Response(found.body);
  }

  const length = Number(request.headers.get("content-length"));

  if (request.method !== "PUT" || request.body === null || !(length > 0))
    return new Response("a part is missing\n", { status: 400 });

  const sent = await bucket
    .resumeMultipartUpload(archiveKey(id), upload)
    .uploadPart(part, request.body.pipeThrough(new FixedLengthStream(length)));

  return new Response(`${part} ${sent.etag}\n`);
};

const CURL = "curl -sSf --retry 3 --retry-all-errors --connect-timeout 10 --max-time 600";

/** Where the SDK's checkout leaves the commit's files before it copies them (its CLONE_DIR). */
const CHECKOUT = "/tmp/ci-source";

/**
 * Pack `dir`, without the files of the commit. Prints the size in bytes. The next step gets those from
 * its own commit, which only writes files and deletes none: a file that a change deleted would come
 * back from the workspace that the default branch saved.
 */
export const packScript = (id: string, dir: string) => {
  const file = `${DIR}/${id}.sqsh`;

  return [
    "set -e",
    `mkdir -p ${DIR}`,
    // The step is over, so nothing reads them here any more. A submodule is a folder: it stays.
    `git -C ${CHECKOUT} ls-files -z | (cd ${quote(dir)} && xargs -0 -r rm -f --) || true`,
    `mksquashfs ${quote(dir)} ${file} -comp lz4 -no-progress -quiet >&2`,
    `stat -c %s ${file}`,
    `split -b ${PART_BYTES} --numeric-suffixes=1 -a 4 ${file} ${file}.`,
    `rm -f ${file}`,
  ].join("\n");
};

/** Send the parts. Prints a line with the number and the etag of each. */
export const saveScript = (id: string) => {
  const file = `${DIR}/${id}.sqsh`;

  return [
    "set -e -o pipefail",
    `ls ${file}.* | sed 's/.*[.]//' | xargs -P ${LANES} -I N sh -c '${CURL} -T ${file}.N http://${FILES_HOST}/$(echo N | sed "s/^0*//")'`,
    `rm -f ${file}.*`,
  ].join("\n");
};

/** Get an archive of this size and unpack it over `dir`. */
export const loadScript = (id: string, dir: string, bytes: number) => {
  const file = `${DIR}/${id}.sqsh`;

  return [
    "set -e -o pipefail",
    `mkdir -p ${DIR}`,
    // Each part goes to its own place in the file.
    `seq 1 ${partsOf(bytes)} | xargs -P ${LANES} -I N sh -c '${CURL} -o ${file}.N http://${FILES_HOST}/N && dd if=${file}.N of=${file} bs=${PART_BYTES} seek=$((N - 1)) conv=notrunc status=none && rm ${file}.N'`,
    `test "$(stat -c %s ${file})" = ${bytes}`,
    `unsquashfs -f -no-progress -d ${quote(dir)} ${file} >/dev/null`,
    `rm -f ${file}`,
  ].join("\n");
};

/** The etags that `saveScript` printed, in order. */
export const sentParts = (output: string): Array<R2UploadedPart> =>
  output
    .split("\n")
    .flatMap((line) => {
      const [part, etag] = line.trim().split(" ");

      return part === undefined || etag === undefined ? [] : [{ partNumber: Number(part), etag }];
    })
    .toSorted((a, b) => a.partNumber - b.partNumber);
