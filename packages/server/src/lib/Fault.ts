import { Entry, type Fault } from "@farstep/contract/Thread";

/**
 * What the chat says when something failed: what happened and what to do, in words for a person.
 * The technical text goes in `detail`, which the apps show only when someone opens it.
 */

/** The most text of an error that is worth keeping: its start says what, its end says why. */
const DETAIL_LIMIT = 4_000;

/** An error up to this length, on one line, is a sentence that a person can read. */
const SENTENCE_LIMIT = 200;

const cut = (text: string) =>
  text.length <= DETAIL_LIMIT
    ? text
    : `${text.slice(0, DETAIL_LIMIT / 4)}\n[...]\n${text.slice(-(DETAIL_LIMIT * 3) / 4)}`;

/** The entry for a fault. Its `text` says all of it, for apps from before faults. */
export const notice = (fault: Fault) =>
  Entry.cases.Notice.make({ id: "", at: 0, text: textOf(fault), fault });

export const textOf = ({ title, hint }: Pick<Fault, "title" | "hint">) => `${title}. ${hint}`;

/** Where a failure came from, by how the adapters begin its message. */
const KINDS: ReadonlyArray<{
  readonly when: RegExp;
  readonly title: string;
  readonly hint: string;
}> = [
  {
    when: /^container: /,
    title: "The workspace did not start",
    hint: "Try again in a minute.",
  },
  {
    when: /^attachments: /,
    title: "The files did not reach the workspace",
    hint: "Try again. If it fails again, attach the files again.",
  },
  {
    when: /^exec: /,
    title: "The workspace did not answer",
    hint: "The agent stopped before it finished. Try again.",
  },
];

const isSentence = (text: string) =>
  text.length <= SENTENCE_LIMIT && !/\n|\w+(Error|Exception)\b|^\w+: |[{}]/.test(text);

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const TOO_LONG = /E2BIG|arguments or environment variables are too large/;

/**
 * The same text fails each time. A copy of the thread starts its agent with a cut form of the
 * conversation (`carryOf` in `Thread.ts`), which fits.
 */
const tooLong = (message: string, copies: boolean): Fault => ({
  title: "The conversation is too long to start the agent",
  hint: copies
    ? "Go on in a copy of it. The agent starts there with a shorter form of the conversation, and gets your last message again."
    : "Send a shorter message, or attach the long text as a file.",
  detail: cut(message),
  retry: false,
  ...(copies ? { copy: true } : undefined),
});

/** A turn that Farstep gave up on. `copies`: the thread can be forked from before its last message. */
export const gaveUp = (message: string, copies: boolean): Fault => {
  if (TOO_LONG.test(message)) return tooLong(message, copies);

  const kind = KINDS.find(({ when }) => when.test(message));

  if (kind !== undefined)
    return { title: kind.title, hint: kind.hint, detail: cut(message), retry: true };

  return isSentence(message)
    ? { title: "The agent could not start", hint: sentence(message), detail: null, retry: true }
    : {
        title: "The agent stopped on an error",
        hint: "Farstep could not correct it by itself. Try again.",
        detail: cut(message),
        retry: true,
      };
};

/** A turn that the agent or its model ended with an error. */
export const ended = (error: string): Fault => {
  const readable = isSentence(error);

  return {
    title: "The agent stopped before it finished",
    hint: readable ? sentence(error) : "Try again, or choose another model.",
    detail: readable ? null : cut(error),
    retry: true,
    otherModel: true,
  };
};

/** Stop in a workspace that runs no command any more. */
export const HUNG: Fault = {
  title: "The workspace did not answer, so Farstep restarted it",
  hint: "Files that were not saved or committed since the last turn can be missing.",
  detail: null,
  retry: false,
};

export const LIMIT_TITLE = "The usage limit of the plan is reached";

/** Why a thread waits when its model account is refused. `error`: the provider's own words, if any. */
export const signedOut = (name: string, key: boolean, error: string | null) => {
  const said = (error ?? "").replace(/^The model call failed: /, "").trim();

  return [
    key
      ? `The ${name} API key no longer works. Add a new key, or choose another model.`
      : `Your ${name} sign-in no longer works. Sign in again, or choose another model.`,
    ...(said !== "" && isSentence(said) ? [`${name} says: ${sentence(said)}`] : []),
  ].join(" ");
};

/** The plan is used up. `goesOn`: Farstep runs the turn again when the limit resets. */
export const limited = (error: string, resetsAt: number | null, goesOn: boolean): Fault => ({
  title: LIMIT_TITLE,
  hint: goesOn
    ? "The agent goes on by itself when the limit resets. To go on sooner, choose another model."
    : "Try again when the limit resets, or choose another model.",
  detail: cut(error),
  retry: true,
  otherModel: true,
  ...(resetsAt === null ? undefined : { resetsAt }),
});

/** A turn that ended with no text from the model and no error. */
export const NO_REPLY: Fault = {
  title: "The model did not reply",
  hint: "Try again, or choose another model.",
  detail: null,
  retry: true,
  otherModel: true,
};

/** Part of the workspace is not as the project wants it. The agent works on without it. */
export const missing = (title: string, hint: string, detail: string): Fault => ({
  title,
  hint,
  detail: detail.trim() === "" ? null : cut(detail.trim()),
  retry: false,
});

/** What the agent reads before a message that it gets a second time. */
export const AGAIN =
  "<tried-again>\nAn error stopped you while you worked on the message below. Some of its steps may be done already: check before you repeat one.\n</tried-again>\n\n";
