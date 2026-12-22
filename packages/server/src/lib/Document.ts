import type { DocumentComment } from "@farstep/contract/Artifact";

export { commentsOf, waitingComments } from "@farstep/contract/Artifact";

/** What `artifact_read` answers for a document: its Markdown, then its comments. */
export const readText = (
  markdown: string,
  comments: ReadonlyArray<{ readonly key: string; readonly comment: DocumentComment }>,
) =>
  comments.length === 0
    ? markdown
    : `${markdown}\n\n---\nComments of the owner (${comments.length}):\n${comments
        .map(
          ({ key, comment }) =>
            `- ${key}${comment.sentAt === null ? " (not sent to you yet)" : ""}: ${comment.quote === "" ? "" : `on "${comment.quote}": `}${comment.text}`,
        )
        .join("\n")}`;
