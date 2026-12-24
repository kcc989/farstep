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
import { exportAt, forkAt, importInto } from "./PiFork.ts";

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

  models.setProvider(faux.provider);
  registry.install(files);

  const agent = {
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
    instructions: "Synthetic.",
    extensions: [files],
  };

  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, { models, registry }, ctx);

  // As `Pi.lend` opens it, beside the one of the running thread.
  const reader = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), readOnly: true },
    ctx,
  );

  const ask = async (
    talk: Conversation,
    text: string,
    ...answers: ReadonlyArray<ReturnType<typeof fauxAssistantMessage>>
  ) => {
    faux.setResponses(
      answers.map((answer) => (context: TranscriptContext) => {
        seen.push(JSON.stringify(context.messages));

        return answer;
      }),
    );

    const submission = await talk.submit({ type: "input", content: text }, ctx);

    expect((await submission.wait(ctx)).status).toBe("done");

    const newest = (await talk.entries({ order: "descending" }, 1, undefined, ctx)).items[0];

    return { sessionId: String(talk.id), at: String(newest?.id) };
  };

  return { harness, reader, agent, ask, last: () => seen.at(-1) ?? "" };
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
  const talk = await forkAt(harness, point, agent, ctx);

  if (talk === undefined) throw new Error("no conversation");

  await ask(talk, "Other way.", fauxAssistantMessage("Yes."));

  expect(last()).toContain("what the file says");
  expect(last()).toContain("Other way.");
  expect(last()).not.toContain("Taken back.");
  expect(last()).not.toContain("Wrong way.");
});

it("takes the same messages to the storage of another thread", async () => {
  const from = await talked();
  const json = await exportAt(from.reader, from.point, ctx);
  const to = await open();

  if (json === null) throw new Error("no messages");

  const talk = await importInto(to.harness, json, to.agent, ctx);

  await to.ask(talk, "Other way.", fauxAssistantMessage("Yes."));

  expect(to.last()).toContain("what the file says");
  expect(to.last()).toContain("I read it.");
  expect(to.last()).toContain("Other way.");
  expect(to.last()).not.toContain("Taken back.");
});

it("says that a conversation is gone", async () => {
  const { harness, reader, agent } = await open();
  const gone = { sessionId: "999", at: "1" };

  expect(await forkAt(harness, gone, agent, ctx)).toBeUndefined();
  expect(await exportAt(reader, gone, ctx)).toBeNull();
});
