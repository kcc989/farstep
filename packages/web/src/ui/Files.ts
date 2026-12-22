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
      readonly size: number;
      readonly updatedAt: number;
    }
  | { readonly kind: "file"; readonly name: string; readonly file: ProjectFile };

export type FileSort = "edited" | "name" | "size";

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const updatedOf = (entry: Entry) =>
  entry.kind === "folder" ? entry.updatedAt : entry.file.updatedAt;

const sizeOf = (entry: Entry) => (entry.kind === "folder" ? entry.size : entry.file.size);

/** Newest first, A to Z, or largest first. */
const sorted = (entries: ReadonlyArray<Entry>, sort: FileSort): ReadonlyArray<Entry> =>
  entries.toSorted((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true });

    return sort === "size" ? sizeOf(b) - sizeOf(a) : updatedOf(b) - updatedOf(a);
  });

/** Every file under `folder` whose path holds all the words, whatever folder it is in. */
export const filesMatching = (
  files: ReadonlyArray<ProjectFile>,
  folder: string,
  query: string,
  sort: FileSort,
): ReadonlyArray<Entry> => {
  const prefix = folder === "" ? "" : `${folder}/`;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  return sorted(
    files.flatMap((file): ReadonlyArray<Entry> => {
      if (!file.path.startsWith(prefix)) return [];

      const text = file.path.slice(prefix.length).toLowerCase();

      return words.every((word) => text.includes(word))
        ? [{ kind: "file", name: nameOf(file.path), file }]
        : [];
    }),
    sort,
  );
};

/** The folders and files directly inside `folder`. */
export const entriesIn = (
  files: ReadonlyArray<ProjectFile>,
  folder: string,
  sort: FileSort,
): ReadonlyArray<Entry> => {
  const prefix = folder === "" ? "" : `${folder}/`;
  const folders = new Map<string, { count: number; size: number; updatedAt: number }>();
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
    const current = folders.get(name) ?? { count: 0, size: 0, updatedAt: 0 };

    folders.set(name, {
      count: current.count + 1,
      size: current.size + file.size,
      updatedAt: Math.max(current.updatedAt, file.updatedAt),
    });
  }

  const folderEntries: Array<Entry> = [...folders].map(([name, info]) => ({
    kind: "folder",
    path: `${prefix}${name}`,
    name,
    ...info,
  }));

  return sorted([...folderEntries, ...direct], sort);
};
