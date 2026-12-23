import { type MergeMethod, MergeMethods, type MergeWay } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as GitHubWork from "./GitHubWork.ts";

/**
 * How a change goes into the default branch. A repository on GitHub says which ways it
 * allows, in its settings and in the rules of the branch, and the project can prefer one.
 */

/** GitHub leaves a field out when the token may not see it. */
const Repo = Schema.Struct({
  allow_squash_merge: Schema.optional(Schema.Boolean),
  allow_merge_commit: Schema.optional(Schema.Boolean),
  allow_rebase_merge: Schema.optional(Schema.Boolean),
});

const Rule = Schema.Struct({
  type: Schema.String,
  parameters: Schema.optional(
    Schema.Struct({ allowed_merge_methods: Schema.optional(Schema.Array(Schema.String)) }),
  ),
});

type Rule = typeof Rule.Type;

const allows = (repo: typeof Repo.Type, rules: ReadonlyArray<Rule>, way: MergeWay) => {
  const setting = {
    squash: repo.allow_squash_merge,
    merge: repo.allow_merge_commit,
    rebase: repo.allow_rebase_merge,
  }[way];

  return (
    setting !== false &&
    rules.every(
      ({ type, parameters }) =>
        (type !== "required_linear_history" || way !== "merge") &&
        (type !== "pull_request" || (parameters?.allowed_merge_methods?.includes(way) ?? true)),
    )
  );
};

/** The project's choice when the repository allows it, else the first way that it does allow. */
export const pick = (
  repo: typeof Repo.Type,
  rules: ReadonlyArray<Rule>,
  wanted: MergeMethod,
): MergeWay => {
  const allowed = MergeMethods.literals.filter((way) => allows(repo, rules, way));

  return allowed.find((way) => way === wanted) ?? allowed[0] ?? localWay(wanted);
};

/** The way for a repository with no settings of its own, which is one stored in Farstep. */
export const localWay = (wanted: MergeMethod): MergeWay => (wanted === "auto" ? "squash" : wanted);

/** The way to merge into `base` of a repository on GitHub. */
export const forGitHub = (
  call: GitHubWork.Call,
  slug: string,
  base: string,
  wanted: MergeMethod,
) => {
  const root = GitHubWork.repoPath(slug);

  return Effect.all(
    [
      GitHubWork.ask(call, Repo, "GET", root).pipe(Effect.orElseSucceed(() => ({}))),
      GitHubWork.ask(
        call,
        Schema.Array(Rule),
        "GET",
        `${root}/rules/branches/${encodeURIComponent(base)}?per_page=100`,
      ).pipe(Effect.orElseSucceed((): ReadonlyArray<Rule> => [])),
    ],
    { concurrency: 2 },
  ).pipe(Effect.map(([repo, rules]) => pick(repo, rules, wanted)));
};

/**
 * The git steps that put FETCH_HEAD into the branch `base`, checked out now. They leave
 * exit code 4 when it does not go in cleanly. `as` is git with the commit author,
 * and `message` and `base` are quoted already.
 */
export const gitSteps = (
  way: MergeWay,
  as: string,
  base: string,
  message: string,
): ReadonlyArray<string> => {
  const squash = [
    // Git wants an author here too, though it makes no commit.
    `${as} merge -q --squash FETCH_HEAD >/dev/null 2>&1 || exit 4`,
    `git diff --cached --quiet || ${as} commit -q -m ${message} 2>&1 || exit 3`,
  ];

  switch (way) {
    case "squash":
      return squash;
    case "merge":
      return [`${as} merge -q --no-ff -m ${message} FETCH_HEAD >/dev/null 2>&1 || exit 4`];
    case "rebase":
      return [
        "git checkout -q --detach FETCH_HEAD 2>&1 || exit 3",
        `if ${as} rebase -q ${base} >/dev/null 2>&1; then git checkout -q -B ${base} 2>&1 || exit 3`,
        // A rebase drops merge commits, and with them the conflicts that they resolved. Such a
        // branch still goes in cleanly as one commit, which keeps the history a line too.
        `else git rebase --abort >/dev/null 2>&1; git checkout -q ${base} 2>&1 || exit 3`,
        ...squash,
        "fi",
      ];
  }
};
