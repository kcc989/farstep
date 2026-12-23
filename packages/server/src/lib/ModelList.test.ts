import {
  type Credential,
  EMPTY_MODEL_SETTINGS,
  modelList,
  type ModelSettings,
  offerFor,
  offersOf,
  pickerModels,
  type Provider,
  withList,
} from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";

const credential = (
  id: string,
  provider: Provider,
  status: Credential["status"] = "active",
): Pick<Credential, "id" | "provider" | "label" | "status"> => ({
  id: CredentialId.make(id),
  provider,
  label: id,
  status,
});

const sub = credential("sub", "claude-subscription");
const key = credential("key", "anthropic-key");
const router = credential("router", "openrouter-key");

/** Changes saved per provider, before the pages had one list. */
const older: ModelSettings = {
  added: [
    { provider: "claude-subscription", model: "claude-opus-5-6" },
    { provider: "openrouter-key", model: "z-ai/glm-5" },
  ],
  hidden: [{ provider: "anthropic-key", model: "claude-haiku-5-5" }],
  favorites: [{ provider: "openrouter-key", model: "z-ai/glm-5" }],
  defaults: [
    { provider: "claude-subscription", model: "claude-opus-5-5" },
    { provider: "claude-subscription", model: "claude-sonnet-5-5" },
    { provider: "openrouter-key", model: "anthropic/claude-sonnet-5.5" },
    { provider: "anthropic-key", model: "claude-opus-5-5" },
    { provider: "anthropic-key", model: "claude-sonnet-5-5" },
    { provider: "anthropic-key", model: "claude-haiku-5-5" },
    { provider: "claude-subscription", model: "claude-haiku-5-5" },
  ],
};

/** What the pickers save for Sonnet 5.5. */
const sonnetOn = (credentials: Parameters<typeof offersOf>[1]) =>
  offersOf(older, credentials)
    .filter((offer) => offer.key === "claude-sonnet-5-5")
    .map((offer) => offer.choice);

describe("the one model list", () => {
  it("shows a model once, favorites first, and keeps what was saved per provider", () => {
    const keys = modelList(older).map((item) => item.key);

    expect(keys[0]).toBe("glm-5");
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("claude-haiku-5-5");
    // Added for the subscription, so the key runs it too.
    expect(pickerModels(older, "anthropic-key")).toContain("claude-opus-5-6");
  });

  it("comes back the same from the settings it is saved as", () => {
    const list = modelList(older)
      .filter((item) => item.key !== "claude-sonnet-5-5")
      .toReversed();

    expect(modelList(withList(older, list))).toEqual(list);
    expect(modelList(withList(EMPTY_MODEL_SETTINGS, []))).toEqual([]);
  });

  it("keeps the owner's models, and what they removed, when the defaults move on", () => {
    const saved = withList(
      older,
      modelList(older).filter((item) => item.key !== "claude-haiku-5-5"),
    );

    const keys = (defaults: ModelSettings["defaults"]) =>
      modelList({
        ...withList({ ...saved, defaults }, modelList({ ...saved, defaults })),
        defaults,
      }).map((item) => item.key);

    const before = modelList(saved).map((item) => item.key);

    expect(keys([{ provider: "claude-subscription", model: "claude-opus-5-7" }])).toEqual([
      ...before,
      "claude-opus-5-7",
    ]);
    expect(keys(older.defaults)).toEqual(before);
  });

  it("offers a model on the plan first, then the key, then OpenRouter", () => {
    expect(sonnetOn([router, key, sub])).toEqual([
      { credentialId: "sub", model: "claude-sonnet-5-5" },
    ]);
    expect(sonnetOn([router, key, { ...sub, status: "failed" }])).toEqual([
      { credentialId: "key", model: "claude-sonnet-5-5" },
    ]);
    expect(sonnetOn([router])).toEqual([
      { credentialId: "router", model: "anthropic/claude-sonnet-5.5" },
    ]);
  });

  it("offers two accounts of one provider apart, and finds a saved choice", () => {
    const offers = offersOf(older, [sub, credential("work", "claude-subscription"), key]);
    const opus = offers.filter((offer) => offer.key === "claude-opus-5-5");

    expect(opus.map((offer) => offer.account)).toEqual(["sub", "work"]);
    expect(
      offerFor(offers, { credentialId: CredentialId.make("work"), model: "claude-opus-5-5" }),
    ).toBe(opus[1]);
    expect(offerFor(offers, { credentialId: key.id, model: "claude-opus-5-5" })).toBe(opus[0]);
  });
});
