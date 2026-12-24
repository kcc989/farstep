import { Entry } from "@farstep/contract/Thread";

/**
 * A chat shows what the agent does, not what Farstep and the agent tell each other. Until
 * 2026-12-24 these notes went into chats as gray lines, and old chats still have them.
 */
const OLD_LINES: ReadonlyArray<RegExp> = [
  // The note of `wake_me`.
  /^Reminder: /,
  // What the learning pass wrote for later agents. The Memory page has it, with its history.
  /^Saved to (project|your) memory: /,
  // The words of a tool or a browser, which the agent then worked on.
  / finished \S+\. Sent the result to the agent\.$/,
  /^(Page not saved|The page has an error): [^]* The agent corrects it\.$/,
];

/** Whether an entry of an old chat is such a note. People do not get it. */
export const isAgentNote = (entry: Entry) =>
  Entry.guards.Notice(entry) &&
  entry.edit === undefined &&
  entry.fault === undefined &&
  OLD_LINES.some((line) => line.test(entry.text));
