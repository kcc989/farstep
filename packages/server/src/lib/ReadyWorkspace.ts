/**
 * The ready workspace of a project: the saved disk of a container that has the project's code
 * on the default branch and all that it needs installed. A new thread starts from it, so its
 * agent does not clone and install first. `Ready.ts` makes it; the scripts are here.
 *
 * It is made only from the default branch and the setup, in a container that no agent uses. So
 * it never has a sign-in, a conversation or work that nobody merged.
 */
import type { WorkspaceSize } from "@farstep/contract/Environment";
import type { Repository } from "@farstep/contract/Project";
import { quote, type Snapshot } from "./Box.ts";
import * as SetupCache from "./SetupCache.ts";
import * as WorkTree from "./WorkTree.ts";

/** What a ready workspace is made from. */
export interface Spec {
  readonly projectId: string;
  /** Whose project it is: a project that moves to the organization gets a new one. */
  readonly space: string | null;
  readonly repositories: ReadonlyArray<Repository>;
  readonly size: WorkspaceSize;
  readonly setup: SetupCache.SetupOptions;
}

export interface Saved {
  readonly key: string;
  readonly snapshot: Snapshot;
}

/** Another key is another workspace. The size is not in it: a save starts on any that holds it. */
export const keyOf = ({ space, repositories, setup }: Spec) =>
  JSON.stringify([space, repositories, setup.environmentId, setup.script, setup.inputs]);

const HOUR = 60 * 60_000;

/** After this time the next thread that starts also has a new one made, from newer code. */
const RENEW_MS = 24 * HOUR;

/** A thread fetches what is new, so an old one still works, but not for ever. As the setup cache. */
const LIFE_MS = 48 * HOUR;

/** The least time between two builds from the same things, also when one failed. */
const AGAIN_MS = HOUR;

/** The same when something changed: two threads with different settings must not take turns. */
const CHANGED_MS = 5 * 60_000;

/** Whether a new thread can start from what is saved, and whether it is time for a new one. */
export const look = (saved: Saved | null, key: string, image: string, now: number) => {
  const age = saved === null ? Infinity : now - saved.snapshot.at;
  const fits = saved !== null && saved.key === key && saved.snapshot.image === image;

  return { usable: fits && age < LIFE_MS, renew: !fits || age >= RENEW_MS };
};

export const mayBuild = (
  tried: { readonly key: string; readonly at: number } | null,
  key: string,
  now: number,
) => tried === null || now - tried.at >= (tried.key === key ? AGAIN_MS : CHANGED_MS);

/** What a lockfile says to install. In a folder with several, only the first of these counts. */
const NODE_LOCKS = [
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "npm-shrinkwrap.json",
];

const LOCKS = [...NODE_LOCKS, "Cargo.lock", "uv.lock"];

/** For git: a lockfile with one of these names in any folder. */
const pathspecs = [...new Set([...LOCKS, ...SetupCache.LOCKFILES.split(" ")])]
  .map((name) => quote(`:(glob)**/${name}`))
  .join(" ");

const LOCKS_FILE = "/var/farstep/locks";

/** Shell: prints one hash of the lockfiles of all repositories, as their checkouts have them. */
const hashLocks = (places: ReadonlyArray<WorkTree.Place>) =>
  `{ ${places
    .map(
      (place) =>
        `git -C ${WorkTree.pathOf(place)} ls-files -s -- ${pathspecs} 2>/dev/null || true; `,
    )
    .join("")}} | sha256sum | cut -c1-32`;

/** One lockfile may take this long. What is missing then, the agent installs. */
const INSTALL_SECONDS = 300;

/** Runs in the folder of the lockfile `$1`. The image has Node only, so the rest comes first. */
const INSTALL = [
  "set -e",
  "export COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
  `for name in ${NODE_LOCKS.join(" ")}; do [ -e "$name" ] && break; done`,
  `case "$1" in Cargo.lock|uv.lock) ;; *) [ "$1" = "$name" ] || exit 0;; esac`,
  'case "$1" in',
  "bun.lock|bun.lockb)",
  `  command -v bun || npm install -g "bun@$(node -p '(/^bun@([0-9.]+)/.exec(require("./package.json").packageManager) || [])[1] || "latest"')"`,
  "  bun install --frozen-lockfile;;",
  "pnpm-lock.yaml) corepack enable pnpm; pnpm install --frozen-lockfile;;",
  "yarn.lock) corepack enable yarn; yarn install --immutable || yarn install --frozen-lockfile;;",
  "package-lock.json|npm-shrinkwrap.json) npm ci --no-audit --no-fund;;",
  "Cargo.lock)",
  "  command -v cargo || {",
  "    curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal -c clippy -c rustfmt",
  "    [ -x /root/.cargo/bin/cargo ] || exit 1",
  // The PATH of an agent's commands does not have this folder.
  "    ln -sf /root/.cargo/bin/* /usr/local/bin/; }",
  "  cargo fetch --locked;;",
  "uv.lock)",
  "  command -v uv || curl -fsSL https://astral.sh/uv/install.sh | UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh",
  "  uv sync --frozen;;",
  "esac",
].join("\n");

/** Lockfiles that belong to a test or an example, not to the code. */
const NOT_THE_CODE = "(^|/)(node_modules|vendor|tests?|__tests__|fixtures?|examples?|templates?)/";

const NOT_INSTALLED = "farstep: not installed: ";

/** The lockfiles that `install` could not install. */
export const notInstalled = (output: string) =>
  output
    .split("\n")
    .flatMap((line) => (line.startsWith(NOT_INSTALLED) ? [line.slice(NOT_INSTALLED.length)] : []));

/** The most lockfiles of one repository that are installed. */
const MAX_LOCKS = 8;

/**
 * Shell: install what the lockfiles say, for a project with no setup script. Nothing here fails
 * the script: the agent installs what is missing, as it did before.
 */
export const install = (places: ReadonlyArray<WorkTree.Place>) =>
  [
    `INSTALL=${quote(INSTALL)}`,
    ...places.map((place) =>
      [
        `( cd ${WorkTree.pathOf(place)} && git ls-files -- ${LOCKS.map((name) => quote(`:(glob)**/${name}`)).join(" ")}`,
        ` | grep -Ev ${quote(NOT_THE_CODE)} | grep -Ev '(/.*){4}' | head -n ${MAX_LOCKS} | while read -r lock; do`,
        ` ( cd "$(dirname "$lock")" && timeout -k 10 ${INSTALL_SECONDS} sh -c "$INSTALL" sh "$(basename "$lock")" ) </dev/null >/dev/null`,
        ` || echo "${NOT_INSTALLED}$lock" >&2; done ) || true`,
      ].join(""),
    ),
  ].join("\n");

/** A script of the repository, for a build that takes minutes. It runs only here. */
const PREBUILD = ".farstep/prebuild.sh";

/** From the start until all of them end: `Ready.ts` gives up a little after it, and saves nothing then. */
const PREBUILD_UNTIL = 9 * 60;

/**
 * Shell: run what the repositories want built ahead, in the time that the setup left. What a build
 * did until its time was over stays, and one that fails takes nothing away.
 */
const prebuild = (places: ReadonlyArray<WorkTree.Place>) =>
  places.map((place) =>
    [
      `( cd ${WorkTree.pathOf(place)} && [ -f ${PREBUILD} ] || exit 0`,
      `left=$(( ${PREBUILD_UNTIL} - $(date +%s) + ready_from )); [ "$left" -gt 0 ] || exit 0`,
      `timeout -k 10 "$left" bash ${PREBUILD} </dev/null >/dev/null ) || true`,
    ].join("\n"),
  );

/** Shell: the whole build, in an empty container. Fails when no thread could use the result. */
export const build = ({ repositories, setup }: Spec) => {
  const places = WorkTree.placesOf(repositories);
  const [first, ...others] = places;

  if (first === undefined) return null;

  const script = SetupCache.setupLines(setup);

  return [
    "set -e",
    "ready_from=$(date +%s)",
    "mkdir -p /workspace /var/farstep",
    // A thread clones by itself what is not here, and says so when it cannot.
    ...others.map((place) => `( ${WorkTree.cloneDefault(place)} ) || true`),
    `{ ${WorkTree.cloneDefault(first)}; } || exit 1`,
    ...(script.length > 0 ? script : [install(places), "rm -rf /root/.npm/_cacache"]),
    ...prebuild(places),
    // A thread changes the branch next. What git ignores stays: that is what was installed.
    ...places.map(
      (place) =>
        `( cd ${WorkTree.pathOf(place)} && git reset -q --hard && git clean -fdq ) || true`,
    ),
    `${hashLocks(places)} > ${LOCKS_FILE}`,
  ].join("\n");
};

/**
 * Whether a reviewer of `place` finds it in this ready workspace. With two repositories of one
 * name the folders have other names there than in a workspace with one repository.
 */
export const holds = (repositories: ReadonlyArray<Repository>, repository: Repository) =>
  WorkTree.placesOf(repositories).some(
    ({ repo, dir }) =>
      repo.slug === repository.slug && dir === WorkTree.placesOf([repository])[0]?.dir,
  );

/** Shell: the newest default branch of `place`, with the remote name of a reviewer's own clone. */
export const forReviewer = (place: WorkTree.Place) => [
  "set -e",
  `cd ${WorkTree.pathOf(place)}`,
  "git remote get-url origin >/dev/null 2>&1 || git remote rename base origin 2>/dev/null",
  "git fetch -q origin",
  `git checkout -q --force --detach "origin/$(${WorkTree.defaultOf(place.repo.defaultBranch)})"`,
];

/**
 * Shell: a reviewer has only the repository that it checks. The others go when the script ends,
 * also when it fails, because `catchUp` still compares their lockfiles.
 */
export const keepOnly = ({ repositories }: Spec, place: WorkTree.Place) => {
  const others = WorkTree.placesOf(repositories).filter(({ dir }) => dir !== place.dir);

  return others.length === 0
    ? ""
    : `trap ${quote(`rm -rf ${others.map(WorkTree.pathOf).join(" ")}`)} EXIT`;
};

/** In the output: the lockfiles are not those that the ready workspace was made with. */
export const CHANGED = "farstep: lockfiles changed";

/**
 * Shell, after the checkout of a thread that started from a ready workspace: run the setup
 * again only when a lockfile is another one than when it ran.
 */
export const catchUp = (places: ReadonlyArray<WorkTree.Place>, setup: SetupCache.SetupOptions) => [
  ...places.map(WorkTree.freshDefault),
  `if [ "$(${hashLocks(places)})" != "$(cat ${LOCKS_FILE} 2>/dev/null)" ]; then`,
  `echo ${quote(CHANGED)}`,
  ...SetupCache.setupLines(setup),
  "fi",
];
