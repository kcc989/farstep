import {
  type Changed,
  changesOf,
  type ThreadChange,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import type { Pull } from "./GitHost.ts";

/**
 * What happened to a thread's pull request on its host while the thread did not look: someone
 * merged it, closed it or opened it again there.
 */

/** How long one look at the host counts for, when nothing says that something changed. */
export const LOOK_MS = 60_000;

/** How long checks that ended count for. They can run again, and not every host tells it. */
const CHECKS_MS = 10 * 60_000;

/** Whether to read the checks of the commit `sha` again. `told`: something changed at the host. */
export const checksDue = (
  known: ThreadChange["checks"],
  sha: string,
  told: boolean,
  /** When something last happened in the thread: a new commit gets its checks a little later. */
  activeAt: number,
  now: number,
) => {
  if (told || known === undefined || known.sha !== sha || known.state === "pending") return true;

  return now - known.at > CHECKS_MS || (known.state === "none" && now - activeAt < CHECKS_MS);
};

type Known = NonNullable<ThreadChange["checks"]>;

/** Whether a read says more than what the change has. The same again counts only when that is old. */
export const isNewResult = (known: Known | undefined, read: Known) =>
  known === undefined ||
  known.sha !== read.sha ||
  known.state !== read.state ||
  (known.waits === true) !== (read.waits === true) ||
  (read.state !== "pending" && read.at - known.at > CHECKS_MS);

export interface News {
  readonly state: ThreadChange["state"];
  /** For the chat, and for the agent's next turn. */
  readonly text: string;
}

/** Null: the thread knows it already. */
export const newsOf = (
  change: Pick<ThreadChange, "state">,
  pull: Pick<Pull, "state" | "url">,
  noun: string,
): News | null => {
  const state = pull.state === "draft" ? "open" : pull.state;

  if (state === change.state || change.state === "merged") return null;

  return {
    state,
    text: {
      merged: `The ${noun} ${pull.url} was merged.`,
      closed: `The ${noun} ${pull.url} was closed without merging.`,
      open: `The ${noun} ${pull.url} is open again.`,
    }[state],
  };
};

/** Where a thread rests when it no longer waits for the person. */
export const restOf = (thread: Changed & Pick<ThreadSummary, "report">) =>
  thread.report?.outcome === "done" && changesOf(thread).some((change) => change.state === "open")
    ? "ReadyForReview"
    : "Idle";

/**
 * What the thread does with the news, once its change has it. "land": the same as after a merge
 * here. Null: it stays as it is, because a turn or a question of the agent goes on. `stuck`: the
 * thread waits for the person only because its change could not go on.
 */
export const nextOf = (
  news: Pick<News, "state">,
  thread: Changed & Pick<ThreadSummary, "ask" | "reauthUrl" | "report" | "state">,
  busy: boolean,
  stuck = false,
): "land" | "ReadyForReview" | "Idle" | null => {
  if (busy) return null;

  const open = changesOf(thread).some((change) => change.state === "open");

  if (thread.state === "WaitingOnYou") {
    // An open question or a lost sign-in is about more than the change.
    if (thread.ask !== undefined || thread.reauthUrl !== null) return null;

    if (news.state === "merged" && (stuck || !open)) return "land";

    return stuck && news.state === "closed" ? restOf(thread) : null;
  }

  if (thread.state !== "ReadyForReview" && thread.state !== "Idle") return null;

  if (news.state === "merged") return "land";

  if (!open) return thread.state === "ReadyForReview" ? "Idle" : null;

  return thread.state === "Idle" && thread.report?.outcome === "done" ? "ReadyForReview" : null;
};

/** Whether work on the branch is what a change that is over had already, so it is no new change. */
export const isOldWork = (
  known: ThreadChange | undefined,
  work: Pick<ThreadChange, "files" | "head" | "patch">,
) => {
  if (known === undefined || known.state === "open") return false;

  // A turn takes in the newest base first, so the commit can be new with the same work on it.
  return (
    known.head === work.head ||
    work.files === 0 ||
    (known.state === "closed" && work.patch !== undefined && known.patch === work.patch)
  );
};

/** The news since the agent's last turn, ahead of the next message. */
export const block = (lines: ReadonlyArray<string>) =>
  lines.length === 0
    ? ""
    : `<pull-request-news>\nThis happened on the Git host since your last turn. When you push new work for a closed or merged one, Farstep opens a new one.\n\n${lines.join("\n")}\n</pull-request-news>\n\n`;
