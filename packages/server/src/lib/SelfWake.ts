import { AskChoice } from "@farstep/contract/Ask";
import type { NetworkSecret } from "@farstep/contract/Environment";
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

/** The same before a question to merge: the merge queue waits as long. */
const NO_CHECKS_ASK_MS = 2 * MINUTE_MS;

const askedKey = (change: string) => `ask-merge:${change}`;

const Reminder = Schema.Struct({ id: Schema.String, note: Schema.String });

/** A change that the agent wants the owner to merge, at this commit. */
export const Asking = Schema.Struct({ change: Schema.String, commit: Schema.String });

export type Asking = typeof Asking.Type;

const Watch = Schema.Struct({
  change: Schema.String,
  since: Schema.Number,
  /** From before auto-fix was on for every thread: Farstep followed it, the agent did not ask. */
  quiet: Schema.optional(Schema.Boolean),
  /** It waits for the deploy after the merge of the change, not for the checks before it. */
  deploy: Schema.optionalKey(Schema.Boolean),
  /** What the last look said, for the people who see the thread wait. */
  startedAt: Schema.optionalKey(Schema.Number),
  usualMs: Schema.optionalKey(Schema.Number),
  waits: Schema.optionalKey(Schema.Boolean),
  /** The agent wants to ask the owner to merge these, which waits for the end of all their checks. */
  asking: Schema.optionalKey(Schema.Array(Asking)),
  /** They all ended at the last look. The next look must say so too: a review can still start. */
  ready: Schema.optionalKey(Schema.Boolean),
});

type Watch = typeof Watch.Type;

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
  /** Nothing runs: a person has to approve the rest. */
  readonly waits?: boolean;
  /** When it began, and how long it took before. */
  readonly startedAt?: number | null;
  readonly usualMs?: number | null;
}

/** The same, for a question to merge it. */
export interface MergeNow extends CiNow {
  /** Its thread, a check or a review still works. */
  readonly running?: boolean | undefined;
  /** It is merged or closed: there is nothing to ask. */
  readonly over?: boolean | undefined;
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
  readonly ciNow: (
    change: string,
    deploy: boolean,
  ) => Effect.Effect<CiNow | null, never, RuntimeContext>;
  /** The change is this thread's own and not merged, so its deploy cannot begin. */
  readonly unmerged: (change: string) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly mergeNow: (change: string) => Effect.Effect<MergeNow | null, never, RuntimeContext>;
  /** Auto-fix looks at this change too, and wakes the thread itself when CI fails. */
  readonly autoFixes: (change: string) => Effect.Effect<boolean, never, RuntimeContext>;
}

const QUESTION = "ask:";
const AWAITED = "await:";

/** Whether an McpInput entry is a question of Farstep's own. */
export const isQuestion = (inputId: string) => inputId.startsWith(QUESTION);

const OWN_WORDS = (name: string) =>
  `The owner wrote something on the card for ${name}. Farstep did not pass it on, because it could be the key. The secret is not set. Ask the owner what they want, or ask again with secret_request.`;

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

  /** The watches, without those for a deploy that waits for a merge: people see that as a change to merge. */
  const live = Effect.gen(function* () {
    const found: Array<readonly [string, Watch]> = [];

    for (const [key, item] of yield* kv.list(Watch, "ci:"))
      if (item.quiet !== true && !(item.deploy === true && (yield* deps.unmerged(item.change))))
        found.push([key, item]);

    return found;
  });

  const watch = (change: string, deploy = false) =>
    Effect.gen(function* () {
      const key = deploy ? `ci:deploy:${change}` : `ci:${change}`;

      const known = Option.getOrNull(yield* kv.get(Watch, key));

      if (known !== null && known.quiet !== true) return null;

      if ((yield* kv.list(Watch, "ci:")).length >= WATCH_LIMIT)
        return `This thread waits for ${WATCH_LIMIT} changes already.`;

      const full = yield* count;

      if (full !== null) return full;

      yield* kv.put(Watch, key, { change, since: deps.now(), ...(deploy && { deploy }) });
      yield* deps.startCi;

      return null;
    }).pipe(Effect.orDie);

  /**
   * Wake the agent when the checks and reviews of these changes ended, to ask the owner about their
   * merge then. A string is why it asks now: it waited for these commits already, or cannot wait.
   */
  const askLater = (changes: ReadonlyArray<Asking>) =>
    Effect.gen(function* () {
      let waited = true;

      for (const { change, commit } of changes)
        if (Option.getOrNull(yield* kv.get(Schema.String, askedKey(change))) !== commit)
          waited = false;

      if (waited) return "The agent waited for these commits already.";

      const change = changes.map((item) => item.change).join(", ");
      const key = `ci:merge:${change}`;
      const known = Option.getOrNull(yield* kv.get(Watch, key));

      if (known === null) {
        if ((yield* kv.list(Watch, "ci:")).length >= WATCH_LIMIT)
          return `This thread waits for ${WATCH_LIMIT} changes already.`;

        const full = yield* count;

        if (full !== null) return full;
      }

      yield* kv.put(Watch, key, { change, since: known?.since ?? deps.now(), asking: changes });
      yield* deps.startCi;

      return null;
    }).pipe(Effect.orDie);

  /** The agent waits for checks that it asked for: their end wakes it, whatever it is. */
  const watching = live.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );

  /** What it waits for now. A deploy comes first: it is the last step. */
  const waitsFor = live.pipe(
    Effect.map((rows) => {
      const item = (rows.find(([, one]) => one.deploy === true) ?? rows[0])?.[1];

      return item === undefined
        ? null
        : {
            kind: item.deploy === true ? ("deploy" as const) : ("checks" as const),
            startedAt: item.startedAt ?? item.since,
            usualMs: item.usualMs ?? null,
            waits: item.waits === true,
          };
    }),
    Effect.orDie,
  );

  /** The change of this thread merged: a deploy that it waits for can begin. True: it waits for one. */
  const merged = Effect.gen(function* () {
    const deploys = (yield* live).filter(([, item]) => item.deploy === true);

    for (const [key, item] of deploys) yield* kv.put(Watch, key, { ...item, since: deps.now() });

    if (deploys.length > 0) yield* deps.startCi;

    return deploys.length > 0;
  }).pipe(Effect.orDie);

  /** The owner stopped the thread, so the end of checks must not start it again. */
  const unwatch = Effect.gen(function* () {
    for (const [key, item] of yield* kv.list(Watch, "ci:"))
      if (item.quiet !== true) yield* kv.remove(key);
  }).pipe(Effect.orDie);

  /**
   * After a restore nothing wakes the agent: its timers are gone, and a wait that stays would keep a
   * new one from its timer. A wait for the deploy after a merge has none until a person merges.
   * True: it waited for something.
   */
  const reset = Effect.gen(function* () {
    const keys = [
      ...(yield* live).map(([key]) => key),
      ...(yield* kv.list(Reminder, "wake:")).map(([key]) => key),
      ...(yield* kv.list(Schema.String, AWAITED)).map(([key]) => key),
    ];

    for (const key of keys) yield* kv.remove(key);

    return keys.length > 0;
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

  /**
   * Wait for the thread `to` in place of `from`: the owner kept that attempt at the same task. False
   * when this thread waits for neither. It can run again after a restart.
   */
  const awaitInstead = (from: string, to: string) =>
    Effect.gen(function* () {
      if (Option.isSome(yield* kv.get(Schema.String, `${AWAITED}${from}`))) {
        yield* kv.put(Schema.String, `${AWAITED}${to}`, to);
        yield* kv.remove(`${AWAITED}${from}`);
      }

      return Option.isSome(yield* kv.get(Schema.String, `${AWAITED}${to}`));
    }).pipe(Effect.orDie);

  const forget = (threadId: string) => kv.remove(`${AWAITED}${threadId}`).pipe(Effect.orDie);

  /** Wake the agent to ask about a merge, when nothing about these changes runs any more. */
  const lookToAsk = (key: string, item: typeof Watch.Type, asking: ReadonlyArray<Asking>) =>
    Effect.gen(function* () {
      const waited = deps.now() - item.since;
      const found: Array<MergeNow | null> = [];

      for (const { change } of asking) found.push(yield* deps.mergeNow(change));

      if (found.every((now) => now?.over === true)) return yield* kv.remove(key);

      const ended = found.every(
        (now) =>
          now !== null &&
          (now.over === true ||
            (now.running !== true && (now.state !== "none" || waited > NO_CHECKS_ASK_MS))),
      );

      if (waited <= WATCH_MS && !(ended && item.ready === true)) {
        if (ended !== (item.ready === true)) yield* kv.put(Watch, key, { ...item, ready: ended });

        return;
      }

      // Its own thread repairs a failure first, and that is a new commit.
      for (const [index, { change }] of asking.entries())
        if (found[index]?.state === "failure" && (yield* deps.autoFixes(change)))
          return yield* kv.remove(key);

      for (const { change, commit } of asking)
        yield* kv.put(Schema.String, askedKey(change), commit);

      yield* deps.enqueue(
        "checks",
        `${key}:${item.since}`,
        [
          ended
            ? `The checks and reviews of ${item.change} ended.`
            : `The checks and reviews of ${item.change} have not ended after three hours.`,
          ...found.flatMap((now) => (now === null ? [] : [now.text])),
          "You wanted to merge this, and the owner has no question about it yet. If the merge is still right, call change_merge again now, with the same changes.",
        ].join("\n\n"),
        null,
      );
      yield* kv.remove(key);
    });

  /** Look at each change this thread waits for; the ones that ended wake it. */
  const lookAtCi = Effect.gen(function* () {
    for (const [key, item] of yield* kv.list(Watch, "ci:")) {
      if (item.quiet === true) {
        yield* kv.remove(key);
        continue;
      }

      if (item.asking !== undefined) {
        yield* lookToAsk(key, item, item.asking);
        continue;
      }

      const deploy = item.deploy === true;

      if (deploy && (yield* deps.unmerged(item.change))) continue;

      const ci = yield* deps.ciNow(item.change, deploy);

      // The host took a while: a person can have stopped the thread, and with it this wait.
      if (Option.isNone(yield* kv.get(Watch, key))) continue;

      const waited = deps.now() - item.since;
      const late = waited > WATCH_MS;

      const ended =
        ci !== null &&
        (ci.state === "success" ||
          ci.state === "failure" ||
          (ci.state === "none" && waited > NO_CHECKS_MS));

      if (!ended && !late) {
        if (ci !== null)
          yield* kv.put(Watch, key, {
            change: item.change,
            since: item.since,
            ...(deploy && { deploy }),
            ...(ci.startedAt != null && { startedAt: ci.startedAt }),
            ...(ci.usualMs != null && { usualMs: ci.usualMs }),
            ...(ci.waits === true && { waits: true }),
          });

        continue;
      }

      if (deploy) {
        yield* deps.enqueue(
          "checks",
          `ci:deploy:${item.change}:${item.since}`,
          [
            ended
              ? "The deploy you waited for ended. Go on with what you had left for after it, and then report."
              : "The deploy you waited for has not ended after three hours. Tell the owner what is missing.",
            ci?.text ?? "It could not be read.",
            ...(ci?.state === "failure"
              ? ["Read the log of the failed step with deploy_read."]
              : []),
          ].join("\n\n"),
          notice(
            ended
              ? ci.state === "none"
                ? "No deploy ran after the merge. The agent goes on from there."
                : `The deploy ${ci.state === "success" ? "passed" : "failed"}. The agent goes on from there.`
              : "The deploy did not end in three hours. The agent looks at it.",
          ),
        );
        yield* kv.remove(key);
        continue;
      }

      // One failure must not run two turns.
      if (ci?.state === "failure" && (yield* deps.autoFixes(item.change))) {
        yield* kv.remove(key);
        continue;
      }

      yield* deps.enqueue(
        "checks",
        `ci:${item.change}:${item.since}`,
        `${ended ? "The CI you waited for ended." : "The CI you waited for has not ended after three hours."}\n\n${ci?.text ?? `The checks of ${item.change} could not be read.`}${ci?.state === "failure" ? "\n\nRead the failed check with ci_log." : ""}`,
        notice(
          `CI of ${item.change}: ${ended ? (ci.state === "none" ? "no checks" : ci.state === "success" ? "passed" : "failed") : "no result after three hours"}.`,
        ),
      );
      yield* kv.remove(key);
    }

    // A merge starts it again (`merged`).
    if ((yield* live).length === 0) yield* deps.stopCi;
  }).pipe(Effect.orDie);

  const questions = kv.list(Question, QUESTION).pipe(
    Effect.map((rows) => rows.map(([, item]) => item)),
    Effect.orDie,
  );

  /** Show the owner a card: choices to press, or a field to fill in. */
  const ask = (question: string, choices: ReadonlyArray<AskChoice>, secret?: NetworkSecret) =>
    Effect.gen(function* () {
      const options = choices.map((item) => item.label);

      if ((yield* questions).length >= QUESTIONS_LIMIT)
        return "The owner has three questions of yours already. End your turn and wait.";

      const inputId = `${QUESTION}${crypto.randomUUID()}`;

      const asked = { inputId, question, options, choices };

      yield* kv.put(
        Question,
        inputId,
        secret === undefined
          ? asked
          : { ...asked, secret: { name: secret.name, host: secret.host } },
      );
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
              ...(secret === undefined ? undefined : { secret }),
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

  /**
   * The owner answered a card. False: the words count for nothing, and can be a key, so the caller must
   * not keep them either. That is also so when the card closed before they came.
   */
  const answer = (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(Question, inputId);

      if (Option.isNone(stored)) return false;

      const given = answers["answer"] ?? { action: "cancel" as const };
      const said = given.action === "accept" ? String(given.content?.["answer"] ?? "") : "";
      const { options = [], question, secret } = stored.value;

      // An older app has a text field on this card too, and a person can paste the key there. The
      // chat and the agent must not get it, so the words are dropped here.
      if (secret !== undefined && said !== "" && !options.includes(said)) {
        yield* deps.enqueue(
          "answer",
          inputId,
          OWN_WORDS(secret.name),
          yield* close(inputId, "cancel"),
        );

        return false;
      }

      const done = yield* close(inputId, given.action, said);

      yield* deps.enqueue(
        "answer",
        inputId,
        said === ""
          ? `The owner did not answer your question "${question}". Go on with your best judgment, or stop if you cannot.`
          : `The owner answered your question "${question}":\n\n${said}`,
        done,
      );

      return true;
    }).pipe(Effect.orDie);

  /** The owner wrote: open cards are answered by that message, and the wake count starts again. */
  const ownerWrote = Effect.gen(function* () {
    yield* kv.put(Schema.Number, "self-wakes", 0);

    for (const item of yield* questions) yield* deps.append(yield* close(item.inputId, "cancel"));
  }).pipe(Effect.orDie);

  /** Close these questions with no answer. The agent gets a turn only for one that tells it something. */
  const settle = (over: ReadonlyArray<Over>) =>
    Effect.gen(function* () {
      for (const { done, id, tell } of over) {
        const item = yield* kv.get(Question, id);

        if (Option.isNone(item)) continue;

        const closed = yield* close(
          id,
          done && item.value.secret !== undefined ? "accept" : "cancel",
        );

        yield* tell === null ? deps.append(closed) : deps.enqueue("answer", id, tell, closed);
      }
    }).pipe(Effect.orDie);

  return {
    settle,
    remind,
    reminding,
    ring,
    watch,
    askLater,
    watching,
    waitsFor,
    merged,
    unwatch,
    reset,
    lookAtCi,
    awaitThread,
    awaitInstead,
    awaited,
    forget,
    ask,
    answer,
    ownerWrote,
    questions,
  };
};
