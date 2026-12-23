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

const fast = (choice: string, confidence: number) => ({
  answers: { verdict: { choice, confidence } },
});

const written = (content: string) => ({ choices: [{ message: { content } }] });

/** Judge one call with these answers, one for each model asked. */
const judge = async (...answers: ReadonlyArray<Schema.Json>) => {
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
      "{}",
    ),
  );

  return { opinion, asked: asked.length };
};

it("lets the fast model say yes when it is sure, and nothing else", async () => {
  expect(await judge(fast("run", 0.95))).toEqual({ opinion: { kind: "run" }, asked: 1 });

  const stop = { kind: "stop", reason: "It deploys." };

  expect(await judge(fast("run", 0.5), written("STOP: It deploys."))).toEqual({
    opinion: stop,
    asked: 2,
  });
  expect(await judge(fast("stop", 0.9), written("RUN"))).toEqual({
    opinion: { kind: "run" },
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
