import * as Artifacts from "./Artifacts.ts";
import * as SystemOne from "./SystemOne.ts";

/** How every block that the chat does not show starts. */
const OPENER = "```farstep-";

/** The same text the finished entry shows: the control blocks are for Farstep, not the reader. */
export const shown = (text: string) =>
  Artifacts.withoutArtifactBlocks(
    SystemOne.withoutMessageBlocks(SystemOne.withoutRouteBlock(SystemOne.withoutReportBlock(text))),
  );

/** The length of the longest end of `text` that could be the start of a control block. */
const heldBack = (text: string) => {
  for (let size = Math.min(OPENER.length - 1, text.length); size > 0; size -= 1) {
    if (OPENER.startsWith(text.slice(text.length - size))) return size;
  }

  return 0;
};

/**
 * What to show of an answer that is still being written. A control block that has started
 * but not ended is cut, with all after it, and so is an end that could become such a block.
 */
export const visible = (raw: string) => {
  const text = shown(raw);
  const open = text.indexOf(OPENER);
  // A document's block opens with four backticks: the first is part of the block too.
  const cut = open === -1 ? text : text.slice(0, open).replace(/`+$/, "");

  return cut.slice(0, cut.length - heldBack(cut)).trimEnd();
};

/** An answer in progress: all the model wrote, and what the watchers have of it. */
export interface Draft {
  readonly entryId: string;
  readonly raw: string;
  readonly sent: string;
}

/**
 * Add text to a draft. Returns the new draft and the text to send, which is empty while
 * there is nothing new to show. Sent text is never taken back: when the shown text stops
 * being a continuation of it, nothing more is sent and the finished entry puts it right.
 */
export const grow = (draft: Draft, text: string): readonly [Draft, string] => {
  const raw = draft.raw + text;
  const next = visible(raw);

  return next.length > draft.sent.length && next.startsWith(draft.sent)
    ? [{ ...draft, raw, sent: next }, next.slice(draft.sent.length)]
    : [{ ...draft, raw }, ""];
};
