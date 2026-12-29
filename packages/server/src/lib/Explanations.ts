import type { ArtifactSummary } from "@farstep/contract/Artifact";
import { DEFAULT_EXPLAIN, Explanation, ExplainSettings, isLarge } from "@farstep/contract/Explain";
import type { ThreadId } from "@farstep/contract/Ids";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { quote } from "./Box.ts";
import type * as Kv from "./Kv.ts";
import type { Place } from "./WorkTree.ts";

/**
 * Which page explains which change. The thread that made a change writes its page, as any other
 * artifact and with the skill in ExplainGuide.ts. A line in the page's head names the change, so
 * that its card links to the page and says when a newer commit made it old.
 */

type Store = Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;

const SETTINGS = "explain-settings";

const PREFIX = "explain:";

const keyOf = (thread: string, repository: string) =>
  `${PREFIX}${thread}:${repository.toLowerCase()}`;

/** The change that a page's head names. */
export const changeOf = (html: string) => {
  const [, repository, head] =
    /<meta\s+name="explains"\s+content="([^"@\s]+)@([0-9a-f]{40,64})"/.exec(html) ?? [];

  return repository === undefined || head === undefined ? null : { repository, head };
};

/** Prints how many lines a thread's commits changed in each file of a checkout. */
export const sizeScript = ({ dir, repo }: Place) => {
  const main = quote(repo.defaultBranch);

  // A repository stored in Farstep is the remote `base`; `origin` is the thread's copy of it.
  return `cd /workspace/${quote(dir)} && R=$(git rev-parse -q --verify base/${main} || git rev-parse -q --verify origin/${main}) && git -c core.quotePath=false diff --numstat "$R...HEAD"`;
};

/** Whether what `sizeScript` printed is a large change. A binary file has "-" for its lines. */
export const isLargeSize = (output: string) =>
  isLarge(
    output.split("\n").flatMap((line) => {
      const [additions, deletions, path] = line.split("\t");

      return path === undefined
        ? []
        : [{ path, additions: Number(additions) || 0, deletions: Number(deletions) || 0 }];
    }),
  );

/** What an agent reads, once, when it reports a large change as done. */
export const ASK =
  'The report is saved, but your turn goes on: this change is large, so the owner gets an artifact that explains it. Commit all your work, then read page_guide of the "artifacts" MCP server with `about` set to "change", make the artifact, and call work_report again. If the owner said that they want no such artifact, or the project has one for this change, only call work_report again.';

/** What the button on a change's card sends to its thread, in the person's name. */
export const request = (repository: string | null) =>
  `Make an artifact that explains this change${repository === null ? "" : ` in ${repository}`}, at its newest commit.`;

export const make = (
  kv: Store,
  eraseGuide: (id: ThreadId) => Effect.Effect<void, never, RuntimeContext>,
) => {
  const all = (thread: string | null) =>
    kv.list(Explanation, thread === null ? PREFIX : `${PREFIX}${thread}:`);

  return {
    /**
     * Until 2026-12-24 a project had a switch for these pages. An owner who turned them off gets no
     * request for one, and an older app can still use the switch.
     */
    settings: kv.get(ExplainSettings, SETTINGS).pipe(
      Effect.map(Option.getOrElse(() => DEFAULT_EXPLAIN)),
      Effect.map(({ auto }) => ({ auto, model: null })),
    ),

    saveSettings: ({ auto }: ExplainSettings) => {
      const next = { auto, model: null };

      return kv.put(ExplainSettings, SETTINGS, next).pipe(Effect.as(next));
    },

    /** The pages. Until 2026-12-24 a record could also be of work with no page yet. */
    list: (thread: ThreadId | null) =>
      Effect.map(all(thread), (rows) =>
        rows.flatMap(([, item]) =>
          item.page === null ? [] : [{ ...item, state: "done" as const, problem: null }],
        ),
      ),

    /** Remember which change a page that was just saved explains. */
    saved: ({ id, version, threadId, updatedAt }: ArtifactSummary, html: string) => {
      const change = changeOf(html);

      return change === null
        ? Effect.void
        : kv.put(Explanation, keyOf(threadId, change.repository), {
            threadId,
            repository: change.repository,
            guideId: threadId,
            head: change.head,
            state: "done",
            problem: null,
            page: { artifactId: id, version, head: change.head },
            startedAt: updatedAt,
          });
    },

    /** Remove the records of one thread, or of the whole project. The pages stay. */
    drop: (thread: ThreadId | null) =>
      Effect.flatMap(all(thread), (rows) =>
        Effect.forEach(
          rows,
          ([key, { threadId, guideId }]) =>
            Effect.gen(function* () {
              yield* kv.remove(key);

              // Until 2026-12-24 a thread of its own wrote the page.
              if (guideId !== threadId)
                yield* eraseGuide(guideId).pipe(
                  Effect.catchCause((cause) => Effect.logWarning("guide not erased", cause)),
                );
            }),
          { concurrency: 4, discard: true },
        ),
      ),
  };
};
