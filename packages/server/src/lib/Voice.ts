import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Voice input: what the owner said into the microphone, as text for the message box.
 * An OpenAI transcription model hears it, on the space's OpenRouter key. The chat
 * model is not part of this, so it works with every provider, also a subscription
 * that only its own CLI may use.
 */
export const HEAR_MODEL = "openai/gpt-transcribe";

/** The app records at most five minutes, about 1.2 MB; this leaves room for other clients. */
export const MAX_CLIP_BYTES = 4 * 1024 * 1024;

const URL = "https://openrouter.ai/api/v1/audio";

export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", {
  message: Schema.String,
}) {}

const EXTENSIONS: ReadonlyArray<readonly [string, string]> = [
  ["webm", "webm"],
  ["ogg", "ogg"],
  ["mp4", "mp4"],
  ["mpeg", "mp3"],
  ["wav", "wav"],
];

/** A file name whose extension tells the transcription model the format. */
export const clipName = (contentType: string) =>
  `speech.${EXTENSIONS.find(([part]) => contentType.includes(part))?.[1] ?? "webm"}`;

const Heard = Schema.Struct({ text: Schema.String });

const failure = (what: string, response: Response) =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: () => new VoiceError({ message: `${what} failed (${response.status})` }),
  }).pipe(
    Effect.flatMap((body) =>
      Effect.fail(
        new VoiceError({ message: `${what} failed (${response.status}): ${body.slice(0, 200)}` }),
      ),
    ),
  );

export const fromBase64 = (text: string) =>
  Effect.try({
    try: () => Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0),
    catch: () => new VoiceError({ message: "The clip is not valid base64." }),
  });

/** The words in one clip. Silence gives an empty text. */
export const hear = (key: string, audio: Uint8Array<ArrayBuffer>, contentType: string) =>
  Effect.gen(function* () {
    const form = new FormData();

    form.set("model", HEAR_MODEL);
    form.set("file", new Blob([audio], { type: contentType }), clipName(contentType));

    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${URL}/transcriptions`, {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          body: form,
        }),
      catch: (cause) => new VoiceError({ message: `Hearing failed: ${String(cause)}` }),
    });

    if (!response.ok) return yield* failure("Hearing", response);

    const json = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => new VoiceError({ message: "Hearing gave no answer." }),
    });

    const heard = yield* Schema.decodeUnknownEffect(Heard)(json).pipe(
      Effect.mapError(() => new VoiceError({ message: "Hearing gave no text." })),
    );

    return heard.text.trim();
  });
