import { EMPTY_MODEL_SETTINGS, type Offer, offersOf } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { defaultsOf, everyModel } from "./DefaultModels.ts";
import { choose, modelGuide, offersNamed } from "./ThreadSetup.ts";

const offer = (model: string): Offer => ({
  key: model,
  choice: { credentialId: CredentialId.make("crd_1"), model },
  provider: "claude-subscription",
  account: "",
});

const OFFERS = [
  offer("claude-opus-5-6"),
  offer("claude-opus-5-5"),
  offer("claude-sonnet-5-6"),
  offer("claude-haiku-5-5"),
];

const MODELS = { listed: OFFERS, all: OFFERS };

const keys = (offers: ReadonlyArray<Offer>) => offers.map((item) => item.key);

const named = (name: string) => keys(offersNamed(MODELS, name))[0];

/** What a deployment with these sign-ins offers, from the bundled catalog. */
const modelsOf = (...providers: ReadonlyArray<Offer["provider"]>) => {
  const signIns = providers.map((provider) => ({
    id: CredentialId.make(provider),
    provider,
    label: provider,
    status: "active" as const,
  }));

  return {
    listed: offersOf({ ...EMPTY_MODEL_SETTINGS, defaults: defaultsOf([]) }, signIns),
    all: offersOf({ ...EMPTY_MODEL_SETTINGS, defaults: everyModel([]) }, signIns),
  };
};

it("finds a model by the name that a person uses", () => {
  expect(named("Opus")).toBe("claude-opus-5-6");
  expect(named("opus 5.5")).toBe("claude-opus-5-5");
  expect(named("Claude Sonnet 5.6")).toBe("claude-sonnet-5-6");
  expect(named("anthropic/claude-haiku-5.5")).toBe("claude-haiku-5-5");
  expect(named("gpt")).toBeUndefined();
  expect(named(" ")).toBeUndefined();
});

it("does not take another version than the one named", () => {
  expect(named("Sonnet 6")).toBeUndefined();
  expect(named("Opus 5")).toBe("claude-opus-5-6");
  expect(
    keys(offersNamed({ listed: OFFERS, all: [...OFFERS, offer("claude-opus-5")] }, "Opus 5")),
  ).toEqual(["claude-opus-5"]);
});

it("finds a model that is not in the owner's list, on an account that runs it", () => {
  const models = modelsOf("claude-subscription", "antigravity-subscription", "openrouter-key");

  expect(keys(models.listed)).not.toContain("gemini-4-neon");
  expect(keys(offersNamed(models, "Neon"))).toEqual(["gemini-4-neon"]);
  expect(offersNamed(models, "Neon")[0]?.provider).toBe("antigravity-subscription");

  const [fable, ...more] = offersNamed(models, "Fable");

  expect(more).toEqual([]);
  expect(fable?.key).toMatch(/^claude-fable-[\d-]+$/);
  expect(fable?.provider).toBe("claude-subscription");
  expect(offersNamed(models, "Fable 5")[0]?.key).toBe("claude-fable-5");
  expect(modelGuide(models)).toContain("gemini-4-neon");
});

it("refuses a model that no account runs", () => {
  expect(choose({ model: "Neon" }, modelsOf("claude-subscription"), undefined)).toMatchObject({
    ok: false,
  });
});

it("follows the project in what the chat does not name", () => {
  expect(choose({}, MODELS, OFFERS[0])).toEqual({
    ok: true,
    setup: { model: null, effort: null },
  });
  expect(choose({ effort: "high" }, MODELS, OFFERS[0])).toEqual({
    ok: true,
    setup: { model: null, effort: "high" },
  });
});
