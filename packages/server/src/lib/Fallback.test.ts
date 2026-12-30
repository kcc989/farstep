import { CredentialId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { firstReset, isUsedUp, next, standing, withLimit } from "./Fallback.ts";

const NOW = 1_766_600_000_000;
const HOUR = 3_600_000;

const gpt = { id: CredentialId.make("gpt"), provider: "codex-subscription" } as const;
const key = { id: CredentialId.make("key"), provider: "anthropic-key" } as const;
const router = { id: CredentialId.make("router"), provider: "openrouter-key" } as const;

const settings = (...fallbacks: ReadonlyArray<CredentialId>) => ({
  added: [],
  hidden: [],
  favorites: [{ provider: "anthropic-key", model: "claude-sonnet-5" } as const],
  fallbacks: [...fallbacks],
});

it("gives work only to a sign-in of the order, because a key costs money", () => {
  expect(next("claude-opus-5-5", [gpt, key, router], settings(), [])).toBeNull();
  expect(next("claude-opus-5-5", [key], settings(gpt.id), [])).toBeNull();
  expect(next("claude-opus-5-5", [gpt, key], settings(router.id, key.id), [])).toEqual({
    credentialId: key.id,
    model: "claude-opus-5-5",
  });
});

it("takes a model that the other sign-in has", () => {
  expect(next("claude-opus-5-5", [gpt, key], settings(gpt.id, key.id), [])).toEqual({
    credentialId: gpt.id,
    model: expect.stringMatching(/^gpt-/),
  });
});

it("asks a used-up sign-in again only after its reset, also when nobody said when", () => {
  const limits = withLimit(withLimit([], "a", NOW + 2 * HOUR, NOW), "b", null, NOW);

  expect(isUsedUp(limits, "b", NOW)).toBe(true);
  expect(firstReset(limits, NOW)).toBe(NOW + 2 * HOUR);
  expect(standing(limits, NOW + 1.5 * HOUR).map(({ credentialId }) => credentialId)).toEqual(["a"]);
  expect(isUsedUp(limits, "a", NOW + 2 * HOUR + 60_001)).toBe(false);
});
