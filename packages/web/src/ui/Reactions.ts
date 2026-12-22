import type { Reaction } from "@farstep/contract/Thread";

/** One emoji under a message, with everyone who put it there. */
export interface ReactionGroup {
  readonly emoji: string;
  readonly count: number;
  /** The person signed in is one of them: a press takes it off. */
  readonly mine: boolean;
  readonly names: string;
}

export const isMine = (reaction: Reaction, me: string | null) =>
  reaction.by === "person" && (reaction.author === undefined || reaction.author.userId === me);

/** The emoji of a message in the order they came. */
export const groupsOf = (
  reactions: ReadonlyArray<Reaction>,
  me: string | null,
): ReadonlyArray<ReactionGroup> =>
  [...new Set(reactions.map((item) => item.emoji))].map((emoji) => {
    const all = reactions.filter((item) => item.emoji === emoji);

    return {
      emoji,
      count: all.length,
      mine: all.some((item) => isMine(item, me)),
      names: all
        .map((item) =>
          item.by === "agent" ? "Farstep" : isMine(item, me) ? "You" : (item.author?.name ?? "You"),
        )
        .join(", "),
    };
  });
