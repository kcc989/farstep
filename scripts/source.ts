/**
 * Which code this setup deploys: the repository, the branch and the commit. It goes to the Vault
 * Worker, so that a later update from the app knows what is newer (packages/server/src/lib/Updates.ts).
 */
import { type Installed, installedOf } from "../packages/server/src/lib/Updates.ts";

/** "owner/name" of a repository on GitHub, or undefined for any other place. */
export const repositoryOf = (remote: string) =>
  /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    remote.trim(),
  )?.[1];

const git = (...args: ReadonlyArray<string>) => {
  const { exitCode, stdout } = Bun.spawnSync(["git", ...args], { stderr: "ignore" });

  return exitCode === 0 ? stdout.toString().trim() : undefined;
};

type Source = Omit<Installed, "settings">;

/** The update in a temporary container has no git folder: it says what it got. */
const given = (): Source | undefined => {
  const {
    FARSTEP_REPOSITORY: repository = "",
    FARSTEP_BRANCH: branch = "",
    FARSTEP_VERSION: version = "",
    FARSTEP_VERSION_AT: at = "",
  } = process.env;

  return repository === "" || branch === "" || version === "" || at === ""
    ? undefined
    : { repository, branch, version, at: Number(at) };
};

const checkedOut = (): Source | undefined => {
  const version = git("rev-parse", "HEAD");
  const at = Number(git("show", "-s", "--format=%ct", "HEAD") ?? "");
  const branch = git("symbolic-ref", "--short", "HEAD");
  const repository = repositoryOf(git("remote", "get-url", "origin") ?? "");

  return version === undefined || at === 0 || branch === undefined || repository === undefined
    ? undefined
    : { repository, branch, version, at: at * 1000 };
};

/** Whether the code is exactly what GitHub has. An update from the app would drop any change to it. */
const untouched = (branch: string) =>
  git("status", "--porcelain", "--untracked-files=no") === "" &&
  git("merge-base", "--is-ancestor", "HEAD", `refs/remotes/origin/${branch}`) !== undefined;

/** The text for the Vault Worker, or empty: then the app does not offer updates. */
export const installedFrom = (settings: Record<string, string>) => {
  const checkout = given() === undefined ? checkedOut() : undefined;

  const source =
    given() ?? (checkout !== undefined && untouched(checkout.branch) ? checkout : undefined);

  return source === undefined ? "" : JSON.stringify({ ...source, settings } satisfies Installed);
};

/** The commit of this code, which may have changes on top. */
export const versionHere = () => (given() ?? checkedOut())?.version ?? "local";

/** Whether the copy in the account has newer code than this folder, by what its Vault Worker says. */
export const newerCopy = (setup: string) => {
  const deployed = installedOf(setup);
  const here = given() ?? checkedOut();

  return (
    deployed !== null &&
    here !== undefined &&
    deployed.version !== here.version &&
    deployed.at > here.at
  );
};
