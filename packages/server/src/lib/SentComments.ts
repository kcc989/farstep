import type { SentComments } from "@farstep/contract/Thread";

/**
 * The comments of a message are stored beside its text, which says the same, so a very long set
 * would make its row too large. Such a message shows as text.
 */
const LIMIT = 200_000;

/** The field of a message that has comments. */
export const kept = (comments: SentComments | undefined) =>
  comments === undefined || JSON.stringify(comments).length > LIMIT ? {} : { comments };

/** What a rewind took away: the message that replaces it has the comments when its words are the same. */
export const again = (
  before: { readonly text: string; readonly comments: SentComments } | undefined,
  text: string,
) => (before !== undefined && before.text.trim() === text.trim() ? before.comments : undefined);
