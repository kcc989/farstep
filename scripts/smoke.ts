/** What the deploy check saw of one chat (`acceptance.ts smoke`). */
export interface SmokeRun {
  readonly provider: string;
  model: string | null;
  /** The text the reply must hold. */
  readonly word: string;
  /** False with no credential: the turn must still run and say that it needs one. */
  readonly expectReply: boolean;
  /** The thread was seen Working. */
  working: boolean;
  /** The thread's last state. */
  state: string;
  /** From the send to the first entry the agent or the thread wrote, on the open watcher. */
  firstStepMs: number | null;
  /** From the send to the first text of the answer in progress; null when none was streamed. */
  firstTextMs: number | null;
  /** From the send to the reply, on the open watcher. */
  replyMs: number | null;
  notices: Array<string>;
  timedOut: boolean;
}

/** Whether one chat of the deploy check passed, and why not. */
export const smokeVerdict = (run: SmokeRun) => {
  const notices = run.notices.join(" / ");

  if (!run.working)
    return { pass: false, why: "The thread never left Idle: no turn ran for the message." };

  if (run.timedOut)
    return {
      pass: false,
      why: `The turn did not end in time (state ${run.state}). ${notices}`.trim(),
    };

  if (!run.expectReply)
    return run.notices.length > 0
      ? {
          pass: true,
          why: "No credential is signed in: only send, turn and live notice were checked.",
        }
      : { pass: false, why: "The turn ended without the notice that asks for a credential." };

  if (run.replyMs === null)
    return {
      pass: false,
      why: `No reply with the expected text (state ${run.state}). ${notices}`.trim(),
    };

  if (run.state !== "Idle")
    return {
      pass: false,
      why: `The reply came, but the chat ended in ${run.state}. ${notices}`.trim(),
    };

  return { pass: true, why: notices };
};
