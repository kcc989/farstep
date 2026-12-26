import { grantHolds, MergeAllowed, type MergeGrant, type MergeRule } from "@farstep/contract/Merge";
import { fits } from "./ReviewAgents.ts";

/** What the rule looks at in one change. */
export interface Facts {
  /** Every path it touches, also the old name of a moved file. Null: not all could be read. */
  readonly files: ReadonlyArray<string> | null;
  /** Added and removed lines. Null: not known. */
  readonly lines: number | null;
  /** The verifier ran this commit, and all of it passed (`proofState`). */
  readonly proved: boolean;
}

/** Why a change without proof waits. A review that ends can answer it. */
export const NO_PROOF =
  'Nothing shows that it works yet, and the merge rule needs proof. Press "Check that it works" on the change. If the button is not there, ask in the project chat to turn on the Verifier.';

/** A rule and a grant are about finished changes. The owner's own words can still merge this one. */
export const NOT_DONE = "Its thread did not report it as done.";

export type Verdict =
  | { readonly allowed: MergeAllowed; readonly reason?: undefined }
  | { readonly allowed: null; readonly reason: string };

const asks = (reason: string): Verdict => ({ allowed: null, reason });

/** The end of a grant for one goal: it ends with the goal, not at a time. */
const GOAL_UNTIL = Number.MAX_SAFE_INTEGER;

/** What a person allowed for a goal, as a grant for the threads of that goal alone. */
export const goalGrant = ({ at, by }: Pick<MergeGrant, "at" | "by">): MergeGrant => ({
  until: GOAL_UNTIL,
  allPaths: false,
  by,
  at,
});

/** Whether anything but a person can allow a merge now. */
export const open = (rule: MergeRule, grant: MergeGrant | null, now: number) =>
  rule.mode === "auto" || grantHolds(grant, now);

/** The files of a change that always ask. Null: not all of its files are known. */
export const askingFiles = (rule: MergeRule, files: Facts["files"]) => {
  const patterns = rule.askPaths.filter((path) => path.trim() !== "");

  // No pattern would fit all of them.
  if (patterns.length === 0) return [];

  return files === null ? null : files.filter((file) => fits(patterns, [file]));
};

/** Why the paths of a change need a person, or null. */
export const pathProblem = (rule: MergeRule, files: Facts["files"]) => {
  const asking = askingFiles(rule, files);

  if (asking === null) return "The change is too large to read whole, so its paths are not known.";

  const [found] = asking;

  return found === undefined ? null : `It changes ${found}, which always asks.`;
};

/**
 * Whether a finished change may merge with no question. The person who gave a grant looked at
 * no single change, so the paths that always ask still ask, unless the grant names them too.
 */
export const decide = (
  rule: MergeRule,
  grant: MergeGrant | null,
  facts: Facts,
  now: number,
): Verdict => {
  if (!open(rule, grant, now)) return asks("The merge rule asks you each time.");

  const path = pathProblem(rule, facts.files);

  if (grantHolds(grant, now) && (path === null || grant.allPaths)) {
    const given = { by: grant.by, until: grant.until };

    return {
      allowed: MergeAllowed.cases.Grant.make(
        grant.until === GOAL_UNTIL ? { ...given, goal: true } : given,
      ),
    };
  }

  if (path !== null) return asks(path);

  if (rule.maxLines !== null && facts.lines === null)
    return asks("Its size is not known, and the merge rule has a size limit.");

  if (rule.maxLines !== null && facts.lines !== null && facts.lines > rule.maxLines)
    return asks(`It changes ${facts.lines} lines. The merge rule allows ${rule.maxLines}.`);

  // Last: the other reasons need a person whatever a new check says.
  if (rule.needsProof && !facts.proved) return asks(NO_PROOF);

  return { allowed: MergeAllowed.cases.Rule.make({}) };
};
