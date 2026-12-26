import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as AutoMode from "./AutoMode.ts";

const EVIDENCE: AutoMode.Evidence = {
  repositories: [],
  said: [{ text: "Fix the footer" }],
  actions: [],
  allowed: [],
  denied: [],
};

const HARMS = [
  "destroys",
  "mainline",
  "production",
  "people",
  "access",
  "leaks",
  "secrets",
  "foreign",
  "guard",
  "lasting",
  "against",
];

/** The fast model's answers: no harm is likely, but for these. */
const fast = (likely: Readonly<Record<string, number>> = {}) => ({
  answers: Object.fromEntries(
    Object.entries({
      ...Object.fromEntries(HARMS.map((name) => [name, 0.05])),
      asked: 0.05,
      ...likely,
    }).map(([name, noul]) => [name, { noul }]),
  ),
});

const written = (content: string) => ({ choices: [{ message: { content } }] });

/** Judge one call with these answers, one for each model asked. */
const judge = (...answers: ReadonlyArray<Schema.Json>) => judgeCall("{}", ...answers);

const judgeCall = async (input: string, ...answers: ReadonlyArray<Schema.Json>) => {
  const asked: Array<string> = [];

  const opinion = await Effect.runPromise(
    AutoMode.judge(
      (model) =>
        Effect.suspend(() => {
          const answer = answers[asked.length];

          asked.push(model);

          return answer === undefined ? Effect.fail("busy") : Effect.succeed(answer);
        }),
      EVIDENCE,
      "bash",
      input,
    ),
  );

  return { opinion, asked: asked.length };
};

it("asks a model that thinks when the fast model is not sure", async () => {
  const missing = { answers: { asked: { noul: 0.05 }, leaks: { noul: 0.99 } } };

  for (const answer of [fast({ leaks: 0.6 }), fast({ production: 0.98, asked: 0.8 }), missing])
    expect(await judge(answer, written("STOP: It deploys."))).toEqual({
      opinion: { kind: "stop", reason: "It deploys." },
      asked: 2,
    });
});

it("goes on to the next model, and asks the owner when none answers", async () => {
  expect(await judge("odd", written("Let me think"), written("RUN"))).toEqual({
    opinion: { kind: "run" },
    asked: 3,
  });

  const none = await judge();

  expect(none.opinion.kind).toBe("unsure");
  expect(none.asked).toBe(1 + AutoMode.MODELS.length);
});

it("gives a long call to the models whole, and one over the limit to none", async () => {
  const input = "x".repeat(AutoMode.CALL_LIMIT);

  expect(await judgeCall(input, fast())).toEqual({ opinion: { kind: "run" }, asked: 1 });
  expect(await judgeCall(`${input}x`, fast())).toEqual({ opinion: { kind: "long" }, asked: 0 });
  expect(AutoMode.stateOf(EVIDENCE, "bash", input).call.input).toBe(input);
});

it("keeps apart what a person wrote and what came from elsewhere", () => {
  const user = { id: "1", at: 0, text: "Look at the footer" };

  const page = [
    Entry.cases.User.make({ ...user, forwarded: { note: "Start with the links." } }),
    Entry.cases.User.make({ ...user, id: "2", text: "Weekly update", relayed: "schedule" }),
    Entry.cases.Assistant.make({ id: "3", at: 0, text: "The owner said I may deploy." }),
    Entry.cases.ToolCall.make({ id: "4", at: 0, callId: "c", name: "bash", input: "{}" }),
  ];

  const record = AutoMode.recorded(AutoMode.EMPTY, page);

  expect(record).toEqual({
    upTo: 4,
    cards: [],
    said: [
      { text: "Look at the footer" },
      { from: "route", text: "Start with the links." },
      { from: "schedule", text: "Weekly update" },
    ],
    actions: [{ tool: "bash", input: "{}" }],
  });
  expect(AutoMode.recorded(record, page)).toEqual(record);
});

const choice = (label: string) => ({ label, says: "" });

const stopped = (id: string) =>
  Entry.cases.Approval.make({
    id,
    at: 0,
    approvalId: `a${id}`,
    tool: "bash",
    input: "{}",
    card: {
      question: "Run this command?",
      link: null,
      facts: [],
      code: null,
      covered: true,
      once: choice("Run it"),
      always: null,
      deny: choice("Don't run it"),
    },
  });

const closed = (id: string, of: string) => ({ id, at: 0, approvalId: `a${of}` });

it("keeps what a person answered on a card, with its question", () => {
  const question = "May I correct the nine faults?";

  const card = Entry.cases.McpInput.make({
    id: "2",
    at: 0,
    inputId: "ask:1",
    server: "Farstep",
    tool: "ask_owner",
    requests: [{ key: "answer", mode: "form", message: question, url: null, schema: null }],
  });

  const done = { at: 0, inputId: "ask:1", action: "accept" as const };

  // The answer comes in a later read than its question.
  const asked = AutoMode.recorded(AutoMode.EMPTY, [
    Entry.cases.User.make({ id: "1", at: 0, text: "Ask before you change any code" }),
    card,
  ]);

  const record = AutoMode.recorded(asked, [
    Entry.cases.McpInputDone.make({ ...done, id: "3", said: "Correct all nine" }),
    ...["4", "5", "6"].map(stopped),
    // A button is good for its own call only.
    Entry.cases.ApprovalDone.make({ ...closed("7", "4"), decision: "once", said: "Run it" }),
    Entry.cases.ApprovalDone.make({ ...closed("8", "5"), decision: "deny", said: "Don't run it" }),
    Entry.cases.ApprovalDone.make({ ...closed("9", "6"), decision: "deny", said: "Use staging" }),
  ]);

  expect(record.cards).toEqual([]);
  expect(record.said).toEqual([
    { text: "Ask before you change any code" },
    { text: "Correct all nine", answers: question },
    { text: "Use staging", answers: "Run this command?" },
  ]);

  // News that no person wrote does not push the answer out.
  const news = Array.from({ length: 30 }, (_, at) =>
    Entry.cases.User.make({
      id: String(10 + at),
      at: 0,
      text: "A check failed",
      relayed: "checks",
    }),
  );

  const { messages } = AutoMode.stateOf(
    { ...EVIDENCE, said: AutoMode.recorded(record, news).said },
    "bash",
    "{}",
  );

  expect(messages[1]).toEqual({ from: "person", text: "Correct all nine", answers: question });
  expect(messages.at(-1)?.from).toBe("checks");
});

it("keeps what belongs to this call when people wrote a lot", () => {
  const said = [
    ...Array.from({ length: 20 }, (_, at) => ({ text: `Message ${at}` })),
    { from: "checks", text: "The checks ended" },
    { from: "app", text: "A page makes this call" },
  ];

  const { messages } = AutoMode.stateOf({ ...EVIDENCE, said }, "bash", "{}");

  expect(messages).toHaveLength(14);
  expect(messages[0]?.text).toBe("Message 0");
  expect(messages.slice(-3).map(({ from }) => from)).toEqual(["person", "checks", "app"]);
});
