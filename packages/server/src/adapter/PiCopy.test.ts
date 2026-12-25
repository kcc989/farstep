import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  type Conversation,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { copyAt } from "./PiCopy.ts";

const ctx = BACKGROUND_CONTEXT;

const files = defineExtension({
  name: "files",
  tools: [
    defineTool({
      name: "read",
      description: "Read the file.",
      parameters: obj({}),
      execute: () => Promise.resolve({ output: [{ type: "text", text: "what the file says" }] }),
    }),
  ],
});

/** A harness on its own storage, with a model that answers from a list and keeps what it saw. */
const open = async () => {
  const faux = fauxProvider();
  const models = createModels();
  const registry = createRegistry();
  const seen: Array<string> = [];
  const whole: Array<string> = [];

  models.setProvider(faux.provider);
  registry.install(files);

  const agent = {
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
    instructions: "Synthetic.",
    extensions: [files],
  };

  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);

  const ask = async (
    talk: Conversation,
    text: string,
    ...answers: ReadonlyArray<ReturnType<typeof fauxAssistantMessage>>
  ) => {
    faux.setResponses(
      answers.map((answer) => (context: TranscriptContext) => {
        seen.push(JSON.stringify(context.messages));
        whole.push(JSON.stringify(context));

        return answer;
      }),
    );

    const submission = await talk.submit({ type: "input", content: text }, ctx);

    expect((await submission.wait(ctx)).status).toBe("done");

    const newest = (await talk.entries({ order: "descending" }, 1, undefined, ctx)).items[0];

    return { sessionId: String(talk.id), at: String(newest?.id) };
  };

  return { harness, agent, ask, last: () => seen.at(-1) ?? "", whole };
};

const talked = async () => {
  const one = await open();
  const root = await one.harness.root(ctx, { agent: one.agent });

  const point = await one.ask(
    root,
    "Read it.",
    fauxAssistantMessage([fauxToolCall("read", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage("I read it."),
  );

  await one.ask(root, "Taken back.", fauxAssistantMessage("Wrong way."));

  return { ...one, point };
};

it("goes on after a rewind with what a tool gave, and without the messages taken back", async () => {
  const { harness, agent, ask, last, point } = await talked();
  const talk = await copyAt(harness, point, agent, ctx);

  if (talk === undefined) throw new Error("no conversation");

  await ask(talk, "Other way.", fauxAssistantMessage("Yes."));

  expect(last()).toContain("what the file says");
  expect(last()).toContain("Other way.");
  expect(last()).not.toContain("Taken back.");
  expect(last()).not.toContain("Wrong way.");
});

it("says that a conversation is gone", async () => {
  const { harness, agent } = await open();
  const gone = { sessionId: "999", at: "1" };

  expect(await copyAt(harness, gone, agent, ctx)).toBeUndefined();
});

it("starts a turn of the project chat with the new prompt and nothing of the last one", async () => {
  const { harness, agent, ask, whole } = await open();
  const root = await harness.root(ctx, { agent });

  await ask(root, "First.", fauxAssistantMessage("Heard."));
  await root.configure({ instructions: "Newer.", compaction: { enabled: false } }, ctx);
  await root.reset(undefined, ctx);
  await ask(root, "Second.", fauxAssistantMessage("Yes."));

  const text = whole.at(-1) ?? "";

  for (const part of ["Newer.", "Second."]) expect(text).toContain(part);

  for (const part of ["Synthetic.", "First.", "Heard."]) expect(text).not.toContain(part);
});
