/** The same checks for each agent. A check looks at what the person gets, not at how it is made. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AgentEvent, type AgentSession } from "../../packages/server/src/adapter/Adapter.ts";
import type { RunCalls } from "../../packages/contract/src/Inspect.ts";
import * as Inspect from "../../packages/server/src/lib/Inspect.ts";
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
  /** Agents that it is for, when what it looks at is a part of theirs alone. */
  readonly only?: ReadonlyArray<AgentName>;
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

const NO_RUN = {
  id: "",
  prompt: "",
  startedAt: 0,
  endedAt: null,
  costUsd: null,
  calls: [],
  dropped: 0,
};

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

/** Farstep's own agent, whose subagents are ours. */
const OURS: ReadonlyArray<AgentName> = ["chatgpt", "openrouter"];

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

const answered = (seen: ReadonlyArray<Seen>, text: string) =>
  ofKind(seen, AgentEvent.guards.Text).some(({ event }) => event.text.includes(text));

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
    play: async (place) => {
      const session = await start(place);

      place.model.says(
        { run: `sleep 14; ${LEAVES_MARK}; echo result-$((40 + 2))` },
        says("The first answer."),
        says("The second answer."),
      );

      const { ended, seen } = await send(session, "Run it.");
      let over = false;

      ended.then(
        () => (over = true),
        () => undefined,
      );

      const told = (text: string) => place.model.told.some(({ request }) => request.includes(text));

      // Claude Code names the file of the output and does not give the output itself.
      const learned = () => told("result-42") || told("<task-notification>");

      const join = (text: string) =>
        run(
          session.join?.({ text, requestId: text, attachments: [], patience: 1000 }) ??
            Effect.succeed(false),
        );

      await until(
        "the command to start",
        () => ofKind(seen, AgentEvent.guards.ToolCall).length > 0,
      );

      if (!(await join("What did you learn?"))) return "the agent took no message";

      await until("the first answer", () => answered(seen, "The first answer."));

      const early = marks() === 0;

      // The turn stays open for the command, or the command goes on without a turn.
      await Bun.sleep(300);

      const later = over ? await send(session, "And now?") : null;

      if (later === null && !(await join("And now?"))) return "the agent took no second message";

      await until("the second answer", () => answered(later?.seen ?? seen, "The second answer."));

      const earlyToo = marks() === 0;

      await until("the command to end", () => marks() > 0).catch(() => undefined);
      await until("the result", learned).catch(() => undefined);
      await (later?.ended ?? ended);

      return wrong(
        [told("What did you learn?"), "the model did not get the message"],
        [early, "the message waited for the command"],
        [told("And now?"), "the model did not get the second message"],
        [earlyToo, "the second message waited for the command"],
        [marks() === 1, "the command was cut off"],
        [learned(), "the model did not get the result of the command"],
      );
    },
  },
  {
    id: "unread",
    feature: "Messages",
    title: "When the agent's process is killed, only a message that it did not read comes back",
    // Farstep's own agent has no process of its own.
    only: ["claude", "antigravity"],
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: "sleep 2" }, { run: "sleep 30" });

      const { ended, seen } = await send(session, "Run them.");

      const calls = async (count: number) =>
        until(
          `command ${count}`,
          () => ofKind(seen, AgentEvent.guards.ToolCall).length >= count,
          15_000,
        );

      const join = (requestId: string) =>
        run(
          session.join?.({ text: `Message ${requestId}`, requestId, attachments: [] }) ??
            Effect.succeed(false),
        );

      await calls(1);

      if (!(await join("read"))) return "the agent took no message";

      await calls(2);

      if (!lastTold(place).includes("Message read")) return "the model did not get the message";

      if (!(await join("unread"))) return "the agent took no second message";

      execFileSync("pkill", ["-KILL", "-x", "claude|agy"]);
      await ended;

      const end = ofKind(seen, AgentEvent.guards.TurnEnded).at(-1)?.event;

      return wrong([
        JSON.stringify(end?.unread) === '["unread"]',
        `the turn ended with ${JSON.stringify(end)}`,
      ]);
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
    id: "stop-command-aside",
    feature: "Stop",
    title: "Stop also ends a command that went on in the background for a message",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: `sleep 14; ${LEAVES_MARK}` }, says("The first answer."));

      const from = Date.now();

      const { ended, leave, seen } = await send(session, "Run it.");

      await until(
        "the command to start",
        () => ofKind(seen, AgentEvent.guards.ToolCall).length > 0,
      );

      await run(
        session.join?.({
          text: "Hello?",
          requestId: "aside",
          attachments: [],
          patience: 1000,
        }) ?? Effect.void,
      );
      await until("the first answer", () => answered(seen, "The first answer."));

      // The turn of Claude Code is over then, and its background work has checks of its own.
      const open = await Promise.race([ended.then(() => false), Bun.sleep(500).then(() => true)]);

      if (!open) return null;

      await Promise.race([run(session.stop), Bun.sleep(STOP_MS)]);
      leave();
      // Until after the command's own end.
      await Bun.sleep(Math.max(0, from + 17_000 - Date.now()));

      return wrong([marks() === 0, "the command went on after Stop"]);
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

      const replied = await second.ended.then(
        () => true,
        () => false,
      );

      await stopped;

      return wrong(
        [replied, `no answer in ${TURN_MS / 1000} seconds, and the command took 6`],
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
    id: "subagent-steps",
    feature: "Subagents",
    title: "What a subagent does shows under its call, and what it used counts",
    // A subagent of Claude Code works on after the turn, so no order of answers holds for it.
    only: OURS,
    play: async (place) => {
      const session = await start(place);

      place.model.says(
        { delegate: "Say hello." },
        { run: "echo hello" },
        says("It said hello."),
        says("Ready."),
      );

      const { ended, seen } = await send(session, "Let another one do it.");

      await ended;

      const calls = ofKind(seen, AgentEvent.guards.ToolCall).map(({ event }) => event);
      const results = ofKind(seen, AgentEvent.guards.ToolResult).map(({ event }) => event);
      const [task, step] = calls;
      const { cached, input, out } = sum(seen);
      const told = place.model.told.length;
      const inside = ofKind(seen, AgentEvent.guards.ModelCall).filter(({ event }) => event.agent);

      return wrong(
        [told === 4, `the model was called ${told} times`],
        [inside.length === 2, `${inside.length} of its 2 model calls are in the inspector`],
        [calls.length === 2 && step?.parent === task?.callId, "the step is not under its call"],
        [
          results[0]?.callId === step?.callId && results[0]?.output.includes("hello") === true,
          "the step has no result before the subagent's answer",
        ],
        [results[1]?.output === "It said hello.", `it gave back: ${results[1]?.output}`],
        [!answered(seen, "It said hello."), "its words are in the answer"],
        [
          input === USED.fresh * told && cached === USED.cached * told && out === USED.out * told,
          "its tokens are not all counted",
        ],
      );
    },
  },
  {
    id: "subagent-explore",
    feature: "Subagents",
    title: "The subagent that explores can search, and cannot change anything",
    only: OURS,
    play: async (place) => {
      const session = await start(place);

      await Bun.write(`${WORKSPACE}/notes.txt`, "the needle is here");

      place.model.says(
        { delegate: "Find the needle.", to: "Explore" },
        { call: { name: "grep", args: { pattern: "needle", path: WORKSPACE } } },
        { run: LEAVES_MARK },
        { call: { name: "write", args: { path: MARK, content: "ran\n" } } },
        says("Found."),
        says("Ready."),
      );

      const { ended, seen } = await send(session, "Let another one look.");

      await ended;

      const [found, ...others] = ofKind(seen, AgentEvent.guards.ToolResult);

      return wrong(
        [found?.event.output.includes("notes.txt:1:") === true, "it did not find the text"],
        [marks() < 1, "it changed a file"],
        [others.slice(0, 2).every(({ event }) => event.isError), "it has a tool that writes"],
        [others.at(-1)?.event.output === "Found.", "it gave no answer"],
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
    id: "model-calls",
    feature: "Cost",
    title: "The session inspector has each model call",
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: "echo hello" }, says("Ready."));

      const turn = await send(session, "Run it.");

      await turn.ended;

      const events = ofKind(turn.seen, AgentEvent.guards.ModelCall);
      const none: RunCalls = { ...NO_RUN, startedAt: turn.seen[0]?.at ?? 0 };
      const { calls } = events.reduce((all, { event }) => Inspect.noted(all, event), none);
      const [first] = calls;

      return wrong(
        [
          calls.length === 2,
          `the agent called the model 2 times, and the list has ${calls.length}`,
        ],
        [
          calls.every(
            (call) =>
              call.inputTokens === USED.fresh &&
              call.cacheReadTokens === USED.cached &&
              call.outputTokens === USED.out,
          ),
          `other tokens than the model said: ${JSON.stringify(calls)}`,
        ],
        [
          calls.every(
            ({ endedAt, startedAt }) =>
              endedAt !== null && (startedAt === null || startedAt <= endedAt),
          ),
          `wrong times: ${JSON.stringify(calls)}`,
        ],
        [
          first?.startedAt === null || first?.tools.length === 1,
          `the first call has not its tool: ${JSON.stringify(first)}`,
        ],
      );
    },
  },
  {
    id: "context-parts",
    feature: "Cost",
    title: "The agent says what fills its context",
    not: ["antigravity"],
    play: async (place) => {
      const session = await start(place);

      place.model.says({ run: "echo hello" }, says("Ready."));

      const turn = await send(session, "Run it.");

      await turn.ended;

      // Farstep's own agent says it with each turn. Claude Code is asked.
      const own = ofKind(turn.seen, AgentEvent.guards.Filled).at(-1)?.event.parts;
      const parts = own ?? (await place.chat.countContext()) ?? [];

      return wrong([
        parts.some(({ name }) => /tools$/i.test(name)) && parts.every(({ tokens }) => tokens > 0),
        `the parts: ${JSON.stringify(parts)}`,
      ]);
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
