import { CONTEXT_HOST, type ProjectFile } from "@farstep/contract/Project";
import { type Attachment, MAX_ATTACHMENT_BYTES, safeFileName } from "@farstep/contract/Thread";
import { quote } from "./Box.ts";

/**
 * Files that an agent shows in its chat (`share_files`). One from the workspace goes to project
 * storage first, through the project files host, next to the files that people attach.
 */

/** Types that a browser shows or plays. The rest is a download. */
const TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["pdf", "application/pdf"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["csv", "text/csv"],
  ["md", "text/markdown"],
  ["txt", "text/plain"],
]);

const typeOf = (path: string) =>
  TYPES.get(path.split(".").at(-1)?.toLowerCase() ?? "") ?? "application/octet-stream";

/** Runs in the workspace. Its exit codes are read by `problemOf`. */
export const uploadScript = (path: string, stored: string) => {
  const url = `http://${CONTEXT_HOST}/files/${stored.split("/").map(encodeURIComponent).join("/")}`;

  return [
    `F=${quote(path)}`,
    `[ -f "$F" ] || exit 4`,
    `[ -s "$F" ] || exit 5`,
    `[ "$(wc -c < "$F")" -le ${MAX_ATTACHMENT_BYTES} ] || exit 6`,
    `curl -sS --fail-with-body -H ${quote(`content-type: ${typeOf(path)}`)} -T "$F" ${quote(url)} || exit 7`,
  ].join("\n");
};

export const problemOf = (
  path: string,
  out: { readonly exitCode: number; readonly output: string },
) => {
  if (out.exitCode === 4) return `${path} does not exist in the workspace or the project's files.`;

  if (out.exitCode === 5) return `${path} is empty.`;

  if (out.exitCode === 6) return `${path} is larger than ${MAX_ATTACHMENT_BYTES / 1_000_000} MB.`;

  return `${path} was not stored: ${out.output.trim().slice(0, 300)}`;
};

/** A stored file as an attachment, with the name it had at `path`. */
export const attachmentOf = (file: ProjectFile, path: string): Attachment => ({
  path: file.path,
  name: safeFileName(path.split("/").at(-1) ?? ""),
  contentType: file.contentType,
  size: file.size,
});
