import { describe, expect, it } from "vitest";
import {
  type Credential,
  EMPTY_MODEL_SETTINGS,
  offerOfOtherVendor,
  offersOf,
  type Provider,
  vendorOf,
} from "./Credential.ts";
import { CredentialId } from "./Ids.ts";

const signIn = (
  provider: Provider,
  status: Credential["status"] = "active",
): Pick<Credential, "id" | "provider" | "label" | "status"> => ({
  id: CredentialId.make(`cred_${provider}`),
  provider,
  label: "",
  status,
});

const settings = {
  ...EMPTY_MODEL_SETTINGS,
  defaults: [
    { provider: "claude-subscription", model: "claude-opus-5-6" },
    { provider: "codex-subscription", model: "gpt-6-astra" },
    { provider: "openrouter-key", model: "anthropic/claude-sonnet-5.6" },
    { provider: "openrouter-key", model: "openai/gpt-6-astra" },
  ],
} as const;

const other = (model: string, ...signIns: ReadonlyArray<ReturnType<typeof signIn>>) =>
  offerOfOtherVendor(offersOf(settings, signIns), model)?.choice;

describe("a model from another vendor", () => {
  it("reads the vendor from the id, whichever sign-in runs the model", () => {
    expect(
      [
        "claude-opus-5-6",
        "Gemini 4 Argon",
        "gpt-6-astra",
        "openai/gpt-6-astra",
        "openrouter/auto",
      ].map(vendorOf),
    ).toEqual(["anthropic", "google", "openai", "openai", null]);
  });

  it("does not take another model of the same vendor on another sign-in", () => {
    const both = [signIn("claude-subscription"), signIn("openrouter-key")];

    expect(other("claude-opus-5-6", ...both)?.model).toBe("openai/gpt-6-astra");
    expect(other("openai/gpt-6-astra", ...both)?.model).toBe("claude-opus-5-6");
  });

  it("finds none with one vendor, a sign-in that failed, or an author that nobody knows", () => {
    const claude = signIn("claude-subscription");

    expect(other("claude-opus-5-6", claude)).toBeUndefined();
    expect(
      other("claude-opus-5-6", claude, signIn("codex-subscription", "failed")),
    ).toBeUndefined();
    expect(other("mystery-1", claude, signIn("codex-subscription"))).toBeUndefined();
  });
});
