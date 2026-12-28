import { AGENT_DIR, MAX_AGENT_FILES } from "@farstep/contract/AgentFile";
import { CI_FILE } from "@farstep/contract/Checks";
import { ProjectScreen, type Repository } from "@farstep/contract/Project";
import type { ReviewAgent } from "@farstep/contract/ReviewAgent";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ListAnswer } from "./ActionCalls.ts";
import { agentsOf, AgentText, readFrom } from "./AgentFiles.ts";
import { type Host, HostRefused } from "./GitHost.ts";
import * as GitHubWork from "./GitHubWork.ts";
import type * as Kv from "./Kv.ts";
import * as Screens from "./Screens.ts";

/**
 * An extension is another repository on GitHub, or a folder of one, with the same files as a
 * project's own: agents in `.farstep/agents`, and actions on events in `.farstep/ci.ts`. It can also
 * have screens (Screens.ts). Farstep keeps the files of the one
 * commit that the owner said yes to, so its author cannot change what runs in the project later.
 */

export const Extension = Schema.Struct({
  /** `owner/name` on GitHub, with the folder after it when it is not the whole repository. */
  source: Schema.String,
  commit: Schema.String,
  files: Schema.Array(AgentText),
});

export type Extension = typeof Extension.Type;

const EXTENSIONS_LIMIT = 10;

/** With this many actions one file is more than a person reads on a card. */
export const ACTIONS_LIMIT = 20;

const PREFIX = "extension:";

/** What the apps know of the screens of all extensions. The extensions themselves are long. */
const SCREENS_KEY = "extensions-screens";

const Summaries = Schema.Array(ProjectScreen);

const keyOf = (source: string) => `${PREFIX}${source.toLowerCase()}`;

export const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * `owner/name` or `owner/name/folder` from what a person gives, such as the address of the page.
 * Null: it is not on GitHub.
 */
export const sourceOf = (text: string) => {
  const found =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([\w.-]+?)(?:\.git)?((?:\/[\w.-]+)*)\/?$/.exec(
      text.trim(),
    );

  // The address of a folder's page has a branch in it, and a branch can have slashes.
  if (found === null || /^\/(?:tree|blob)\/|\/\.+(?:\/|$)/.test(found[3] ?? "")) return null;

  return `${found[1]}/${found[2]}${found[3]}`;
};

/** The repository of a source, and the folder in it with a slash at its end; "" for all of it. */
export const placeOf = (source: string) => {
  const [owner = "", name = "", ...folders] = source.split("/");

  return { slug: `${owner}/${name}`, folder: folders.map((part) => `${part}/`).join("") };
};

/** The files of an extension at a commit. Their paths start in its folder. */
export const readFiles = (host: Pick<Host, "folder" | "text">, source: string, commit: string) => {
  const { folder, slug } = placeOf(source);

  const inside: Pick<Host, "folder" | "text"> = {
    folder: (_slug, ref, path) =>
      host
        .folder(slug, ref, `${folder}${path}`)
        .pipe(
          Effect.map((files) =>
            files.map((file) => ({ ...file, path: file.path.slice(folder.length) })),
          ),
        ),
    text: (_slug, ref, path) => host.text(slug, ref, `${folder}${path}`),
  };

  return Effect.all(
    [readFrom(inside, slug, commit, []), Screens.readScreens(inside, slug, commit)],
    { concurrency: 2 },
  ).pipe(Effect.map((all) => all.flat()));
};

const About = Schema.Struct({ full_name: Schema.String, private: Schema.Boolean });

const Commit = Schema.Struct({ sha: Schema.String });

/** The repository and the commit that a branch, a tag or a part of a commit names now. */
export const locate = (
  call: GitHubWork.Call,
  source: string,
  ref: string | null,
  repositories: ReadonlyArray<Repository>,
) =>
  Effect.gen(function* () {
    const { folder, slug: wanted } = placeOf(source);
    const root = GitHubWork.repoPath(wanted);
    const about = yield* GitHubWork.ask(call, About, "GET", root);

    // A token of the environment can reach more than the owner gave to this project.
    if (about.private && !repositories.some(({ slug }) => isSame(slug, about.full_name)))
      return yield* new HostRefused({
        message: `${about.full_name} is private. Add it to the project first.`,
      });

    const { sha } = yield* GitHubWork.ask(
      call,
      Commit,
      "GET",
      `${root}/commits/${encodeURIComponent(ref ?? "HEAD")}`,
    );

    return { source: `${about.full_name}/${folder}`.replace(/\/$/, ""), commit: sha };
  });

/** What an extension brings, for the owner to read before the yes. */
export interface Look {
  readonly extension: Extension;
  readonly agents: ReadonlyArray<ReviewAgent>;
  readonly actions: ListAnswer["actions"];
  readonly screens: ReadonlyArray<Screens.ScreenSpec>;
  /** The commit that is installed now, and its screens: an update must not hide what they get. */
  readonly before: string | null;
  readonly screensBefore: ReadonlyArray<Screens.ScreenSpec>;
}

/** What is wrong with an extension. Nothing of it is installed then. */
const problemOf = (
  { files, source }: Extension,
  agents: ReadonlyArray<ReviewAgent>,
  { actions, problem }: ListAnswer,
  { problem: wrongScreen, screens }: Screens.Screens,
) => {
  const wrong = agents.find((agent) => agent.problem !== undefined);

  if (wrong !== undefined) return `${wrong.file} cannot be used: ${wrong.problem}`;

  if (agents.length > MAX_AGENT_FILES)
    return `It has more than ${MAX_AGENT_FILES} agent files in ${AGENT_DIR}.`;

  if (files.some(({ path, text }) => path === CI_FILE && text === null))
    return `${CI_FILE} is too long.`;

  if (problem !== null) return `${CI_FILE} cannot be used: ${problem}`;

  if (actions.length > ACTIONS_LIMIT) return `${CI_FILE} has more than ${ACTIONS_LIMIT} actions.`;

  if (wrongScreen !== null) return wrongScreen;

  return agents.length + actions.length + screens.length === 0
    ? `${source} has no agent files in ${AGENT_DIR}, no actions on events in ${CI_FILE} and no screens in ${Screens.SCREEN_DIR}.`
    : null;
};

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "list" | "put" | "remove">;
  /** The files of a commit, the newest one with no `ref`. A string is why they cannot be read. */
  readonly read: (
    source: string,
    ref: string | null,
  ) => Effect.Effect<Extension | string, never, RuntimeContext>;
  /** The actions on events of a CI file. Null: it cannot be asked now. */
  readonly actions: (source: string) => Effect.Effect<ListAnswer | null, never, RuntimeContext>;
}

export const make = ({ actions: actionsOf, kv, read }: Deps) => {
  const list = kv
    .list(Extension, PREFIX)
    .pipe(Effect.map((rows) => rows.map(([, extension]) => extension)));

  const screens = list.pipe(
    Effect.map((all) => all.flatMap((extension) => Screens.screensOf(extension).screens)),
  );

  const saveSummaries = screens.pipe(
    Effect.flatMap((all) => kv.put(Summaries, SCREENS_KEY, all.map(Screens.summaryOf))),
  );

  return {
    list,

    /** For the apps, with the project. */
    screens: kv.get(Summaries, SCREENS_KEY).pipe(Effect.map(Option.getOrElse(() => []))),

    screen: (id: string) =>
      screens.pipe(Effect.map((all) => all.find((screen) => screen.id === id) ?? null)),

    /** Read one that is not installed yet. A string is why it cannot be. */
    look: (
      source: string,
      ref: string | null,
    ): Effect.Effect<Look | string, never, RuntimeContext> =>
      Effect.gen(function* () {
        const extension = yield* read(source, ref);

        if (Schema.is(Schema.String)(extension)) return extension;

        const installed = yield* list;
        const before = installed.find((item) => isSame(item.source, extension.source));

        if (before === undefined && installed.length >= EXTENSIONS_LIMIT)
          return `The project has ${EXTENSIONS_LIMIT} extensions, which is the most. Remove one first.`;

        const code = extension.files.find(({ path }) => path === CI_FILE)?.text ?? null;

        const answer: ListAnswer | null =
          code === null ? { actions: [], problem: null } : yield* actionsOf(code);

        if (answer === null) return "Its code cannot be read now. Try again in a minute.";

        const agents = agentsOf(extension);
        const own = Screens.screensOf(extension);

        const others = installed
          .filter((item) => item !== before)
          .flatMap((item) => Screens.screensOf(item).screens);

        if (
          [...own.screens, ...others].filter(({ tab }) => tab !== undefined).length >
          Screens.SCREEN_TABS_LIMIT
        )
          return `The extensions of a project can add ${Screens.SCREEN_TABS_LIMIT} tabs together. Remove one first.`;

        return (
          problemOf(extension, agents, answer, own) ?? {
            extension,
            agents,
            actions: answer.actions,
            screens: own.screens,
            before: before?.commit ?? null,
            screensBefore: before === undefined ? [] : Screens.screensOf(before).screens,
          }
        );
      }),

    /** Also takes the place of an older commit of the same one. */
    install: (extension: Extension) =>
      Effect.andThen(kv.put(Extension, keyOf(extension.source), extension), saveSummaries),

    remove: (source: string) => Effect.andThen(kv.remove(keyOf(source)), saveSummaries),
  };
};

export type Extensions = ReturnType<typeof make>;

/** For agents, who install one for the owner or write one. */
export const EXTENSIONS_GUIDE = `Extensions: other repositories on GitHub whose agents, code on events and screens work in this project. An extension has the same files as a project's own: ${AGENT_DIR}/<name>.md, and actions on events in ${CI_FILE}. Only an extension can have screens. Its agents look at the changes of all repositories, and its code hears the events of all. It stays at the commit that the owner said yes to. extension_install adds one or takes a newer version, extension_remove removes one. To share what this project has, put these files in a public repository, or in a folder of one: the source is then owner/name/folder.

${Screens.SCREENS_GUIDE}`;
