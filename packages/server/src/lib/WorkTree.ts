import {
  codeForkRemote,
  codeRemote,
  type Repository,
  repositoryHost,
  serverOf,
} from "@farstep/contract/Project";
import type { ChangeCommit } from "@farstep/contract/Review";
import type { ThreadChange } from "@farstep/contract/Thread";
import * as Arr from "effect/Array";
import * as Box from "./Box.ts";
import * as CodeRepo from "./CodeRepo.ts";

/**
 * The git steps of a worker's repositories. A project can have several, and the worker has
 * its branch in each one: the first is where it starts, and it may change any of them. The
 * scripts run in the workspace; Thread.ts runs them and keeps what they say.
 */

const quote = Box.quote;

/** A repository in the workspace. */
export interface Place {
  readonly repo: Repository;
  /** Its folder under /workspace. */
  readonly dir: string;
  /** The one that the worker starts in. */
  readonly first: boolean;
}

const nameOf = (repo: Repository) => repo.slug.split("/").at(-1) ?? "repo";

/** Each repository's folder is its name; a second one with the same name gets its owner's too. */
export const placesOf = (repos: ReadonlyArray<Repository>): ReadonlyArray<Place> =>
  repos.map((repo, index) => ({
    repo,
    dir: repos.slice(0, index).some((other) => nameOf(other) === nameOf(repo))
      ? repo.slug.replaceAll("/", "-")
      : nameOf(repo),
    first: index === 0,
  }));

/** Quoted for the shell. */
export const pathOf = (place: Place) => `/workspace/${quote(place.dir)}`;

/** The remote a workspace clones: the Git host, or the proxy's for a repository stored in Farstep. */
export const remoteOf = (repo: Repository) => {
  const server = serverOf(repo);

  return server === null ? codeRemote(repo.slug) : `https://${server.address}/${repo.slug}.git`;
};

const isStored = (repo: Repository) => repositoryHost(repo) === "farstep";

/** Prints the saved branch, or the host's default when the repository has no such branch. */
export const defaultOf = (saved: string) =>
  `git ls-remote --exit-code --heads origin ${quote(saved)} >/dev/null && echo ${quote(saved)} || git ls-remote --symref origin HEAD | sed -n 's|^ref: refs/heads/\\(.*\\)\tHEAD$|\\1|p'`;

/** Clone a repository to read, unless it is there. */
export const clone = (place: Place) =>
  `{ [ -d ${pathOf(place)}/.git ] || git clone -q ${quote(remoteOf(place.repo))} ${pathOf(place)}; }`;

/**
 * Clone a repository with its default branch checked out, for the ready workspace. A stored one
 * gets the remote names of `checkout`, which goes on from here in a thread.
 */
export const cloneDefault = (place: Place) =>
  isStored(place.repo)
    ? [
        `git clone -q -o base ${quote(remoteOf(place.repo))} ${pathOf(place)}`,
        `cd ${pathOf(place)}`,
        `git checkout -q -B ${quote(place.repo.defaultBranch)} ${quote(`base/${place.repo.defaultBranch}`)}`,
      ].join(" && ")
    : [
        clone(place),
        `cd ${pathOf(place)}`,
        `D=$(${defaultOf(place.repo.defaultBranch)})`,
        'git checkout -q -B "$D" "origin/$D"',
      ].join(" && ");

/** Move the local default branch of a clone that is not new, as a new clone would have it. */
export const freshDefault = (place: Place) =>
  `( cd ${pathOf(place)} && R=origin; git remote get-url base >/dev/null 2>&1 && R=base; D=$(git symbolic-ref -q --short "refs/remotes/$R/HEAD" | sed "s|^$R/||"); [ -z "$D" ] || git branch -q -f "$D" "$R/$D" ) >/dev/null 2>&1 || true`;

export interface Worker {
  readonly threadId: string;
  readonly branch: string;
  /** For a thread forked from another one: that thread's branch and id. */
  readonly baseBranch: string | null;
  readonly baseThread: string | null;
}

/** Whether a remote has a branch. */
const on = (remote: string, name: string) =>
  `git ls-remote --exit-code --heads ${remote} ${name} >/dev/null`;

/**
 * Clone a repository and check the worker's branch out in it. `copied`: the thread's own copy
 * of a stored repository is there, or must be. Without it the copy is made at the first push,
 * so a repository that the worker only reads costs nothing. Fails when a step fails.
 */
export const checkout = (place: Place, worker: Worker, copied: boolean) => {
  const { repo } = place;
  const branch = quote(worker.branch);
  const start = (from: string) => `git checkout -q -B ${branch} ${from}`;
  const base = worker.baseBranch === null ? null : quote(worker.baseBranch);
  const at = pathOf(place);

  if (!isStored(repo))
    return [
      clone(place),
      `cd ${at}`,
      "git fetch -q origin",
      [
        `if ${on("origin", branch)}; then ${start(`origin/${branch}`)}`,
        ...(base === null ? [] : [`elif ${on("origin", base)}; then ${start(`origin/${base}`)}`]),
        `else ${start(`"origin/$(${defaultOf(repo.defaultBranch)})"`)}; fi`,
      ].join("; "),
    ].join(" && ");

  const copy = quote(codeForkRemote(repo.slug, worker.threadId));
  const store = quote(codeRemote(repo.slug));

  /*
   * `origin` is the thread's copy (the repository itself in a checkout from before the
   * copies), `base` the repository. In order: the thread's own branch, the same branch in the
   * repository (pushed before the copies), the branch of the thread this one was forked from,
   * the default branch.
   */
  const choices = [
    // A clone that came with a ready workspace does not know the copy yet.
    ...(copied
      ? [[`${on("origin", branch)} && git fetch -q origin`, start(`origin/${branch}`)]]
      : []),
    [on("base", branch), start(`base/${branch}`)],
    ...(base === null || worker.baseThread === null
      ? []
      : [
          [
            `git fetch -q ${quote(codeForkRemote(repo.slug, worker.baseThread))} ${base} 2>/dev/null`,
            start("FETCH_HEAD"),
          ],
        ]),
    ...(base === null ? [] : [[on("base", base), start(`base/${base}`)]]),
  ];

  return [
    `{ [ -d ${at}/.git ] || git clone -q ${copied ? copy : `-o base ${store}`} ${at}; }`,
    `cd ${at}`,
    `{ git remote get-url base >/dev/null 2>&1 || git remote add base ${store}; }`,
    `{ git remote get-url origin >/dev/null 2>&1 || git remote add origin ${copy}; }`,
    "git fetch -q base",
    `${choices.map(([when, then], index) => `${index === 0 ? "if" : "elif"} ${when}; then ${then}`).join("; ")}; else ${start(`base/${quote(repo.defaultBranch)}`)}; fi`,
  ].join(" && ");
};

/** More at once could take all the memory of a small workspace. */
const AT_ONCE = 4;

/**
 * Shell: run the script of each repository beside those of the others, and wait for all of them.
 * `missed` runs for one that failed. It runs here and in order, so its lines stay whole.
 */
export const atOnce = (
  places: ReadonlyArray<Place>,
  scriptOf: (place: Place) => string,
  missed: (place: Place) => string = () => "true",
) =>
  Arr.chunksOf(places, AT_ONCE).flatMap((some) => [
    ...some.map((place, index) => `( { ${scriptOf(place)}; } || exit 1 ) & work_${index}=$!`),
    ...some.map((place, index) => `wait "$work_${index}" || ${missed(place)}`),
  ]);

/**
 * `atOnce` for repositories to work in: it ends in the folder of the first one. A failure of the
 * first one ends the script, after the others are done.
 */
export const startIn = (
  first: Place,
  others: ReadonlyArray<Place>,
  scriptOf: (place: Place) => string,
  missed?: (place: Place) => string,
) => [
  "first_missed=",
  ...atOnce([first, ...others], scriptOf, (place) =>
    place === first ? "first_missed=1" : (missed?.(place) ?? "true"),
  ),
  '[ -z "$first_missed" ] || exit 1',
  `cd ${pathOf(first)}`,
];

/** The workspace setup prints this before the name of a repository that it could not check out. */
export const NOT_READY = "farstep-not-ready:";

/** Shell: `checkout` in all repositories. `changed`: the slugs of those that the worker changed. */
export const checkoutAll = (
  first: Place,
  others: ReadonlyArray<Place>,
  worker: Worker,
  changed: ReadonlyArray<string>,
) =>
  startIn(
    first,
    others,
    (place) => checkout(place, worker, place === first || changed.includes(place.repo.slug)),
    // The work can go on without a repository beside the first one, so the agent hears it.
    ({ repo }) => `echo ${quote(`${NOT_READY}${repo.slug}`)}`,
  );

/** Go to a repository that the worker may have changed. */
const enter = ({ repo, dir, first }: Place, branch: string) =>
  [
    `cd /workspace/${quote(dir)} 2>/dev/null || exit 0`,
    "B=origin; git remote get-url base >/dev/null 2>&1 && B=base",
    `D=${quote(repo.defaultBranch)}; git rev-parse -q --verify "$B/$D" >/dev/null || D=$(git symbolic-ref -q --short "refs/remotes/$B/HEAD" | sed "s|^$B/||")`,
    // Another branch in a repository beside the first is one that the agent only looks at.
    first
      ? "true"
      : `case "$(git branch --show-current)" in ${quote(branch)}|"$D") ;; *) exit 0;; esac`,
  ].join("\n");

/** Commit what is not committed. Prints "work" when the repository has work of the thread. */
export const commit = (place: Place, branch: string, title: string) =>
  [
    enter(place, branch),
    `if [ -z "$(git status --porcelain)" ] && git merge-base --is-ancestor HEAD "$B/$D" 2>/dev/null; then exit 0; fi`,
    "git add -A",
    `git diff --cached --quiet && [ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || git commit -q -m ${quote(`WIP: ${title}`)}`,
    "echo work",
  ].join("\n");

/** Whether tracked files have changes that are not committed: then it prints "dirty". */
export const dirty = (place: Place, branch: string) =>
  [
    enter(place, branch),
    '[ -z "$(git status --porcelain --untracked-files=no)" ] || echo dirty',
  ].join("\n");

/** A mark for a repository with no work of the thread in it yet. */
export const NO_WORK = "base";

/** Shell: H is a commit with the files as they are now, also what is not committed. */
const NOW = [
  "H=$(git rev-parse HEAD)",
  'if [ -n "$(git status --porcelain)" ]; then',
  'I="$(git rev-parse --git-dir)/farstep-index"; cp "$(git rev-parse --git-path index)" "$I" 2>/dev/null',
  'H=$(GIT_INDEX_FILE="$I" git add -A && git commit-tree "$(GIT_INDEX_FILE="$I" git write-tree)" -p HEAD -m "Before a message"); rm -f "$I"; fi',
].join("\n");

/**
 * Keep the files as they are now, with what is not committed, so the thread can come back to
 * them. Prints what `markOf` reads. The branch, its index and the files do not change.
 */
export const mark = (place: Place, branch: string) =>
  [
    enter(place, branch),
    NOW,
    `if git merge-base --is-ancestor "$H" "$B/$D" 2>/dev/null; then echo mark:${NO_WORK}; exit 0; fi`,
    '[ -n "$H" ] || exit 0',
    // A commit that no name points to goes when git cleans up.
    'git update-ref "refs/farstep/marks/$H" "$H"',
    'echo "mark:$H"',
  ].join("\n");

export const markOf = (output: string) =>
  new RegExp(`^mark:([0-9a-f]{40,64}|${NO_WORK})$`, "m").exec(output)?.[1] ?? null;

/**
 * Shell: T is the tree of the thread's work at a mark, on the part of the base that the branch
 * has now. So work that others merged since then does not count as the thread's. T is empty
 * when the mark is gone or does not fit.
 */
const treeAt = (at: string) =>
  [
    'M=$(git merge-base HEAD "$B/$D")',
    at === NO_WORK
      ? 'T=$(git rev-parse "$M^{tree}")'
      : `git cat-file -e ${quote(at)} 2>/dev/null || git fetch -q origin ${quote(at)} 2>/dev/null; T=$(git merge-tree --write-tree ${quote(at)} "$M" 2>/dev/null) || T=`,
  ].join("\n");

/**
 * Bring the files back to a mark. What is there now is committed first and the way back is a
 * new commit, so nothing is lost and the branch pushes as usual. Prints what `wentBack` reads.
 */
export const goBack = (place: Place, branch: string, at: string) =>
  [
    enter(place, branch),
    '[ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || git merge --abort',
    "git add -A",
    'git diff --cached --quiet || git commit -q --no-verify -m "Before going back" || { echo back:failed; exit 0; }',
    treeAt(at),
    '[ -n "$T" ] || { echo back:failed; exit 0; }',
    '[ "$T" != "$(git rev-parse "HEAD^{tree}")" ] || { echo back:same; exit 0; }',
    'C=$(git commit-tree "$T" -p HEAD -m "Go back to before a message") && git reset -q --hard "$C" && echo back:done || echo back:failed',
  ].join("\n");

const WentBack = ["done", "same", "failed"] as const;

/** What `goBack` said. Null: the repository is not in the workspace, or not the thread's. */
export const wentBack = (output: string) => {
  const said = /^back:(\w+)$/m.exec(output)?.[1];

  return WentBack.find((state) => state === said) ?? null;
};

/** What changed since a mark, also what is not committed, as `git diff` text. */
export const since = (place: Place, branch: string, at: string) =>
  [
    enter(place, branch),
    treeAt(at),
    NOW,
    `[ -z "$T" ] || [ -z "$H" ] || git diff "$T" "$H" | head -c ${DIFF_LIMIT + 1}`,
  ].join("\n");

const DIFF_MARK = "--farstep-change-diff--";

export const DIFF_LIMIT = 300_000;

/** Push the branch when it has commits of its own, and print what `workOf` reads. */
export const push = (place: Place, branch: string) => {
  const { repo } = place;
  const stored = isStored(repo);

  return [
    enter(place, branch),
    // The saved name can be an old one, so a Git host is asked.
    stored ? "true" : `N=$(${defaultOf(repo.defaultBranch)}); D=\${N:-$D}`,
    'git fetch -q "$B" "+refs/heads/$D:refs/remotes/$B/$D" 2>/dev/null',
    'COMMITS=$(git rev-list --count "$B/$D..HEAD")',
    '[ "$COMMITS" -gt 0 ] || exit 0',
    `SAID=$(git -c advice.pushUpdateRejected=false push -q origin HEAD:refs/heads/${quote(branch)} 2>&1) || echo "push:$(echo "$SAID" | tail -n 3 | tr '\\n' ' ')"`,
    'echo "into:$D"',
    'echo "commits:$COMMITS"',
    'echo "head:$(git rev-parse HEAD)"',
    'git diff --shortstat "$B/$D...HEAD"',
    ...(stored
      ? [
          'if git merge-base --is-ancestor "$B/$D" HEAD; then echo base:current; elif git merge-tree --write-tree HEAD "$B/$D" >/dev/null 2>&1; then echo base:behind; else echo base:conflict; fi',
          // With every space: in some languages a change of only spaces changes what the code does.
          'echo "patch:$(git diff --no-ext-diff --no-textconv "$B/$D...HEAD" | git patch-id --verbatim | cut -d" " -f1)"',
          'git log --reverse -n 100 --format="commit:%H %ct %s" "$B/$D..HEAD"',
          `echo ${DIFF_MARK}`,
          `git diff "$B/$D...HEAD" | head -c ${DIFF_LIMIT + 1}`,
        ]
      : []),
  ].join("\n");
};

const say = (state: string) => `{ echo "state:${state}"; exit 0; }`;

/**
 * Merge the newest base into the branch, if the branch is at the commit `head`. Prints what
 * `caughtUp` reads. Nothing changes when it does not merge cleanly.
 */
export const catchUp = (place: Place, branch: string, head: string) => {
  const name = quote(branch);

  return [
    enter(place, branch),
    `[ "$(git branch --show-current)" = ${name} ] || ${say("branch")}`,
    `[ -z "$(git status --porcelain --untracked-files=no)" ] && [ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || ${say("dirty")}`,
    // A person, or the Git host, can have pushed to the branch.
    `git fetch -q origin "+refs/heads/"${name}":refs/remotes/origin/"${name} 2>/dev/null && { git merge -q --ff-only "origin/"${name} >/dev/null 2>&1 || ${say("moved")}; }`,
    `[ "$(git rev-parse HEAD)" = ${quote(head)} ] || ${say("moved")}`,
    isStored(place.repo) ? "true" : `N=$(${defaultOf(place.repo.defaultBranch)}); D=\${N:-$D}`,
    `git fetch -q "$B" "+refs/heads/$D:refs/remotes/$B/$D" 2>/dev/null || ${say("later")}`,
    `[ "$(git rev-list --count "HEAD..$B/$D")" -gt 0 ] || ${say("current")}`,
    `git merge -q --no-edit --no-verify "$B/$D" >/dev/null 2>&1 || { git merge --abort 2>/dev/null; echo "state:conflict"; exit 0; }`,
    'echo "state:updated"',
  ].join("\n");
};

const CaughtUp = ["branch", "dirty", "moved", "later", "current", "conflict", "updated"] as const;

/** What `catchUp` said. Null: the repository is not in the workspace. */
export const caughtUp = (output: string) => {
  const said = /^state:(\w+)$/m.exec(output)?.[1];

  return CaughtUp.find((state) => state === said) ?? null;
};

export interface Work {
  /** With no address yet: the thread knows its pull request. */
  readonly change: ThreadChange;
  /** The diff, for a stored repository. */
  readonly patch: string;
  /** For a stored repository, oldest first: a Git host has them itself. */
  readonly commits: ReadonlyArray<ChangeCommit>;
  /** Why the push failed, or null. */
  readonly problem: string | null;
}

const COMMIT = /^commit:([0-9a-f]{40,64}) (\d+) (.*)$/;

const commitOf = (line: string): ReadonlyArray<ChangeCommit> => {
  const [, sha = "", at = "", title = ""] = COMMIT.exec(line) ?? [];

  return sha === "" ? [] : [{ sha, title, at: Number(at) * 1000 }];
};

/** What `push` said, or null when the branch has no commit of its own. */
export const workOf = (repo: Repository, branch: string, output: string): Work | null => {
  const cut = output.indexOf(`${DIFF_MARK}\n`);
  const lines = (cut === -1 ? output : output.slice(0, cut)).split("\n");
  // The title of a commit can look like one of the other lines.
  const said = lines.filter((text) => !COMMIT.test(text)).join("\n");
  const line = (name: string) => new RegExp(`^${name}:(.+)$`, "m").exec(said)?.[1]?.trim() ?? null;
  const commits = Number(line("commits") ?? "0");
  const head = line("head");
  const base = line("into");
  const stands = line("base");
  const patch = line("patch");

  if (!Number.isSafeInteger(commits) || commits < 1 || head === null || base === null) return null;

  const change: ThreadChange = {
    repository: repo.slug,
    branch,
    base,
    head,
    commits,
    ...CodeRepo.shortStat(said),
    state: "open",
    url: null,
  };

  const placed: ThreadChange =
    stands === "current" || stands === "behind" || stands === "conflict"
      ? { ...change, baseState: stands }
      : change;

  return {
    change: patch !== null && /^[0-9a-f]{40,64}$/.test(patch) ? { ...placed, patch } : placed,
    patch: cut === -1 ? "" : output.slice(cut + DIFF_MARK.length + 1),
    commits: lines.flatMap(commitOf),
    problem: line("push"),
  };
};

/** The workflow file that GitHub did not take in a push, or null when it said something else. */
export const refusedWorkflow = (problem: string | null) =>
  /refusing to allow .* to create or update workflow [`'"]?([^\s`'"]+)[`'"]? without [`'"]?workflows?/.exec(
    problem ?? "",
  )?.[1] ?? null;

export const WORKFLOWS = ".github/workflows";

/**
 * Print a commit, its root folder, `.github` and `.github/workflows` as git stores them, one on
 * each line. `lib/WorkflowPush.ts` proves by their hashes that they are parts of the commit.
 */
export const workflowTrees = (place: Place, branch: string, head: string) =>
  [
    enter(place, branch),
    ...[
      ["commit", ""],
      ["tree", "^{tree}"],
      ["tree", ":.github"],
      ["tree", `:${WORKFLOWS}`],
    ].map(
      ([kind, part]) =>
        `echo "object:$(git cat-file ${kind} ${quote(`${head}${part}`)} 2>/dev/null | base64 | tr -d '\\n')"`,
    ),
  ].join("\n");

/** Print files by the hashes that git has for them, one on each line, as `workflowTrees` does. */
export const blobs = (place: Place, branch: string, hashes: ReadonlyArray<string>, limit: number) =>
  [
    enter(place, branch),
    ...hashes.map(
      (hash) =>
        `echo "object:$(git cat-file blob ${quote(hash)} 2>/dev/null | head -c ${limit + 1} | base64 | tr -d '\\n')"`,
    ),
  ].join("\n");
