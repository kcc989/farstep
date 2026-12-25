import { describe, expect, it } from "vitest";
import {
  afterStop,
  compactedOf,
  isAuthFailure,
  thinkingOf,
  unansweredMessage,
  untilStopped,
} from "./Pi.ts";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

describe("a run that ends without an answer", () => {
  it("shows the provider's error text, not only that it failed", () => {
    expect(unansweredMessage("model_error", "429 rate limit reached")).toBe(
      "The model call failed: 429 rate limit reached",
    );
    expect(unansweredMessage("no_model", "gpt-0")).toContain("gpt-0");
    expect(unansweredMessage("model_error", { code: 500 })).toContain('{"code":500}');
  });

  it("reads a refused credential from the error text only", () => {
    expect(isAuthFailure(unansweredMessage("model_error", "401 Unauthorized"))).toBe(true);
    expect(isAuthFailure(unansweredMessage("model_error", "429 rate limit reached"))).toBe(false);
    expect(isAuthFailure(unansweredMessage("turn_limit", undefined))).toBe(false);
  });
});

describe("a compaction summary in the transcript", () => {
  it("tells the thread whether Pi compacted on its own", () => {
    expect(compactedOf({ kind: "pi.compaction", data: { reason: "threshold" } })).toMatchObject({
      auto: true,
    });
    expect(compactedOf({ kind: "pi.compaction", data: { reason: "overflow" } })).toMatchObject({
      auto: true,
    });
    expect(compactedOf({ kind: "pi.compaction", data: { reason: "manual" } })).toMatchObject({
      auto: false,
    });
  });

  it("leaves other entries to their messages", () => {
    expect(compactedOf({ kind: "pi.message", data: { reason: "threshold" } })).toBeNull();
  });
});

it("lets a model think when the chat names no effort", () => {
  const models = openrouterProvider().getModels();
  const thinks = models.find((model) => model.reasoning);

  expect(thinkingOf(thinks, null)).not.toBe("off");
  expect(
    thinkingOf(
      models.find((model) => !model.reasoning),
      null,
    ),
  ).toBe("off");
});

it("tells the model of a stopped answer, with its end and the new message last", () => {
  const long = `${"a".repeat(9000)}The end.`;
  const told = afterStop("Say ready.", long);

  expect(told).toContain("The person stopped your work");
  expect(told).toContain("The end.\n</stopped>");
  expect(told.length).toBeLessThan(6500);
  expect(told.endsWith("\n\nSay ready.")).toBe(true);
  // Stopped before a word was written.
  expect(afterStop("Say ready.", " ")).not.toContain("had written");
});

describe("a tool call that is stopped", () => {
  it("returns once its work is ended, though the work itself does not", async () => {
    const stop = new AbortController();
    const seen: Array<string> = [];

    const call = untilStopped(
      stop.signal,
      () => new Promise<string>(() => {}),
      async () => void seen.push("ended"),
    );

    stop.abort(new Error("stopped"));

    await expect(call).rejects.toThrow("stopped");
    expect(seen).toEqual(["ended"]);
  });

  it("starts nothing after the stop, and ends nothing that is over", async () => {
    const stop = new AbortController();
    const seen: Array<string> = [];

    const say = (word: string) => async () => void seen.push(word);

    await untilStopped(stop.signal, say("work"), say("ended"));
    stop.abort(new Error("stopped"));
    await expect(untilStopped(stop.signal, say("more"), say("ended"))).rejects.toThrow("stopped");

    expect(seen).toEqual(["work"]);
  });
});
