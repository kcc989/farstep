import { Invalid } from "@farstep/contract/Errors";
import { ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { ThreadsTag } from "./Rpc.ts";

/**
 * Off: nobody can open the side chat, and nothing in the app names it, because its design did not
 * work. The code stays for a new design. `ON` in `side_chat.rs` is the same switch for the Mac app.
 */
export const SIDE_CHAT: boolean = false;

/**
 * The side chat of each thread. The server keeps nothing of it, so it lives here, as long as the
 * browser tab. It is outside the component: an answer that comes after the person left the thread
 * is there when they come back.
 */

export const SideTurn = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  /** What the agent looked at. Null: the deployment is too old to pass an answer on. */
  looked: Schema.NullOr(Schema.Array(Schema.String)),
  /** The main chat has it. */
  sent: Schema.Boolean,
});

export type SideTurn = typeof SideTurn.Type;

export const SideTalk = Schema.Struct({
  turns: Schema.Array(SideTurn),
  /** The question that waits for its answer. */
  asked: Schema.NullOr(Schema.String),
  /** Why the last question got no answer. */
  problem: Schema.NullOr(Schema.String),
});

export type SideTalk = typeof SideTalk.Type;

/** Of the side chat that goes along with a question; the server cuts it by its length too. */
const EARLIER_TURNS = 20;

const keyOf = (threadId: string) => `farstep.side-chat.${threadId}`;

const savedTurns = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(SideTurn)));

const talks = new Map<string, SideTalk>();

export const readTalk = (threadId: string): SideTalk => {
  const known = talks.get(threadId);

  if (known !== undefined) return known;

  let turns: ReadonlyArray<SideTurn> = [];

  try {
    turns = Option.getOrElse(
      savedTurns(globalThis.sessionStorage.getItem(keyOf(threadId))),
      () => [],
    );
  } catch {
    // No storage in this window: the side chat lasts as long as its page.
  }

  return { turns, asked: null, problem: null };
};

const keep = (threadId: string, talk: SideTalk) =>
  Effect.sync(() => {
    talks.set(threadId, talk);

    try {
      if (talk.turns.length === 0) globalThis.sessionStorage.removeItem(keyOf(threadId));
      else globalThis.sessionStorage.setItem(keyOf(threadId), JSON.stringify(talk.turns));
    } catch {
      // The map has it.
    }

    return talk;
  });

/** Ask the next question. The answer, or why there is none, is in the talk. */
export class AskSide extends Command.Service<AskSide>()("farstep/AskSide", {
  args: { threadId: ThreadId, question: Schema.String },
  success: SideTalk,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ threadId, question }) =>
        Effect.gen(function* () {
          const { turns } = readTalk(threadId);

          yield* keep(threadId, { turns, asked: question, problem: null });

          const earlier = turns
            .slice(-EARLIER_TURNS)
            .map((turn) => ({ question: turn.question, answer: turn.answer }));

          return yield* client.AskAside({ threadId, question, earlier }).pipe(
            Effect.map(({ answer, looked }) => ({
              turns: [...turns, { question, answer, looked: looked ?? null, sent: false }],
              asked: null,
              problem: null,
            })),
            Effect.catch((error) =>
              Effect.succeed({
                turns,
                asked: null,
                problem: error instanceof Invalid ? error.message : "No answer came. Try again.",
              }),
            ),
            Effect.flatMap((talk) => keep(threadId, talk)),
          );
        });
    }),
  );
}

/** Give an answer of the side chat to the main chat. */
export class PassOn extends Command.Service<PassOn>()("farstep/PassOn", {
  args: { threadId: ThreadId, at: Schema.Number, requestId: Schema.String },
  success: SideTalk,
  error: Schema.String,
  invalidates: () => [ThreadsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ threadId, at, requestId }) =>
        Effect.gen(function* () {
          const turn = readTalk(threadId).turns[at];

          if (turn === undefined) return readTalk(threadId);

          yield* client
            .SendMessage({
              threadId,
              text: "Use this answer from my side chat.",
              requestId,
              aside: { question: turn.question, answer: turn.answer },
            })
            .pipe(
              // A dead connection gives no answer and no error. The request ID makes it land once.
              Effect.timeout("20 seconds"),
              Effect.retry({ times: 2, schedule: Schedule.exponential("300 millis") }),
              Effect.mapError((error) =>
                error instanceof Invalid ? error.message : "It was not sent. Try again.",
              ),
            );

          const talk = readTalk(threadId);

          return yield* keep(threadId, {
            ...talk,
            turns: talk.turns.map((item, index) => (index === at ? { ...item, sent: true } : item)),
          });
        });
    }),
  );
}

/** Start again with an empty side chat. */
export const ClearSide = Command.make(
  "farstep/ClearSide",
  { args: { threadId: Schema.String } },
  ({ threadId }) => keep(threadId, { turns: [], asked: null, problem: null }),
);
