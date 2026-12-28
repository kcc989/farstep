/**
 * Patterns of file paths: `**` is any folders, `*` is any part of a name, `?` is one character, and a
 * pattern with no `/` fits a file name anywhere.
 *
 * People from outside write some of them, in the files of an extension. So they do not become a
 * regular expression, where a few `**` can take hours: here each part of a pattern goes over the path
 * once.
 */

/** A `**` with a slash after it can also be no folder at all. */
const ANY_FOLDERS = "**/";

const partsOf = (glob: string) => {
  const parts = glob.replace(/^\.?\//, "").match(/\*\*\/|\*\*|\*|\?|[^*?]+/g) ?? [];

  return glob.includes("/") ? parts : [ANY_FOLDERS, ...parts];
};

/** Where a part can end in the path, from the places where the parts before it can end. */
const step = (part: string, path: string, from: ReadonlyArray<boolean>) => {
  const to = Array.from(from, () => false);
  /** A wildcard has started at this place or before it. */
  let open = false;

  for (let at = 0; at < from.length; at++) {
    const starts = from[at] === true;
    const last = path[at - 1];

    if (part === ANY_FOLDERS) {
      to[at] = starts || (open && last === "/");
      open ||= starts;
    } else if (part === "**" || part === "*") {
      open = starts || (open && (part === "**" || last !== "/"));
      to[at] = open;
    } else if (part === "?") to[at] = from[at - 1] === true && last !== "/";
    else if (starts && path.startsWith(part, at)) to[at + part.length] = true;
  }

  return to;
};

/** Whether one path is one that the pattern names. */
export const matches = (glob: string) => {
  const parts = partsOf(glob);
  const end = parts.at(-1) ?? "";
  const literalEnd = /[*?]/.test(end) ? "" : end;

  return (path: string) => {
    // Most paths fail here, at almost no cost.
    if (!path.endsWith(literalEnd)) return false;

    let places: ReadonlyArray<boolean> = Array.from(
      { length: path.length + 1 },
      (_, at) => at === 0,
    );

    for (const part of parts) {
      places = step(part, path, places);

      if (!places.includes(true)) return false;
    }

    return places[path.length] === true;
  };
};
