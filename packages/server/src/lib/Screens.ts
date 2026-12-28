import { fieldsOf, listOf } from "@farstep/contract/AgentFile";
import {
  fileTypeOf,
  normalizeFilePath,
  ProjectIcon,
  type ProjectScreen,
  tabNameOf,
} from "@farstep/contract/Project";
import { ATTACHMENTS_FOLDER } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { AgentText } from "./AgentFiles.ts";
import type { Extension } from "./Extensions.ts";
import type { Host } from "./GitHost.ts";
import { fits } from "./ReviewAgents.ts";

/**
 * The screens of an extension: each is one HTML file in `.farstep/screens`. A comment at its top
 * says where it shows and what it may read. The owner reads that on the card before the install, and
 * the server holds the screen to it.
 */

export const SCREEN_DIR = ".farstep/screens";

/** With more in one extension, the card is more than a person reads. */
export const MAX_SCREENS = 5;

/** The most tabs that the extensions of a project add to its side panel together. */
export const SCREEN_TABS_LIMIT = 5;

/** A longer file is not read. */
export const SCREEN_BYTES = 100_000;

const LIST_LIMIT = 40;

const PACKAGES_LIMIT = 5;

/** A longer pattern is not one that a person reads on the card. */
const PATTERN_LIMIT = 200;

const WILDCARDS_LIMIT = 10;

/** What a person does not see, such as a mark that turns the direction of the text on the card. */
const HIDDEN = /(?![\t\r\n])[\p{C}\p{Zl}\p{Zp}]/u;

const KEYS = ["name", "tab", "icon", "opens", "files", "packages"];

/** What a screen file says of itself, with its page. */
export interface ScreenSpec extends ProjectScreen {
  /** Patterns of the project files that it may read at any time. */
  readonly files: ReadonlyArray<string>;
  /** Exact versions of npm packages that it loads: `three@0.180.0`. */
  readonly packages: ReadonlyArray<string>;
  readonly html: string;
}

export const isScreenFile = (path: string) =>
  path.startsWith(`${SCREEN_DIR}/`) && /^[\w-]+\.html$/.test(path.slice(SCREEN_DIR.length + 1));

/** The screen files of a repository at a commit. */
export const readScreens = (host: Pick<Host, "folder" | "text">, slug: string, commit: string) =>
  host.folder(slug, commit, SCREEN_DIR).pipe(
    Effect.flatMap((found) =>
      Effect.forEach(
        found
          .filter(({ path }) => isScreenFile(path))
          .toSorted((a, b) => (a.path < b.path ? -1 : 1))
          // One more than may be there, so that the owner hears that there are too many.
          .slice(0, MAX_SCREENS + 1),
        ({ hash, path }) =>
          host.text(slug, commit, path).pipe(
            Effect.map((text): AgentText => ({
              path,
              hash,
              text: new TextEncoder().encode(text).length > SCREEN_BYTES ? null : text,
            })),
          ),
        { concurrency: 3 },
      ),
    ),
  );

const HEAD = /^\s*<!--\r?\n([\s\S]*?)\r?\n-->/;

/** An exact version, because npm never changes one. A range would let its author change what runs. */
const PACKAGE =
  /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const isText = Schema.is(Schema.String);

const isIcon = Schema.is(ProjectIcon);

/** One screen file. A string is what is wrong with it. */
const parse = (extension: string, path: string, text: string | null): ScreenSpec | string => {
  if (text === null) return `it is longer than ${SCREEN_BYTES} bytes.`;

  const head = HEAD.exec(text)?.[1];

  if (head === undefined) return "it does not start with a comment that has its keys.";

  if (HIDDEN.test(head)) return "its keys have a character that does not show.";

  const fields = fieldsOf(head, KEYS);

  if (isText(fields)) return fields;

  const base = path.slice(SCREEN_DIR.length + 1).replace(/\.html$/, "");
  const tab = fields.get("tab");
  const icon = fields.get("icon") ?? "star";

  const opens = listOf(fields.get("opens") ?? "").map((item) =>
    item.replace(/^\./, "").toLowerCase(),
  );

  const files = listOf(fields.get("files") ?? "");
  const packages = listOf(fields.get("packages") ?? "");

  if (tab === undefined && opens.length === 0) return `it needs "tab" or "opens".`;

  if (!isIcon(icon)) return `"icon" must be one of: ${ProjectIcon.literals.join(", ")}.`;

  if (Math.max(opens.length, files.length) > LIST_LIMIT)
    return `"opens" and "files" can have ${LIST_LIMIT} items each.`;

  const type = opens.find((item) => !/^[a-z0-9]{1,12}$/.test(item));

  if (type !== undefined) return `"${type}" is not a file type such as .glb.`;

  const long = files.find(
    (item) => item.length > PATTERN_LIMIT || item.split("*").length - 1 > WILDCARDS_LIMIT,
  );

  if (long !== undefined)
    return `"${long.slice(0, 40)}…" is too long: a pattern can have ${PATTERN_LIMIT} characters and ${WILDCARDS_LIMIT} stars.`;

  if (packages.length > PACKAGES_LIMIT) return `"packages" can have ${PACKAGES_LIMIT} items.`;

  const loose = packages.find((item) => !PACKAGE.test(item));

  if (loose !== undefined)
    return `"${loose}" is not an exact version of an npm package, such as three@0.180.0.`;

  return {
    id: `${extension}/${base}`,
    name: (fields.get("name") ?? base).trim(),
    extension,
    ...(tab === undefined ? undefined : { tab: { name: tabNameOf(tab), icon } }),
    opens,
    files,
    packages,
    html: text,
  };
};

export interface Screens {
  readonly screens: ReadonlyArray<ScreenSpec>;
  /** What is wrong with the first file that cannot be used. */
  readonly problem: string | null;
}

export const screensOf = ({ files, source }: Extension): Screens => {
  const found = files.filter(({ path }) => isScreenFile(path));
  const screens: Array<ScreenSpec> = [];

  if (found.length > MAX_SCREENS)
    return { screens, problem: `It has more than ${MAX_SCREENS} screens in ${SCREEN_DIR}.` };

  for (const { path, text } of found) {
    const screen = parse(source, path, text);

    if (isText(screen)) return { screens, problem: `${path} cannot be used: ${screen}` };

    screens.push(screen);
  }

  return { screens, problem: null };
};

/** What the apps know of a screen before they show it. */
export const summaryOf = ({ extension, id, name, opens, tab }: ScreenSpec): ProjectScreen => ({
  id,
  name,
  extension,
  ...(tab === undefined ? undefined : { tab }),
  opens,
});

/** The folders of exact versions, with a slash at the end: a policy covers all under it. */
export const sourcesOf = ({ packages }: Pick<ScreenSpec, "packages">) =>
  packages.map((item) => `https://cdn.jsdelivr.net/npm/${item}/`);

/** Settings and skills, and the files that people sent in a chat: no pattern covers these. */
const isPrivate = (path: string) =>
  path.startsWith(`${ATTACHMENTS_FOLDER}/`) || path.split("/").some((part) => part.startsWith("."));

/** Whether a screen may read a file. `opened`: the person opened this file with the screen. */
export const mayRead = (
  { files, opens }: Pick<ScreenSpec, "files" | "opens">,
  rawPath: string,
  opened: boolean,
) => {
  const path = normalizeFilePath(rawPath);

  if (path === null) return false;

  return (
    (opened && opens.includes(fileTypeOf(path))) ||
    // `fits` takes no pattern for "all files".
    (files.length > 0 && !isPrivate(path) && fits(files, [path]))
  );
};

/** For agents who write one. */
export const SCREENS_GUIDE = `A screen is one self-contained file ${SCREEN_DIR}/<name>.html, at most ${SCREEN_BYTES} bytes. It starts with a comment "<!--", then one key on each line, then "-->" on a line of its own. Keys: name; tab: a name, for a tab in the side panel; icon: ${ProjectIcon.literals.join(", ")}; opens: [.glb, .mp3], the types of the files that it shows when a person opens one (Farstep's own previews of text, Markdown and pictures go first); files: [assets/**], the project files that it may read at any time; packages: [three@0.180.0], npm packages at exact versions, which it loads from https://cdn.jsdelivr.net/npm/<package>/<file>. It needs tab or opens. It has no network and no other rights. Its code calls: await farstep.files.opened() for the file that the person opened, or null in the tab: {path, name, size, type, updatedAt}; await farstep.files.list() for the files that it may read; await farstep.files.read(path) for a Blob. Safari and the Mac app do not tell Farstep what an error in it was, so it catches its errors and says on the page what is wrong. A frame that it makes cannot be read from outside, only with postMessage. <link rel="stylesheet" href="farstep.css"> gives it Farstep's look.`;
