import {
  EMPTY_MODEL_SETTINGS,
  modelList,
  type ModelSettings,
  withList,
} from "@farstep/contract/Credential";
import { describe, expect, it } from "vitest";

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

describe("the one model list", () => {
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
});
