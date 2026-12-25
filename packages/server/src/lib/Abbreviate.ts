import * as WorkspaceTools from "./WorkspaceTools.ts";

/**
 * Text that is too long for its place keeps its start and its end: the start says what ran, and the
 * verdict of a test or a build stands at the end. All sizes are UTF-16 units, as `length` counts.
 */

/** The line that stands where text was left out. It gives no size: a second cut would make it wrong. */
const gapLine = (log: string | null) =>
  `\n\n[Part of this text is left out here${log === null ? "" : `. The whole output was saved in ${log}, which may be gone now`}]\n\n`;

const GAP_LINE =
  /\n\n\[Part of this text is left out here(?:\. The whole output was saved in (\/tmp\/command-\w+), which may be gone now)?\]\n\n/;

/** For a limit that has no room for a sentence. */
const SMALL_GAP = "…";

/** The end gets the rest. */
const HEAD_SHARE = 1 / 3;

/** The line of a shell result that says how the command ended (`WorkspaceTools.commandText`). */
const STATUS = /^exit \d+\n/;

/** Whether `abbreviated` left something out of this text. */
export const isAbbreviated = (text: string) => GAP_LINE.test(text);

/** What stands before and after an earlier cut, so that a second cut leaves one line and not two. */
const partsOf = (text: string) => {
  const shell = WorkspaceTools.leftOutIn(text);

  if (shell !== null) return shell;

  const own = GAP_LINE.exec(text);

  return own === null
    ? { before: text, after: text, log: null }
    : {
        before: text.slice(0, own.index),
        after: text.slice(own.index + own[0].length),
        log: own[1] ?? null,
      };
};

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Whether a cut at this place would divide one character. */
const divides = (text: string, at: number) =>
  at > 0 && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

const startOf = (text: string, size: number) =>
  text.slice(0, divides(text, size) ? size - 1 : size);

const endOf = (text: string, size: number) => {
  const at = text.length - size;

  return text.slice(divides(text, at) ? at + 1 : at);
};

/**
 * At most `limit` units of a text: its start, a line that says that something is left out, and
 * more of its end. A text that fits comes back as it is. The name of the file with the whole
 * output stays when Farstep's shell gave one and it fits. The file itself is never read.
 */
export const abbreviated = (text: string, limit: number): string => {
  if (text.length <= limit) return text;

  if (limit < 1) return "";

  const { before, after, log } = partsOf(text);

  // The text around the line gets at least as much room as the line.
  const gap = [gapLine(log), gapLine(null)].find((line) => line.length * 2 <= limit) ?? SMALL_GAP;

  const room = Math.floor(limit) - gap.length;
  const status = STATUS.exec(before)?.[0].length ?? 0;

  const wanted = Math.max(Math.ceil(room * HEAD_SHARE), Math.min(status, Math.ceil(room / 2)));

  const tail = Math.min(after.length, room - Math.min(wanted, before.length));
  const head = Math.min(before.length, room - tail);

  return `${startOf(before, head)}${gap}${endOf(after, tail)}`;
};

/** The most of one tool result that a transcript keeps. */
export const TRANSCRIPT_LIMIT = 20_000;

/** How the search results of each agent start (`formatSearch` in the contract). */
const SEARCH = /^Web search results for /;

/**
 * A tool result for the transcript. Search results have no verdict and keep only their start: the
 * clients read their sources from it, and it decides which pages the agent may open (`Pages.foundBy`).
 */
export const transcriptOf = (output: string) =>
  SEARCH.test(output) ? output.slice(0, TRANSCRIPT_LIMIT) : abbreviated(output, TRANSCRIPT_LIMIT);

/** A tool result for the transcript, and all of it when that keeps only a part. */
export const keptOf = (output: string) =>
  output.length > TRANSCRIPT_LIMIT ? { output: transcriptOf(output), whole: output } : { output };

const END_LOST = "\n[The transcript stops here. The end of this output may be missing.]";

/**
 * A stored tool result for a model that has not seen it. Older transcripts kept only the first
 * `TRANSCRIPT_LIMIT` units, so the last words of such a result are not its verdict: it says so.
 */
export const resultOf = (output: string, limit: number) =>
  output.length === TRANSCRIPT_LIMIT && !isAbbreviated(output)
    ? abbreviated(`${abbreviated(output, limit - END_LOST.length)}${END_LOST}`, limit)
    : abbreviated(output, limit);
