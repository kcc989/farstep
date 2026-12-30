import { quote } from "./Box.ts";
import * as WorkTree from "./WorkTree.ts";

/**
 * The script that fills an empty workspace for a worker: its repositories, then the project's setup.
 */

/**
 * Marks a workspace whose code is checked out: from then on it can have work that is nowhere else.
 * A restored one has the mark, and is not checked out again. It comes before the setup, because the
 * agent also works in a workspace whose setup failed.
 */
export const READY_FILE = "/var/farstep/ready";

/** Printed before the name of a repository that could not be checked out. */
export const NOT_READY = "farstep-not-ready:";

/** Shell: what runs after this is the project's setup, which is not a git step of Farstep. */
export const NO_STEP = "unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0";

/** `changed`: the repositories that the worker has a change in. `setup`: the lines after the checkout. */
export const forWorker = (
  first: WorkTree.Place,
  others: ReadonlyArray<WorkTree.Place>,
  worker: WorkTree.Worker,
  changed: ReadonlyArray<string>,
  setup: ReadonlyArray<string>,
) =>
  [
    "set -e",
    "mkdir -p /workspace /var/farstep",
    // The work can go on without a repository beside the first one, so the agent hears it.
    ...others.map(
      (place) =>
        `( ${WorkTree.checkout(place, worker, changed.includes(place.repo.slug))} ) || echo ${quote(`${NOT_READY}${place.repo.slug}`)}`,
    ),
    `{ ${WorkTree.checkout(first, worker, true)}; } || exit 1`,
    `echo "$PWD" > /var/farstep/cwd`,
    `touch ${READY_FILE}`,
    NO_STEP,
    ...setup,
  ].join("\n");
