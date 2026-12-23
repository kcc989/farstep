import type { Offer } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { choose, offerNamed } from "./ThreadSetup.ts";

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

const named = (name: string) => offerNamed(OFFERS, name)?.key;

it("finds a model by the name that a person uses", () => {
  expect(named("Opus")).toBe("claude-opus-5-6");
  expect(named("opus 5.5")).toBe("claude-opus-5-5");
  expect(named("Claude Sonnet 5.6")).toBe("claude-sonnet-5-6");
  expect(named("anthropic/claude-haiku-5.5")).toBe("claude-haiku-5-5");
  expect(named("gpt")).toBeUndefined();
  expect(named(" ")).toBeUndefined();
});

it("says which models and efforts there are when one does not fit", () => {
  const wrong = choose({ model: "gpt" }, OFFERS, OFFERS[0]);

  expect(wrong).toMatchObject({ ok: false });
  expect(JSON.stringify(wrong)).toContain("claude-sonnet-5-6");

  // Claude Code has no "off".
  expect(choose({ effort: "off" }, OFFERS, OFFERS[0])).toMatchObject({ ok: false });
});

it("follows the project in what the chat does not name", () => {
  expect(choose({}, OFFERS, OFFERS[0])).toEqual({
    ok: true,
    setup: { model: null, effort: null },
  });
  expect(choose({ effort: "high" }, OFFERS, OFFERS[0])).toEqual({
    ok: true,
    setup: { model: null, effort: "high" },
  });
});
