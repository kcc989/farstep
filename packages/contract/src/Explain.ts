import * as Schema from "effect/Schema";
import { ArtifactId } from "./Artifact.ts";
import { ModelChoice } from "./Credential.ts";
import { ThreadId } from "./Ids.ts";
import type { DiffFile } from "./Review.ts";

/**
 * Explanations: an interactive page (an artifact) that explains a thread's change: what is
 * different, how the parts work together, and the choices with their costs. The thread that made
 * the change writes it. Until 2026-12-24 a separate thread did, and a project had settings for it:
 * the parts of the contract that say so are for older apps and deployments.
 */

/** Whether a large change gets a page by itself, and which model writes it. */
export const ExplainSettings = Schema.Struct({
  auto: Schema.Boolean,
  /** Null: the model of the project's threads. */
  model: Schema.NullOr(ModelChoice),
});

export type ExplainSettings = typeof ExplainSettings.Type;

export const DEFAULT_EXPLAIN: ExplainSettings = { auto: true, model: null };

/** The page about one thread's change in one repository. */
export const Explanation = Schema.Struct({
  /** The thread that made the change. */
  threadId: ThreadId,
  repository: Schema.String,
  /** The thread that wrote the page: `threadId`, or for an old page one of its own. */
  guideId: ThreadId,
  /** The commit that the page is about, or that the running work reads. */
  head: Schema.String,
  state: Schema.Literals(["running", "done", "failed"]),
  /** Why there is no page, for state "failed". */
  problem: Schema.NullOr(Schema.String),
  /** The saved page and the commit it explains; an older one stays until the next is ready. */
  page: Schema.NullOr(
    Schema.Struct({ artifactId: ArtifactId, version: Schema.Number, head: Schema.String }),
  ),
  startedAt: Schema.Number,
});

export type Explanation = typeof Explanation.Type;

/** Whether a page is about another commit than the newest one. An unknown commit says nothing. */
export const isOldPage = (item: Pick<Explanation, "page">, head: string | null) =>
  item.page !== null && head !== null && item.page.head !== head;

/** A change is large from this many changed lines, in at least LARGE_FILES files. */
export const LARGE_LINES = 500;

export const LARGE_FILES = 4;

/** Lock files, generated code, snapshots and tests: many lines, and little to explain. */
const NOT_COUNTED =
  /(?:^|\/)(?:[^/]*[.-]lock(?:\.\w+)?|package-lock\.json|go\.sum|dist|vendor|node_modules|generated|__generated__|__snapshots__|__tests__|tests?)(?:\/|$)|\.(?:min\.\w+|snap|svg|map)$|[._](?:test|spec|generated|gen)\.\w+$/;

const counts = (path: string) => !NOT_COUNTED.test(path);

/** Whether a change is large enough to get a page by itself. */
export const isLarge = (
  files: ReadonlyArray<Pick<DiffFile, "path" | "additions" | "deletions">>,
) => {
  const read = files.filter((file) => counts(file.path));

  return (
    read.length >= LARGE_FILES &&
    read.reduce((sum, file) => sum + file.additions + file.deletions, 0) >= LARGE_LINES
  );
};
