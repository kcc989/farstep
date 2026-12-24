import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";
import { waitingReasonOf } from "./Report.ts";

/**
 * What a worker hears of a thread that it started with `wait`: the result, as its next message.
 * The project chat has news of its own (lib/News.ts). See docs/project-news.md.
 */

const TEXT_LIMIT = 4000;

/** How the request id of such a message starts. */
export const HAND_BACK = "hand-back:";

export interface HandBack {
  /** What the thread left. The same again is not told twice. */
  readonly mark: string;
  /** The words that both the agent and its chat get. */
  readonly text: string;
  /** Nothing more comes from the thread for this task. */
  readonly final: boolean;
}

const cut = (text: string) => {
  const trimmed = text.trim();

  return trimmed.length <= TEXT_LIMIT ? trimmed : `${trimmed.slice(0, TEXT_LIMIT)} […]`;
};

const made = (thread: ThreadSummary, text: string, final: boolean): HandBack => ({
  mark: JSON.stringify([thread.state, text]),
  text,
  final,
});

/**
 * What the thread's state now says to the one that waits for it, or null while it works.
 * `stopped`: it has no turn and no message left to work on.
 */
export const handBackOf = (thread: ThreadSummary, stopped: boolean): HandBack | null => {
  const { report, state } = thread;
  const done = report?.outcome === "done";

  if ((done && state === "Idle") || state === "ReadyForReview") {
    const links = changesOf(thread).flatMap(({ state: now, url }) =>
      now === "open" && url !== null ? [url] : [],
    );

    return made(
      thread,
      [
        `It is done: ${cut(report?.summary ?? "")}`,
        ...links.map((url) => `Its open change, which is not in the default branch yet: ${url}`),
      ].join("\n\n"),
      true,
    );
  }

  if (state === "WaitingOnYou") {
    const reason = thread.waitingReason ?? "it gave no reason";
    // Its own report ended it. Without one, a card or an error holds it in the middle.
    const reported = report !== null && waitingReasonOf(report) === thread.waitingReason;

    return made(
      thread,
      `It did not finish${reported ? "" : " yet"}, and waits for the owner: ${cut(reason)}`,
      false,
    );
  }

  if (state === "Resolved") return made(thread, "It was closed before it finished.", true);

  return state === "Idle" && stopped
    ? made(thread, "It was stopped before it finished.", false)
    : null;
};

/** The message that the waiting agent gets. */
export const handBackText = (thread: ThreadSummary, { final, text }: HandBack) =>
  [
    `The thread "${thread.title}" (id ${thread.id}) that you wait for has news:`,
    text,
    final
      ? "Go on with your task. This was the last message about that thread's task."
      : "You hear of it again when it ends. Go on without it if you can. Else end your turn with no report.",
  ].join("\n\n");
