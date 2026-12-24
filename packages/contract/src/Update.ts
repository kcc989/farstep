import * as Schema from "effect/Schema";

/**
 * The version of this Farstep, what is newer, and an update that an admin starts in the app
 * (docs/self-host.md, "Update in the app").
 */

export const UpdateKind = Schema.Literals(["new", "better", "fixed"]);

export type UpdateKind = typeof UpdateKind.Type;

export const UpdateChange = Schema.Struct({
  /** What changed, in one line. */
  title: Schema.String,
  /** Epoch milliseconds. */
  at: Schema.Number,
  /** From the changelog (changelog/README.md). Missing: only the title is known. */
  kind: Schema.optional(UpdateKind),
  /** What to know about it, in a sentence or two. */
  text: Schema.optional(Schema.String),
});

export type UpdateChange = typeof UpdateChange.Type;

/**
 * - approve: waits until the person approves the sign-in on Cloudflare
 * - working: the new version goes in
 */
export const UpdateState = Schema.Literals(["approve", "working", "done", "failed"]);

export type UpdateState = typeof UpdateState.Type;

export const UpdateRun = Schema.Struct({
  state: UpdateState,
  /** The commit it installs. */
  version: Schema.String,
  /** What Cloudflare shows on its page, for the person to compare. Empty after the approval. */
  code: Schema.String,
  /** Cloudflare's page for the approval. */
  url: Schema.String,
  /** What it did so far, the last one still going on while it works. */
  steps: Schema.Array(Schema.String),
  startedAt: Schema.Number,
  finishedAt: Schema.NullOr(Schema.Number),
  /** What went wrong, for the person. */
  problem: Schema.NullOr(Schema.String),
  /** The end of the log of an update that failed. */
  detail: Schema.NullOr(Schema.String),
});

export type UpdateRun = typeof UpdateRun.Type;

export const DeploymentUpdate = Schema.Struct({
  /** The commit that runs. Null: this copy cannot update itself (GitHub Actions deploys it). */
  version: Schema.NullOr(Schema.String),
  /** What a newer version brings, the newest first. Empty: this is the newest, as far as known. */
  changes: Schema.Array(UpdateChange),
  /** There are more changes than these. */
  more: Schema.Boolean,
  /** What came with the version that runs and the ones before it, the newest first. */
  recent: Schema.optional(Schema.Array(UpdateChange)),
  checkedAt: Schema.NullOr(Schema.Number),
  /** Why it could not look for a newer version. */
  problem: Schema.NullOr(Schema.String),
  run: Schema.NullOr(UpdateRun),
});

export type DeploymentUpdate = typeof DeploymentUpdate.Type;

/** "Farstep is 3 changes behind", for the line that offers an update. */
export const behindText = ({ changes, more }: DeploymentUpdate) =>
  changes.length === 1
    ? "1 change since your version."
    : `${more ? "More than " : ""}${changes.length} changes since your version.`;

const KINDS = [
  ["new", "New"],
  ["better", "Better"],
  ["fixed", "Fixed"],
] as const;

/** The changes under their headings. One with no kind comes first, with no heading. */
export const changeGroups = (changes: ReadonlyArray<UpdateChange>) =>
  [[undefined, ""] as const, ...KINDS].flatMap(([kind, heading]) => {
    const some = changes.filter((change) => change.kind === kind);

    return some.length === 0 ? [] : [{ heading, changes: some }];
  });
