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

it("takes the fast model's answer when it is sure", async () => {
  expect(await judge(fast())).toEqual({ opinion: { kind: "run" }, asked: 1 });

  const { opinion, asked } = await judge(fast({ production: 0.98 }));

  expect(opinion.kind === "stop" ? opinion.reason : "").toContain("something that is live");
  expect(asked).toBe(1);
});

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
    said: [
      { text: "Look at the footer" },
      { from: "route", text: "Start with the links." },
      { from: "schedule", text: "Weekly update" },
    ],
    actions: [{ tool: "bash", input: "{}" }],
  });
  expect(AutoMode.recorded(record, page)).toEqual(record);
});
