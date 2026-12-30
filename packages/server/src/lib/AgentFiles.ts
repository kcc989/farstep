import {
  AGENT_DIR,
  AGENT_FILE_BYTES,
  agentOfFile,
  MAX_AGENT_FILES,
} from "@farstep/contract/AgentFile";
import { CI_FILE } from "@farstep/contract/Checks";
import type { Repository } from "@farstep/contract/Project";
import type { ReviewAgent } from "@farstep/contract/ReviewAgent";
import { WORKFLOW_BYTES, WORKFLOW_DIR } from "@farstep/contract/Workflow";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Extension } from "./Extensions.ts";
import type { Host } from "./GitHost.ts";
import type * as Kv from "./Kv.ts";

/**
 * The agents that the files in `.farstep/agents` of a project's repositories make. The files are
 * read from the default branch only: a change must not write the check that it has to pass. The CI
 * file is read with them, for its actions on events (EventActions.ts). An installed extension has
 * the same files, at the commit that the owner said yes to (Extensions.ts). The workflows in
 * `.farstep/workflows` are read with them too (Workflows.ts), but not those of an extension.
 */

export const AgentText = Schema.Struct({
  path: Schema.String,
  /** The git hash of the file, so that one that did not change is not read again. */
  hash: Schema.String,
  /** Null: the file is too long. */
  text: Schema.NullOr(Schema.String),
});

export type AgentText = typeof AgentText.Type;

const Texts = Schema.Array(AgentText);

const Off = Schema.Array(Schema.String);

const OFF_KEY = "agent-files-off";

const textsKey = (slug: string) => `agent-files:${slug.toLowerCase()}`;

/** A merge can bring a new file, and nobody tells the project of each push. */
const FRESH_MS = 60_000;

/** Whether a file of a folder makes an agent. */
export const isAgentFile = (path: string) =>
  path.startsWith(`${AGENT_DIR}/`) &&
  /^[^/]+\.md$/.test(path.slice(AGENT_DIR.length + 1)) &&
  !path.endsWith("/README.md");

const isWorkflowFile = (path: string) =>
  path.startsWith(`${WORKFLOW_DIR}/`) && /^[^/]+\.js$/.test(path.slice(WORKFLOW_DIR.length + 1));

const MAX_WORKFLOW_FILES = 20;

/** The longest CI file whose actions hear of events. */
const CODE_BYTES = 60_000;

const limitOf = (path: string) =>
  path === CI_FILE ? CODE_BYTES : isWorkflowFile(path) ? WORKFLOW_BYTES : AGENT_FILE_BYTES;

type Place = Pick<AgentText, "path" | "hash">;

/** The agent files, the CI file and the workflows among `places`, with the text of those that are not in `known` as they are. */
export const readAll = <E, R>(
  places: Effect.Effect<ReadonlyArray<Place>, E, R>,
  textOf: (place: Place) => Effect.Effect<string, E, R>,
  known: ReadonlyArray<AgentText>,
) =>
  Effect.gen(function* () {
    const all = yield* places;

    const files = [
      ...all
        .filter(({ path }) => isAgentFile(path))
        .toSorted((a, b) => (a.path < b.path ? -1 : 1))
        // One more than may be there, so that the owner sees that there are too many.
        .slice(0, MAX_AGENT_FILES + 1),
      ...all.filter(({ path }) => path === CI_FILE),
      ...all.filter(({ path }) => isWorkflowFile(path)).slice(0, MAX_WORKFLOW_FILES),
    ];

    return yield* Effect.forEach(files, ({ hash, path }) => {
      const same = known.find((item) => item.path === path && item.hash === hash);

      return same === undefined
        ? textOf({ hash, path }).pipe(
            Effect.map((text): AgentText => ({
              path,
              hash,
              text: new TextEncoder().encode(text).length > limitOf(path) ? null : text,
            })),
          )
        : Effect.succeed(same);
    });
  });

/** The same for a repository on a Git host, at a branch or a commit. */
export const readFrom = (
  host: Pick<Host, "folder" | "text">,
  slug: string,
  ref: string,
  known: ReadonlyArray<AgentText>,
  others: ReadonlyArray<string> = [],
) =>
  readAll(
    Effect.forEach(
      [AGENT_DIR, CI_FILE.slice(0, CI_FILE.lastIndexOf("/")), ...others],
      (path) => host.folder(slug, ref, path),
      { concurrency: 3 },
    ).pipe(Effect.map((folders) => folders.flat())),
    ({ path }) => host.text(slug, ref, path),
    known,
  );

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put">;
  readonly repositories: Effect.Effect<ReadonlyArray<Repository>, never, RuntimeContext>;
  readonly extensions: Effect.Effect<ReadonlyArray<Extension>, never, RuntimeContext>;
  /** The files as they are now. `known` need not be read again. Null: they cannot be read now. */
  readonly read: (
    repository: Repository,
    known: ReadonlyArray<AgentText>,
  ) => Effect.Effect<ReadonlyArray<AgentText> | null, never, RuntimeContext>;
}

/** The CI file of a repository or of an extension; `file` is null when it has none. */
export interface CodeFile {
  readonly repository: Repository | null;
  readonly extension: string | null;
  readonly file: AgentText | null;
}

const codeIn = (texts: ReadonlyArray<AgentText>) =>
  texts.find(({ path }) => path === CI_FILE) ?? null;

/** The agents of an extension. They look at the changes of every repository. */
export const agentsOf = ({ files, source }: Extension) =>
  files
    .filter(({ path }) => isAgentFile(path))
    .map(({ path, text }): ReviewAgent => {
      const { repository: _, ...agent } = agentOfFile(`extension:${source}`, path, text);

      return { ...agent, file: `${source}/${path}` };
    });

export const make = ({ extensions, kv, read, repositories }: Deps) => {
  const readAt = new Map<string, number>();

  const textsOf = (slug: string) =>
    kv.get(Texts, textsKey(slug)).pipe(Effect.map(Option.getOrElse((): typeof Texts.Type => [])));

  const off = kv.get(Off, OFF_KEY).pipe(Effect.map(Option.getOrElse((): typeof Off.Type => [])));

  /** As they were read last. */
  const list = Effect.gen(function* () {
    const isOff = yield* off;

    const all = yield* Effect.forEach(yield* repositories, ({ slug }) =>
      textsOf(slug).pipe(
        Effect.map((texts) =>
          texts
            .filter(({ path }) => isAgentFile(path))
            .map(({ path, text }, index): ReviewAgent => {
              const agent = agentOfFile(slug, path, text);

              return {
                ...agent,
                enabled: !isOff.includes(agent.id),
                ...(index < MAX_AGENT_FILES
                  ? undefined
                  : { problem: `A repository can have ${MAX_AGENT_FILES} agent files.` }),
              };
            }),
        ),
      ),
    );

    const added = (yield* extensions).flatMap(agentsOf);

    return [
      ...all.flat(),
      ...added.map((agent) => ({ ...agent, enabled: !isOff.includes(agent.id) })),
    ];
  });

  return {
    list,

    /** The CI files as they were read last. */
    codes: Effect.gen(function* () {
      const own = yield* Effect.forEach(yield* repositories, (repository) =>
        textsOf(repository.slug).pipe(
          Effect.map((texts): CodeFile => ({ repository, extension: null, file: codeIn(texts) })),
        ),
      );

      return [
        ...own,
        ...(yield* extensions).map(({ files, source }): CodeFile => ({
          repository: null,
          extension: source,
          file: codeIn(files),
        })),
      ];
    }),

    /** The programs of workflows as they were read last. */
    workflows: Effect.gen(function* () {
      const all = yield* Effect.forEach(yield* repositories, ({ slug }) =>
        textsOf(slug).pipe(
          Effect.map((texts) =>
            texts.flatMap(({ path, text }) =>
              isWorkflowFile(path) && text !== null ? [{ file: `${slug}/${path}`, text }] : [],
            ),
          ),
        ),
      );

      return all.flat();
    }),

    /**
     * Read the files again, at most once a minute. When a host does not answer, the files from
     * before stay: a check must not go away because of that.
     */
    refresh: Effect.gen(function* () {
      const now = Date.now();

      yield* Effect.forEach(
        (yield* repositories).filter(({ slug }) => now - (readAt.get(slug) ?? 0) >= FRESH_MS),
        (repository) =>
          Effect.gen(function* () {
            const { slug } = repository;

            // Set first, so that two calls at a time read once.
            readAt.set(slug, now);

            const before = yield* textsOf(slug);
            const after = yield* read(repository, before);

            if (after !== null && JSON.stringify(after) !== JSON.stringify(before))
              yield* kv.put(Texts, textsKey(slug), after);
          }),
        { concurrency: 4, discard: true },
      );
    }),

    /** The owner turns one off or on. All else about it is in its file. */
    turn: (id: string, on: boolean) =>
      Effect.gen(function* () {
        const rest = (yield* off).filter((item) => item !== id);

        yield* kv.put(Off, OFF_KEY, on ? rest : [...rest, id]);
      }),
  };
};

export type AgentFiles = ReturnType<typeof make>;
