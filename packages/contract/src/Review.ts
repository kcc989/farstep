import * as Schema from "effect/Schema";
import type { SentComments } from "./Thread.ts";

/**
 * Review of a thread's branch: the diff against its base, and the owner's
 * comments on lines, sent back to the agent as one message.
 *
 * The shapes name no code host. A diff source (GitHub now) turns its answer into
 * a BranchDiff; a file's `patch` is unified-diff hunks, which git and every git
 * host write the same way.
 */

export const DiffFileStatus = Schema.Literals(["added", "modified", "removed", "renamed"]);

export type DiffFileStatus = typeof DiffFileStatus.Type;

export const DiffFile = Schema.Struct({
  path: Schema.String,
  /** The path before a rename. */
  previousPath: Schema.NullOr(Schema.String),
  status: DiffFileStatus,
  additions: Schema.Number,
  deletions: Schema.Number,
  /** Unified-diff hunks; null for a binary file or one too large for the source to send. */
  patch: Schema.NullOr(Schema.String),
});

export type DiffFile = typeof DiffFile.Type;

export const BranchDiff = Schema.Struct({
  /** Where the diff came from, for display: `owner/name` on GitHub. */
  repository: Schema.String,
  /** The branch the work merges into. */
  base: Schema.String,
  /** The thread's branch. */
  head: Schema.String,
  /** The commit the diff shows; null when the source does not say. */
  headSha: Schema.NullOr(Schema.String),
  files: Schema.Array(DiffFile),
  /** The source sent only a part of the files. */
  truncated: Schema.Boolean,
  /** The same diff on the code host, when it has a page for it. */
  url: Schema.NullOr(Schema.String),
});

export type BranchDiff = typeof BranchDiff.Type;

export const DiffScope = Schema.Literals(["all", "turn"]);

export type DiffScope = typeof DiffScope.Type;

export const ChangeCommit = Schema.Struct({
  sha: Schema.String,
  /** The first line of its message. */
  title: Schema.String,
  at: Schema.Number,
});

export type ChangeCommit = typeof ChangeCommit.Type;

/** What a change says of itself. */
export const ChangeAbout = Schema.Struct({
  /** Markdown; empty when nobody wrote any. */
  description: Schema.String,
  /** Oldest first, at most 100. Empty also when they are not known. */
  commits: Schema.Array(ChangeCommit),
});

export type ChangeAbout = typeof ChangeAbout.Type;

/** A thread's diff, or the reason there is none to show. */
export const ThreadDiff = Schema.Struct({
  diff: Schema.NullOr(BranchDiff),
  problem: Schema.NullOr(Schema.String),
  /** Only when it was asked for. */
  about: Schema.optionalKey(ChangeAbout),
});

export type ThreadDiff = typeof ThreadDiff.Type;

/** The side of the diff a line is on: `old` for a removed line, `new` for the rest. */
export const DiffSide = Schema.Literals(["old", "new"]);

export type DiffSide = typeof DiffSide.Type;

export const ReviewComment = Schema.Struct({
  path: Schema.String,
  side: DiffSide,
  /** The line number in the file on that side. */
  line: Schema.Number,
  /** The line's text, so the agent finds it after the file changed. */
  code: Schema.String,
  text: Schema.String,
});

export type ReviewComment = typeof ReviewComment.Type;

export const MAX_REVIEW_COMMENTS = 100;
export const MAX_REVIEW_TEXT = 4000;

/* ---------- Unified diff ---------- */

export type DiffRow =
  | { readonly kind: "hunk"; readonly text: string }
  | {
      readonly kind: "context" | "add" | "del";
      /** Line numbers before and after; null on the side the line is not on. */
      readonly old: number | null;
      readonly new: number | null;
      readonly text: string;
    };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The rows of a file's patch, with line numbers on both sides. */
export const rowsOf = (patch: string): ReadonlyArray<DiffRow> => {
  const rows: Array<DiffRow> = [];
  let before = 0;
  let after = 0;

  for (const line of patch.split("\n")) {
    const hunk = HUNK.exec(line);

    if (hunk !== null) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      rows.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", old: null, new: after, text: line.slice(1) });
      after += 1;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", old: before, new: null, text: line.slice(1) });
      before += 1;
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "context", old: before, new: after, text: line.slice(1) });
      before += 1;
      after += 1;
    }
    // "\ No newline at end of file" and a trailing empty string are not lines of the file.
  }

  return rows;
};

/** The side and line a comment on this row names; null for a hunk header. */
export const anchorOf = (row: DiffRow): { side: DiffSide; line: number } | null => {
  if (row.kind === "hunk") return null;

  return row.old !== null && row.new === null
    ? { side: "old", line: row.old }
    : { side: "new", line: row.new ?? 0 };
};

export const commentKey = (comment: Pick<ReviewComment, "path" | "side" | "line">) =>
  `${comment.path}\n${comment.side}\n${comment.line}`;

/* ---------- The message to the agent ---------- */

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `   ${line}`)
    .join("\n");

const placeOf = ({ line, path, side }: ReviewComment) =>
  `${path} line ${line}${side === "old" ? ", removed line" : ""}`;

const codeOf = ({ code }: ReviewComment) => code.trim().slice(0, 200);

/**
 * The review as the message the agent reads (and the thread shows): one
 * numbered item per comment with its file, line and the line's text.
 */
export const reviewMessage = (
  comments: ReadonlyArray<ReviewComment>,
  note: string,
  diff: { readonly head: string; readonly headSha: string | null } | null,
): string => {
  const count = comments.length === 1 ? "1 comment" : `${comments.length} comments`;

  const where =
    diff === null
      ? ""
      : ` on ${diff.head}${diff.headSha === null ? "" : ` at ${diff.headSha.slice(0, 7)}`}`;

  // Plain text: the thread shows the owner's messages as typed.
  const items = comments.map((comment, index) => {
    return [
      `${index + 1}. ${placeOf(comment)}`,
      `   > ${codeOf(comment)}`,
      quoted(comment.text.trim()),
    ].join("\n");
  });

  return [
    comments.length === 0 ? `Review${where}` : `Review${where}: ${count}`,
    note.trim(),
    ...items,
    comments.length === 0
      ? ""
      : "Address each comment on this branch, then say what you changed for each one.",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
};

/** The same comments for the cards in the chat. None: the review is only a note. */
export const sentFromReview = (
  comments: ReadonlyArray<ReviewComment>,
  note: string,
): SentComments | undefined =>
  comments.length === 0
    ? undefined
    : {
        on: "change",
        note: note.trim(),
        items: comments.map((comment) => ({
          place: placeOf(comment),
          quote: codeOf(comment),
          text: comment.text.trim(),
        })),
      };
