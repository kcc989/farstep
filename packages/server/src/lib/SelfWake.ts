import { AskChoice } from "@farstep/contract/Ask";
import type { MessageSource } from "@farstep/contract/Run";
import { Entry, type McpInputAnswer } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Kv from "./Kv.ts";
import { SecretAsked } from "./OwnerTools.ts";
import type { Over } from "./Settled.ts";

/**
 * How a thread's agent waits without a running turn: reminders, the end of CI, the result of
 * a thread that it started, and questions to the owner. Each comes back as the thread's next message.
 *
 * A thread that wakes itself could go on forever, so it may do so WAKES_LIMIT times;
 * a message from the owner sets the count back.
 */

const WAKES_LIMIT = 20;
const REMINDERS_LIMIT = 5;
const WATCH_LIMIT = 5;
const QUESTIONS_LIMIT = 3;

const MINUTE_MS = 60_000;
const SHORTEST_MIN = 5;
const LONGEST_MIN = 30 * 24 * 60;

/** CI that has not ended by then is told as it is. */
const WATCH_MS = 3 * 60 * MINUTE_MS;

/** A commit with no checks this long after the wait began has none. */
const NO_CHECKS_MS = 5 * MINUTE_MS;

const Reminder = Schema.Struct({ id: Schema.String, note: Schema.String });

const Watch = Schema.Struct({
  change: Schema.String,
  since: Schema.Number,
  /** Farstep follows it, the agent did not ask: only a failure wakes the thread. */
  quiet: Schema.optional(Schema.Boolean),
});

const Question = Schema.Struct({
  inputId: Schema.String,
  question: Schema.String,
  options: Schema.optionalKey(Schema.Array(Schema.String)),
  choices: Schema.optionalKey(Schema.Array(AskChoice)),
  /** The secret that it asks for: when that is there, nobody needs to answer. */
  secret: Schema.optionalKey(SecretAsked),
});

/** What `ci_status` says about a change now. Null: it could not be read. */
export interface CiNow {
  readonly state: "none" | "pending" | "success" | "failure";
  readonly text: string;
}

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly now: () => number;
  readonly append: (entry: Entry) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly enqueue: (
    source: MessageSource,
    requestId: string,
    text: string,
    /** What the chat shows of it. Null: nothing. */
    shown: Entry | null,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly scheduleReminder: (
    id: string,
    afterMs: number,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Call `lookAtCi` each minute, until `stopCi`. */
  readonly startCi: Effect.Effect<void, never, RuntimeContext>;
  readonly stopCi: Effect.Effect<void, never, RuntimeContext>;
  readonly ciNow: (change: string) => Effect.Effect<CiNow | null, never, RuntimeContext>;
  /** Auto-fix looks at this change too, and wakes the thread itself when CI fails. */
  readonly autoFixes: (change: string) => Effect.Effect<boolean, never, RuntimeContext>;
}

const QUESTION = "ask:";
const AWAITED = "await:";

/** Whether an McpInput entry is a question of Farstep's own. */
export const isQuestion = (inputId: string) => inputId.startsWith(QUESTION);

const notice = (text: string) => Entry.cases.Notice.make({ id: "", at: 0, text });

export const make = (deps: Deps) => {
  const { kv } = deps;

  const wakes = kv.get(Schema.Number, "self-wakes").pipe(Effect.map(Option.getOrElse(() => 0)));

  /** Count one wake. A string is why the thread may not wake itself now. */
  const count = Effect.gen(function* () {
    const used = yield* wakes;

    if (used >= WAKES_LIMIT)
      return `This thread woke itself ${WAKES_LIMIT} times since the owner last wrote, which is the limit. Tell the owner what you wait for, and end your turn.`;

    yield* kv.put(Schema.Number, "self-wakes", used + 1);

    return null;
  });

  const remind = (minutes: number, note: string) =>
    Effect.gen(function* () {
      if (minutes < SHORTEST_MIN || minutes > LONGEST_MIN)
        return `Give ${SHORTEST_MIN} to ${LONGEST_MIN} minutes.`;

      if ((yield* kv.list(Reminder, "wake:")).length >= REMINDERS_LIMIT)
        return `This thread has ${REMINDERS_LIMIT} reminders already.`;

      const full = yield* count;

      if (full !== null) return full;

      const id = crypto.randomUUID();

      yield* kv.put(Reminder, `wake:${id}`, { id, note });
      yield* deps.scheduleReminder(id, Math.round(minutes * MINUTE_MS));

      return null;
    }).pipe(Effect.orDie);

  /** A reminder that the agent set still has to come. */
  const reminding = kv.list(Reminder, "wake:").pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );

  /** A reminder's time came. */
  const ring = (id: string) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(Reminder, `wake:${id}`);

      if (Option.isNone(stored)) return;

      yield* deps.enqueue(
        "reminder",
        `wake:${id}`,
        `The reminder you set in this thread is due. Your note:\n\n${stored.value.note}`,
        // The note is for the agent. People see what it does with it.
        null,
      );
      yield* kv.remove(`wake:${id}`);
    }).pipe(Effect.orDie);

  const watch = (change: string) =>
    Effect.gen(function* () {
      const key = `ci:${change}`;

      const known = Option.getOrNull(yield* kv.get(Watch, key));

      if (known !== null && known.quiet !== true) return null;

      if ((yield* kv.list(Watch, "ci:")).length >= WATCH_LIMIT)
        return `This thread waits for ${WATCH_LIMIT} changes already.`;

      const full = yield* count;

      if (full !== null) return full;

      yield* kv.put(Watch, key, { change, since: deps.now() });
      yield* deps.startCi;

      return null;
    }).pipe(Effect.orDie);

  /** The agent waits for checks that it asked for: their end wakes it, whatever it is. */
  const watching = kv.list(Watch, "ci:").pipe(
    Effect.map((rows) => rows.some(([, item]) => item.quiet !== true)),
    Effect.orDie,
  );

  /** The owner stopped the thread, so the end of checks must not start it again. */
  const unwatch = Effect.gen(function* () {
    for (const [key, item] of yield* kv.list(Watch, "ci:"))
      if (item.quiet !== true) yield* kv.remove(key);
  }).pipe(Effect.orDie);

  /**
   * Follow the checks of a commit that the agent handed in, so that it need not wait for them.
   * Each commit once: an agent that leaves a failure as it is must not hear of it for ever.
   */
  const follow = (change: string, commit: string) =>
    Effect.gen(function* () {
      const key = `ci:${change}`;
      const handedIn = `followed:${change}`;

      if (Option.getOrNull(yield* kv.get(Schema.String, handedIn)) === commit) return;

      yield* kv.put(Schema.String, handedIn, commit);

      if (Option.isSome(yield* kv.get(Watch, key))) return;

      yield* kv.put(Watch, key, { change, since: deps.now(), quiet: true });
      yield* deps.startCi;
    }).pipe(Effect.orDie);

  /** Wait for the result of a thread that this one starts. A string is why it cannot. */
  const awaitThread = (threadId: string) =>
    Effect.gen(function* () {
      const key = `${AWAITED}${threadId}`;

      if (Option.isSome(yield* kv.get(Schema.String, key))) return null;

      const full = yield* count;

      if (full !== null) return full;

      yield* kv.put(Schema.String, key, threadId);

      return null;
    }).pipe(Effect.orDie);

  /** The threads whose results this one waits for. */
  const awaited = kv.list(Schema.String, AWAITED).pipe(
    Effect.map((rows) => rows.map(([, id]) => id)),
    Effect.orDie,
  );

  const forget = (threadId: string) => kv.remove(`${AWAITED}${threadId}`).pipe(Effect.orDie);

  /** Look at each change this thread waits for; the ones that ended wake it. */
  const lookAtCi = Effect.gen(function* () {
    for (const [key, item] of yield* kv.list(Watch, "ci:")) {
      const ci = yield* deps.ciNow(item.change);
      const waited = deps.now() - item.since;
      const late = waited > WATCH_MS;

      const ended =
        ci !== null &&
        (ci.state === "success" ||
          ci.state === "failure" ||
          (ci.state === "none" && waited > NO_CHECKS_MS));

      if (!ended && !late) continue;

      // One failure must not run two turns.
      if (ci?.state === "failure" && (yield* deps.autoFixes(item.change))) {
        yield* kv.remove(key);
        continue;
      }

      if (item.quiet === true && (ci?.state !== "failure" || (yield* count) !== null)) {
        yield* kv.remove(key);
        continue;
      }

      yield* deps.enqueue(
        "checks",
        `ci:${item.change}:${item.since}`,
        `${item.quiet === true ? "A check of your change failed. Fix the cause and report again. If you still need something from the owner, say it again in that report." : ended ? "The CI you waited for ended." : "The CI you waited for has not ended after three hours."}\n\n${ci?.text ?? `The checks of ${item.change} could not be read.`}${ci?.state === "failure" ? "\n\nRead the failed check with ci_log." : ""}`,
        notice(
          `CI of ${item.change}: ${ended ? (ci.state === "none" ? "no checks" : ci.state === "success" ? "passed" : "failed") : "no result after three hours"}.`,
        ),
      );
      yield* kv.remove(key);
    }

    if ((yield* kv.list(Watch, "ci:")).length === 0) yield* deps.stopCi;
  }).pipe(Effect.orDie);

  const questions = kv.list(Question, QUESTION).pipe(
    Effect.map((rows) => rows.map(([, item]) => item)),
    Effect.orDie,
  );

  /** Show the owner a card: choices to press, or a field to fill in. */
  const ask = (question: string, choices: ReadonlyArray<AskChoice>, secret?: SecretAsked) =>
    Effect.gen(function* () {
      const options = choices.map((item) => item.label);

      if ((yield* questions).length >= QUESTIONS_LIMIT)
        return "The owner has three questions of yours already. End your turn and wait.";

      const inputId = `${QUESTION}${crypto.randomUUID()}`;

      const asked = { inputId, question, options, choices };

      yield* kv.put(Question, inputId, secret === undefined ? asked : { ...asked, secret });
      yield* deps.append(
        Entry.cases.McpInput.make({
          id: "",
          at: 0,
          inputId,
          server: "Farstep",
          tool: "ask_owner",
          requests: [
            {
              key: "answer",
              mode: "form",
              message: question,
              url: null,
              schema: JSON.stringify({
                type: "object",
                properties: {
                  answer:
                    options.length === 0
                      ? { type: "string", title: "Your answer" }
                      : { type: "string", title: "Your answer", enum: options },
                },
                required: ["answer"],
              }),
              choices,
            },
          ],
        }),
      );

      return null;
    }).pipe(Effect.orDie);

  const close = (inputId: string, action: "accept" | "decline" | "cancel", said = "") => {
    const done = { id: "", at: 0, inputId, action };

    return kv
      .remove(inputId)
      .pipe(Effect.as(Entry.cases.McpInputDone.make(said === "" ? done : { ...done, said })));
  };

  /** The owner answered a card. */
  const answer = (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(Question, inputId);

      if (Option.isNone(stored)) return;

      const given = answers["answer"] ?? { action: "cancel" as const };
      const said = given.action === "accept" ? String(given.content?.["answer"] ?? "") : "";
      const done = yield* close(inputId, given.action, said);

      yield* deps.enqueue(
        "answer",
        inputId,
        said === ""
          ? `The owner did not answer your question "${stored.value.question}". Go on with your best judgment, or stop if you cannot.`
          : `The owner answered your question "${stored.value.question}":\n\n${said}`,
        done,
      );
    }).pipe(Effect.orDie);

  /** The owner wrote: open cards are answered by that message, and the wake count starts again. */
  const ownerWrote = Effect.gen(function* () {
    yield* kv.put(Schema.Number, "self-wakes", 0);

    for (const item of yield* questions) yield* deps.append(yield* close(item.inputId, "cancel"));
  }).pipe(Effect.orDie);

  /** Close these questions with no answer. The agent gets a turn only for one that tells it something. */
  const settle = (over: ReadonlyArray<Over>) =>
    Effect.gen(function* () {
      for (const { id, tell } of over) {
        if (Option.isNone(yield* kv.get(Question, id))) continue;

        const closed = yield* close(id, "cancel");

        yield* tell === null ? deps.append(closed) : deps.enqueue("answer", id, tell, closed);
      }
    }).pipe(Effect.orDie);

  return {
    settle,
    remind,
    reminding,
    ring,
    watch,
    watching,
    unwatch,
    follow,
    lookAtCi,
    awaitThread,
    awaited,
    forget,
    ask,
    answer,
    ownerWrote,
    questions,
  };
};
