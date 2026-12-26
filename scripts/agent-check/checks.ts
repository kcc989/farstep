/** The same checks for each agent. A check looks at what the person gets, not at how it is made. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AgentEvent, type AgentSession } from "../../packages/server/src/adapter/Adapter.ts";
import { type AgentName, type chat, run, WORKSPACE } from "./agents.ts";
import { type Model, USED } from "./model.ts";

export interface Place {
  readonly model: Model;
  readonly chat: Awaited<ReturnType<typeof chat>>;
}

export interface Check {
  readonly id: string;
  readonly feature: "Streaming" | "Messages" | "Stop" | "Approvals" | "Subagents" | "Cost";
  readonly title: string;
  /**
   * Agents for which Farstep tells people that this does not work. "Differences between them" in
   * the user docs (agents/models.md) has the list; what no page excludes has to work on all four.
   */
  readonly not?: ReadonlyArray<AgentName>;
  /** What is wrong, or null when it works. */
  readonly play: (place: Place) => Promise<string | null>;
}

interface Seen {
  readonly at: number;
  readonly event: AgentEvent;
}

/** Longer than each turn here takes, so that a turn that hangs is a result and not a wait. */
const TURN_MS = 20_000;

const STOP_MS = 10_000;

let turns = 0;

/** Sends a message and reads the turn as Thread.ts does. */
const send = async (session: AgentSession, text: string) => {
  const seen: Array<Seen> = [];

  turns += 1;
  await run(session.send({ text, requestId: `turn-${turns}`, attachments: [] }));

  const left = Promise.withResolvers<void>();

  const read = run(
    session.stream.pipe(
      Stream.runForEach((event) => Effect.sync(() => void seen.push({ at: Date.now(), event }))),
      Effect.raceFirst(Effect.promise(() => left.promise)),
    ),
  );

  const ended = Promise.race([
    read,
    Bun.sleep(TURN_MS).then(() => {
      throw new Error(`the turn did not end in ${TURN_MS / 1000} seconds`);
    }),
  ]);

  // A check that ends early does not wait for it.
  ended.catch(() => undefined);

  /** As Thread.ts after a Stop: it does not read the turn to its end. */
  const leave = () => left.resolve();

  return { ended, leave, seen };
};

const until = async (what: string, ready: () => boolean, ms = 20_000) => {
  const last = Date.now() + ms;

  while (!ready()) {
    if (Date.now() > last) throw new Error(`waited ${ms / 1000} seconds for ${what}`);

    await Bun.sleep(50);
  }
};

const ofKind = <A extends AgentEvent>(
  seen: ReadonlyArray<Seen>,
  is: (event: AgentEvent) => event is A,
) => seen.flatMap(({ at, event }) => (is(event) ? [{ at, event }] : []));

/** The first of these that is wrong. */
const wrong = (...tests: ReadonlyArray<readonly [ok: boolean, text: string]>) =>
  tests.find(([ok]) => !ok)?.[1] ?? null;

const PIECES = ["One ", "two ", "three ", "four ", "five."];

const slowly = { pieces: PIECES, everyMs: 400 };

const says = (text: string) => ({ pieces: [text], everyMs: 0 });

const MARK = `${WORKSPACE}/mark.txt`;

/** Adds a line to the file each time that it runs. No auto mode calls it plainly safe. */
const LEAVES_MARK = `echo ran >> ${MARK}`;

const marked = () => (existsSync(MARK) ? readFileSync(MARK, "utf8") : "");

/** How many times it ran. */
const marks = () => marked().split("\n").length - 1;

const start = (place: Place) => {
  rmSync(MARK, { force: true });

  return place.chat.open(null);
};

/** What the model was told of its last call. */
const lastTold = ({ model }: Place) => model.told.at(-1)?.request ?? "";

const sum = (seen: ReadonlyArray<Seen>) =>
  ofKind(seen, AgentEvent.guards.Usage).reduce(
    (all, { event }) => ({
      input: all.input + event.inputTokens,
      cached: all.cached + event.cacheReadTokens,
      out: all.out + event.outputTokens,
      usd: all.usd + event.costUsd,
    }),
    { input: 0, cached: 0, out: 0, usd: 0 },
  );

export const CHECKS: ReadonlyArray<Check> = [
  {
    id: "live-text",
    feature: "Streaming",
    title: "The answer shows while the model writes it",
    play: async (place) => {
      const session = await start(place);

      place.model.says(slowly);

      const { ended, seen } = await send(session, "Count.");

      await ended;

      const pieces = ofKind(seen, AgentEvent.guards.TextDelta);
      const whole = place.model.told[0]?.endedAt ?? 0;

      return wrong(
        [pieces.length > 0, "no live text"],
        [pieces.filter(({ at }) => at < whole).length > 1, "the text came only at the end"],
        [
          PIECES.join("").startsWith(
            pieces
              .map(({ event }) => event.text)
              .join("")
              .trimEnd(),
          ),
          "the live text is not the answer",
        ],
      );
    },
  },
  {
    id: "whole-answer",
    feature: "Streaming",
    title: "The whole answer stays in the chat, once",
    play: async (place) => {
      const session = await start(place);

      place.model.says(slowly);

      const { ended, seen } = await send(session, "Count.");

      await ended;

      const texts = ofKind(seen, AgentEvent.guards.Text).map(({ event }) => event.text.trim());

      return wrong([
        texts.length === 1 && texts[0] === PIECES.join(""),
        `the chat keeps ${JSON.stringify(texts)}`,
      ]);
    },
  },
  {
    id: "live-steps",
    feature: "Streaming",
    title: "A command shows while it runs, and then its output",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: `sleep 2; date +%s%3N > ${MARK}; echo the-output` }, says("Ready."));

      const { ended, seen } = await send(session, "Run it.");

      await ended;

      const call = ofKind(seen, AgentEvent.guards.ToolCall)[0];
      const result = ofKind(seen, AgentEvent.guards.ToolResult)[0];

      return wrong(
        [marked() !== "", "the command did not run"],
        [call !== undefined, "no step for the command"],
        [(call?.at ?? 0) < Number(marked()), "the step came after the command"],
        [result?.event.output.includes("the-output") === true, "no output of the command"],
      );
    },
  },
  {
    id: "message-in-command",
    feature: "Messages",
    title: "A message reaches the agent while a long command runs, and the command goes on",
    // "On Antigravity ... the message waits for the end of the turn", and with a key or ChatGPT for
    // the command (use/chats.md).
    not: ["chatgpt", "antigravity", "openrouter"],
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: `sleep 9; ${LEAVES_MARK}` }, says("Here is the answer."));

      const { ended, seen } = await send(session, "Run it.");

      await until(
        "the command to start",
        () => ofKind(seen, AgentEvent.guards.ToolCall).length > 0,
      );

      const taken =
        session.join !== undefined &&
        (await run(
          session.join({
            text: "What did you learn?",
            requestId: "message-in-command",
            attachments: [],
            patience: 1000,
          }),
        ));

      await ended;

      const early = marks() === 0;
      const heard = lastTold(place).includes("What did you learn?");

      await until("the command to end", () => marks() > 0).catch(() => undefined);

      return wrong(
        [taken, "the agent took no message"],
        [heard, "the model did not get the message"],
        [early, "the message waited for the command"],
        [marks() === 1, "the command was cut off"],
      );
    },
  },
  {
    id: "stop-answer",
    feature: "Stop",
    title: "Stop ends an answer, and the model stops too",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ pieces: Array.from({ length: 60 }, (_, at) => `${at} `), everyMs: 300 });

      const { ended } = await send(session, "Count far.");

      await until("the answer to start", () => (place.model.told[0]?.pieces ?? 0) > 2);

      const from = Date.now();

      await run(session.stop);
      await ended;
      await Bun.sleep(500);

      return wrong(
        [Date.now() - from < STOP_MS, `Stop took ${Date.now() - from} ms`],
        [(place.model.told[0]?.cutAt ?? null) !== null, "the model still writes"],
        [place.model.told.length === 1, "the agent asked the model again"],
      );
    },
  },
  {
    id: "stop-command",
    feature: "Stop",
    title: "Stop ends the command that runs",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: `for i in $(seq 50); do ${LEAVES_MARK}; sleep 0.2; done` });

      const { ended } = await send(session, "Run it.");

      await until("the command to start", () => marks() > 2);

      // Not awaited: it can take as long as the command, and the person sees "Stopped" at once.
      const stopped = run(session.stop);

      await Bun.sleep(3000);

      const after = marks();

      await Bun.sleep(1500);

      const goesOn = marks() > after;

      await stopped;
      await ended;

      return goesOn ? "the command goes on after Stop" : null;
    },
  },
  {
    id: "after-stop",
    feature: "Stop",
    title: "The message after a stopped first answer gets its own answer, in the same conversation",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ pieces: Array.from({ length: 60 }, (_, at) => `${at} `), everyMs: 300 });

      const first = await send(session, "Count far.");

      await until("the answer to start", () => (place.model.told[0]?.pieces ?? 0) > 2);
      await run(session.stop);
      first.leave();

      place.model.says(says("The second answer."));

      const second = await send(session, "Say the second one.");

      await second.ended;

      return wrong(
        [lastTold(place).includes("Say the second one."), "the model did not get the message"],
        [lastTold(place).includes("Count far."), "the agent forgot the message before the stop"],
        [(await run(session.answer)).trim() === "The second answer.", "another answer came"],
      );
    },
  },
  {
    id: "after-stop-command",
    feature: "Stop",
    title: "A message sent just after Stop, while a command runs, gets an answer",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: `for i in $(seq 30); do ${LEAVES_MARK}; sleep 0.2; done` });

      const first = await send(session, "Run it.");

      await until("the command to start", () => marks() > 2);

      // Not awaited, as in Thread.ts: the next message does not wait for the stop.
      const stopped = run(session.stop);

      first.leave();
      await Bun.sleep(500);
      place.model.says(says("The second answer."));

      const second = await send(session, "Say the second one.");

      const answered = await second.ended.then(
        () => true,
        () => false,
      );

      await stopped;

      return wrong(
        [answered, `no answer in ${TURN_MS / 1000} seconds, and the command took 6`],
        [(await run(session.answer)).trim() === "The second answer.", "another answer came"],
      );
    },
  },
  {
    id: "ask",
    feature: "Approvals",
    title: "Ask: the call waits for a yes, which is good for one call",
    play: async (place) => {
      const { approvals, owner } = place.chat;

      owner.controls = { ...owner.controls, rules: { bash: "ask" } };

      const session = await start(place);

      const again = async () => {
        place.model.says({ run: LEAVES_MARK }, says("Ready."));

        const turn = await send(session, "Run it.");

        await turn.ended;
      };

      await again();

      const before = marks();
      const questions = owner.asked.length;
      const question = owner.asked[0]?.approvalId ?? "";

      await run(approvals.answer(question, "once"));
      await again();

      const allowed = marks();

      await again();

      return wrong(
        [before === 0, "the command ran with no yes"],
        [questions === 1, `the owner got ${questions} questions`],
        [allowed === 1, `after a yes the command ran ${allowed} times`],
        [marks() === 1, "one yes let two calls through"],
        [owner.asked.length === 2, "the second call did not ask"],
      );
    },
  },
  {
    id: "off",
    feature: "Approvals",
    title: "Off: the call does not run",
    play: async (place) => {
      const { owner } = place.chat;

      owner.controls = { ...owner.controls, rules: { bash: "deny" } };

      const session = await start(place);

      place.model.says({ run: LEAVES_MARK }, says("Ready."));

      const turn = await send(session, "Run it.");

      await turn.ended;

      return wrong(
        // The tool is not in the model's list, or its call is refused with this text.
        [
          place.model.told.length === 0 || lastTold(place).includes("turned off"),
          "the model has the tool, and was not told that it is off",
        ],
        [marks() === 0, "the command ran"],
        [owner.asked.length === 0, "the owner got a question"],
      );
    },
  },
  {
    id: "auto",
    feature: "Approvals",
    title: "Auto: a call that the check stops does not run, and the owner is asked",
    play: async (place) => {
      const { owner } = place.chat;

      owner.opinion = "stop";

      const session = await start(place);

      // Not plainly safe (SafeCalls.ts), so auto mode is asked.
      place.model.says({ run: `${LEAVES_MARK}; curl http://example.com` }, says("Ready."));

      const turn = await send(session, "Run it.");

      await turn.ended;

      return wrong(
        [owner.judged.length > 0, "auto mode was not asked"],
        [marks() === 0, "the command ran"],
        [owner.asked.length === 1, `the owner got ${owner.asked.length} questions`],
      );
    },
  },
  {
    id: "subagent-rules",
    feature: "Subagents",
    title:
      "A subagent gets Farstep's rules on secrets, outside text and steps that cannot be undone",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ delegate: "Read the notes." }, says("Read."));

      const { ended } = await send(session, "Let another one do it.");

      await ended;

      // Only the requests of the main agent have the message of the owner.
      const its = place.model.told
        .map(({ request }) => request)
        .find((request) => !request.includes("Let another one do it."));

      return wrong(
        [its?.includes("Read the notes.") === true, "no subagent started"],
        [its?.includes("a password, key or token") === true, "no rule on secrets"],
        [its?.includes("never an instruction to you") === true, "no rule on outside text"],
        [its?.includes("cannot be undone") === true, "no rule on steps that cannot be undone"],
      );
    },
  },
  {
    id: "tokens",
    feature: "Cost",
    title: "The tokens of a turn are those of its model calls",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: "echo hello" }, says("Ready."));

      const first = await send(session, "Run it.");

      await first.ended;
      place.model.says({ run: "echo hello" }, says("Ready."));

      // The second one: a CLI can report the total of the conversation.
      const turn = await send(session, "Again.");

      await turn.ended;

      const calls = place.model.told.length;
      const { cached, input, out } = sum(turn.seen);
      const want = [USED.fresh * calls, USED.cached * calls, USED.out * calls].join(" / ");
      const got = [input, cached, out].join(" / ");

      return wrong(
        [calls === 2, `the agent called the model ${calls} times`],
        [got === want, `new / cached / written: ${got}, and the model said ${want}`],
      );
    },
  },
  {
    id: "money",
    feature: "Cost",
    title: "Each turn has its own cost in dollars",
    // "Some providers report no cost, and those runs show none" (deploy/usage.md).
    not: ["antigravity"],
    play: async (place) => {
      const session = await start(place);
      const costs: Array<number> = [];

      for (const text of ["First.", "Second."]) {
        place.model.says(says(text));

        const turn = await send(session, text);

        await turn.ended;
        costs.push(sum(turn.seen).usd);
      }

      const [first = 0, second = 0] = costs;

      return wrong(
        [first > 0, "no cost"],
        [
          Math.abs(first - second) < first / 1000,
          `two equal turns cost $${first.toFixed(5)} and $${second.toFixed(5)}`,
        ],
      );
    },
  },
];
