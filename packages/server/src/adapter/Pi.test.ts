import { describe, expect, it } from "vitest";
import { isAuthFailure, unansweredMessage, untilStopped } from "./Pi.ts";

describe("a run that ends without an answer", () => {
  it("reads a refused credential from the error text only", () => {
    expect(isAuthFailure(unansweredMessage("model_error", "401 Unauthorized"))).toBe(true);
    expect(isAuthFailure(unansweredMessage("model_error", "403 status code (no body)"))).toBe(true);
    expect(isAuthFailure(unansweredMessage("model_error", "429 rate limit reached"))).toBe(false);
    expect(isAuthFailure(unansweredMessage("model_error", "400 bad messages.403.x"))).toBe(false);
    expect(isAuthFailure(unansweredMessage("turn_limit", undefined))).toBe(false);
  });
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
