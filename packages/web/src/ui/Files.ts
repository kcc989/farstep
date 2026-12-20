import type { ProjectFile } from "@farstep/contract/Project";

const UNITS = ["bytes", "KB", "MB", "GB", "TB"];

/** "820 bytes", "12 KB", "1.4 MB", "53.7 GB". */
export const formatBytes = (bytes: number) => {
  let value = bytes;
  let unit = 0;

  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }

  const shown = unit === 0 || value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;

  return `${shown} ${UNITS[unit]}`;
};

export type Entry =
  | {
      readonly kind: "folder";
      readonly path: string;
      readonly name: string;
      readonly count: number;
      readonly updatedAt: number;
    }
  | { readonly kind: "file"; readonly name: string; readonly file: ProjectFile };

/** The folders and files directly inside `folder`, most recently edited first. */
export const entriesIn = (
  files: ReadonlyArray<ProjectFile>,
  folder: string,
): ReadonlyArray<Entry> => {
  const prefix = folder === "" ? "" : `${folder}/`;
  const folders = new Map<string, { count: number; updatedAt: number }>();
  const direct: Array<Entry> = [];

  for (const file of files) {
    if (!file.path.startsWith(prefix)) continue;

    const rest = file.path.slice(prefix.length);
    const slash = rest.indexOf("/");

    if (slash === -1) {
      direct.push({ kind: "file", name: rest, file });
      continue;
    }

    const name = rest.slice(0, slash);
    const current = folders.get(name) ?? { count: 0, updatedAt: 0 };

    folders.set(name, {
      count: current.count + 1,
      updatedAt: Math.max(current.updatedAt, file.updatedAt),
    });
  }

  const folderEntries: Array<Entry> = [...folders].map(([name, info]) => ({
    kind: "folder",
    path: `${prefix}${name}`,
    name,
    ...info,
  }));

  const updated = (entry: Entry) =>
    entry.kind === "folder" ? entry.updatedAt : entry.file.updatedAt;

  return [...folderEntries, ...direct].toSorted((a, b) => updated(b) - updated(a));
};
