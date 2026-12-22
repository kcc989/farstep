/**
 * The control blocks a model writes for Farstep: ```farstep-route, ```farstep-message and
 * ```farstep-report fences around JSON. A regex that ends a block at the next three
 * backticks breaks when a JSON string holds backticks (a task that quotes a fence), so the
 * block ends only at a run of backticks outside a JSON string. A raw line break ends any
 * string, since JSON strings cannot hold one, so a closing fence on its own line always counts.
 */

export interface Fence {
  /** Where the opening backticks start. */
  readonly start: number;
  /** Just after the closing backticks, or the end of the text when the block never closes. */
  readonly end: number;
  readonly body: string;
  /** False when the text ends inside the block. */
  readonly closed: boolean;
}

/** The ```farstep-<name> blocks of `text`, in order. */
export const fences = (text: string, name: string): ReadonlyArray<Fence> => {
  const opener = new RegExp(`(\`{3,})farstep-${name}(?![\\w-])`, "g");
  const found: Array<Fence> = [];
  let from = 0;

  for (;;) {
    opener.lastIndex = from;

    const open = opener.exec(text);

    if (open === null) return found;

    const ticks = open[1]?.length ?? 3;
    const bodyStart = open.index + open[0].length;
    let inString = false;
    let escaped = false;
    let index = bodyStart;
    let fence: Fence | null = null;

    while (index < text.length && fence === null) {
      const char = text[index];

      if (char === "\n") {
        inString = false;
        escaped = false;
      } else if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "`") {
        let run = 0;

        while (text[index + run] === "`") run += 1;

        if (run >= ticks)
          fence = {
            start: open.index,
            end: index + run,
            body: text.slice(bodyStart, index),
            closed: true,
          };

        index += run;
        continue;
      }

      index += 1;
    }

    fence ??= { start: open.index, end: text.length, body: text.slice(bodyStart), closed: false };
    found.push(fence);
    from = fence.end;
  }
};

/** `text` without its ```farstep-<name> blocks. A block that never closes takes the rest. */
export const withoutFences = (text: string, name: string) => {
  let out = "";
  let at = 0;

  for (const fence of fences(text, name)) {
    out += text.slice(at, fence.start);
    at = fence.end;
  }

  return (out + text.slice(at)).trim();
};
