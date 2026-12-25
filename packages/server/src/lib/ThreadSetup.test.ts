import { EMPTY_MODEL_SETTINGS, type Offer, offersOf } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { defaultsOf, everyModel } from "./DefaultModels.ts";
import { choose, offersNamed } from "./ThreadSetup.ts";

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

it("does not take another version than the one named", () => {
  expect(named("Sonnet 6")).toBeUndefined();
  expect(named("Opus 5")).toBe("claude-opus-5-6");
  expect(
    keys(offersNamed({ listed: OFFERS, all: [...OFFERS, offer("claude-opus-5")] }, "Opus 5")),
  ).toEqual(["claude-opus-5"]);
});

it("refuses a model that no account runs", () => {
  expect(choose({ model: "Neon" }, modelsOf("claude-subscription"), undefined)).toMatchObject({
    ok: false,
  });
});
