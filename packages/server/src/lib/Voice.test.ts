import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { clipName, fromBase64 } from "./Voice.ts";

test("the clip's file name tells the model the recording's format", () => {
  expect(clipName("audio/webm")).toBe("speech.webm");
  expect(clipName("audio/mp4")).toBe("speech.mp4");
  expect(clipName("audio/ogg;codecs=opus")).toBe("speech.ogg");
  expect(clipName("application/octet-stream")).toBe("speech.webm");
});

test("a clip that is not base64 is refused", async () => {
  expect([...(await Effect.runPromise(fromBase64("AQID")))]).toEqual([1, 2, 3]);
  expect((await Effect.runPromise(Effect.flip(fromBase64("not base64!")))).message).toBe(
    "The clip is not valid base64.",
  );
});
