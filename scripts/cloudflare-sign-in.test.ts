import * as Interaction from "alchemy/Interaction";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { SCOPES, withAnswers } from "./cloudflare-sign-in.ts";

const prompts = Effect.runSync(
  Effect.provide(Interaction.Interaction, Interaction.layerNonInteractive()),
);

/** The person: always picks the last option. */
const person = {
  ...prompts,
  prompt: {
    ...prompts.prompt,
    select: <Value>(question: Interaction.SelectOptions<Value>) => {
      const last = question.options.at(-1);

      return last === undefined ? prompts.prompt.select(question) : Effect.succeed(last.value);
    },
    multiSelect: () => Effect.succeed([]),
  },
};

const { prompt } = withAnswers(person);

const options = (...values: ReadonlyArray<string>) =>
  values.map((value) => ({ value, label: value }));

describe("the Cloudflare sign-in", () => {
  it("answers how to sign in and which permissions to ask for", () => {
    const select = (message: string, ...values: ReadonlyArray<string>) =>
      Effect.runSync(prompt.select({ message, options: options(...values) }));

    expect(select("Cloudflare authentication method", "oauth", "stored")).toBe("oauth");
    expect(select("Cloudflare OAuth scopes", "custom", "basic")).toBe("custom");

    expect(
      Effect.runSync(
        prompt.multiSelect({
          message: "Select OAuth scopes",
          options: options("stream.write", ...SCOPES),
        }),
      ),
    ).toEqual(SCOPES);
  });

  it("leaves the account to the person", () => {
    const question = { message: "Select a Cloudflare account", options: options("a", "b") };

    expect(Effect.runSync(prompt.select(question))).toBe("b");
  });
});
