/**
 * Markdown that is still being written. Half a marker reads as plain text until its other half
 * arrives, so `**bold` would show its stars and then lose them, and "Steps:" with a first "-"
 * under it would flash as a heading. These cuts and closers keep what is shown the same
 * as what it becomes.
 */

/** A last line that is only the start of a marker: a bullet, a rule, a fence, a number. */
const MARKER_LINE = /(^|\n)[ \t]*(?:[-*+=_#>|`~:]+|\d+[.)])[ \t]*$/;

const FENCE = /^\s*(`{3,}|~{3,})/;

/** The lines of a table whose delimiter row is not complete: they still read as a paragraph. */
const openTable = (lines: ReadonlyArray<string>) => {
  let start = lines.length;

  while (start > 0 && (lines[start - 1] ?? "").trimStart().startsWith("|")) start -= 1;

  const table = lines.slice(start);

  // The delimiter row counts once the line after it has started.
  return table.length > 0 && table.length < 3 ? start : null;
};

/** The closers that `text`, the last paragraph, still needs, and the text without a bare opener. */
const closeInline = (text: string) => {
  const open: Array<{ readonly mark: string; readonly at: number }> = [];
  let at = 0;

  while (at < text.length) {
    const char = text.charAt(at);

    if (char === "\\") {
      at += 2;
      continue;
    }

    if (char === "`") {
      const ticks = /^`+/.exec(text.slice(at))?.[0] ?? "`";
      const end = text.indexOf(ticks, at + ticks.length);

      if (end === -1) {
        open.push({ mark: ticks, at });
        break;
      }

      at = end + ticks.length;
      continue;
    }

    if (char === "[") {
      const link = /^\[([^\]\n]*)(\](\([^)\n]*(\))?)?)?/.exec(text.slice(at));

      // A link that is not complete shows its label alone.
      if (link !== null && at + link[0].length === text.length && link[4] === undefined) {
        const image = text.charAt(at - 1) === "!";
        const complete = link[2] === "]";

        if (!complete || link[3] !== undefined)
          return closeInline(
            text.slice(0, image ? at - 1 : at) + (image ? "" : (link[1] ?? "").replace(/`/g, "")),
          );
      }

      at += 1;
      continue;
    }

    if (char === "*" || char === "_" || char === "~") {
      const run = new RegExp(`^\\${char}+`).exec(text.slice(at))?.[0] ?? char;
      const before = text.charAt(at - 1);
      const after = text.charAt(at + run.length);
      const last = open.at(-1);

      if (last !== undefined && last.mark === run && /\S/.test(before)) open.pop();
      else if (
        (after === "" || /\S/.test(after)) &&
        (before === "" || /[\s\p{P}]/u.test(before)) &&
        (char !== "~" || run === "~~") &&
        run.length <= 3
      )
        open.push({ mark: run, at });

      at += run.length;
      continue;
    }

    at += 1;
  }

  let kept = text.trimEnd();

  // Openers with nothing after them yet are not shown.
  while (true) {
    const last = open.at(-1);

    if (last === undefined || last.at + last.mark.length < kept.length) break;

    kept = kept.slice(0, last.at).trimEnd();
    open.pop();
  }

  return (
    kept +
    open
      .map((item) => item.mark)
      .toReversed()
      .join("")
  );
};

/** Where the last paragraph or list item starts: a marker does not reach past its own block. */
const lastBlockStart = (text: string) => {
  let start = 0;

  for (const block of text.matchAll(/\n\s*\n|\n[ \t]*(?:[-*+]|\d+[.)])[ \t]+/g))
    start = block.index + block[0].length;

  return start;
};

/** `text`, a prefix of a Markdown answer, as it should show until more of it arrives. */
export const steadyMarkdown = (text: string): string => {
  const lines = text.split("\n");
  let fence: string | null = null;

  for (const line of lines) {
    const mark = FENCE.exec(line)?.[1];

    if (mark === undefined) continue;

    if (fence === null) fence = mark;
    else if (mark.startsWith(fence)) fence = null;
  }

  // Code shows as it is. Only the first characters of its closing fence are left out.
  if (fence !== null) return text.replace(/\n[`~]{1,2}$/, "");

  if (FENCE.test(lines.at(-1) ?? "")) return text;

  const table = openTable(lines);

  if (table !== null) return steadyMarkdown(lines.slice(0, table).join("\n"));

  const kept = text.replace(MARKER_LINE, "");
  const start = lastBlockStart(kept);

  return kept.slice(0, start) + closeInline(kept.slice(start));
};

/**
 * `text`, a whole Markdown answer, cut to at most `max` characters for a preview, such as the
 * summary on a report card.
 *
 * TODO(owner): today this cuts at exactly `max` characters, so a cut inside a code span leaves a
 * lone backtick and the rest of the preview shows as plain text with a stray "`". Make it:
 * - return `text` as it is when it is no longer than `max`;
 * - otherwise cut at the last whitespace at or before `max` (or at `max` when there is none),
 *   trim the end and add "…";
 * - close any span the cut left open. `steadyMarkdown` above already does that for an answer
 *   that is still being written, so passing the cut text through it should be enough.
 * Then add cases to LiveText.test.ts: a cut inside `lib/Fences.ts`, a cut inside **bold**, and
 * a short text that comes back unchanged.
 */
export const clipMarkdown = (text: string, max: number): string => text.slice(0, max);
