import { Invalid } from "@farstep/contract/Errors";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";

/** The parts of the Web Speech API that dictation uses. */
interface Recognition extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
}

interface ResultEvent extends Event {
  readonly results: ArrayLike<ArrayLike<{ readonly transcript: string }>>;
}

interface ErrorEvent extends Event {
  readonly error: string;
}

type RecognitionClass = new () => Recognition;

interface SpeechWindow {
  SpeechRecognition?: RecognitionClass;
  webkitSpeechRecognition?: RecognitionClass;
}

const recognitionClass = (): RecognitionClass | undefined => {
  // SAFETY: both members are optional, so a browser without the Speech API reads as undefined.
  const speech = globalThis as SpeechWindow;

  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
};

/** True when this browser can dictate (Chrome, Edge, Safari). */
export const canDictate = () => recognitionClass() !== undefined;

export const DictationResult = Schema.Struct({
  text: Schema.String,
  error: Schema.NullOr(Schema.String),
});

const MESSAGES = new Map([
  ["not-allowed", "Allow the microphone to dictate."],
  ["no-speech", "No speech heard."],
  ["network", "Dictation needs a network connection."],
]);

/** Listen until the speaker pauses, then return what was said. */
export class Dictate extends Command.Service<Dictate>()("farstep/Dictate", {
  args: {},
  success: DictationResult,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.callback<typeof DictationResult.Type>((resume) => {
        const Recognizer = recognitionClass();

        if (Recognizer === undefined) {
          resume(Effect.succeed({ text: "", error: "This browser can't dictate." }));

          return Effect.void;
        }

        const recognition = new Recognizer();
        let text = "";
        let error: string | null = null;

        recognition.lang = globalThis.navigator.language;
        recognition.interimResults = false;
        recognition.continuous = false;

        recognition.addEventListener("result", (event) => {
          // SAFETY: the Speech API fires "result" only with a SpeechRecognitionEvent.
          const { results } = event as ResultEvent;

          text = Array.from(results, (result) => result[0]?.transcript ?? "").join(" ");
        });

        recognition.addEventListener("error", (event) => {
          // SAFETY: the Speech API fires "error" only with a SpeechRecognitionErrorEvent.
          const code = (event as ErrorEvent).error;

          error = MESSAGES.get(code) ?? `Dictation stopped: ${code}.`;
        });

        recognition.addEventListener("end", () =>
          resume(Effect.succeed({ text: text.trim(), error })),
        );

        recognition.start();

        return Effect.sync(() => recognition.stop());
      }),
    ),
  );
}

/* ---------- Voice input: record a clip, and a transcription model hears it ---------- */

interface Recording {
  readonly stream: MediaStream;
  readonly recorder: MediaRecorder;
  readonly chunks: Array<Blob>;
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly samples: Float32Array<ArrayBuffer>;
  readonly startedAt: number;
}

/** The one recording of this page. Module state: the meter draws from it between renders. */
let recording: Recording | null = null;

/** The formats a browser records in, best first. All are formats the model takes. */
const FORMATS = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];

/** Speech needs little: a long dictation stays a small upload. */
const BITS_PER_SECOND = 32_000;

/** A recording stops by itself after this long. */
export const LONGEST_SECONDS = 300;

/** Shorter than this is a slip of the finger, not speech. */
const SHORTEST_MS = 300;

/** True when this browser can record from a microphone (every current browser). */
export const canRecord = () =>
  "MediaRecorder" in globalThis &&
  "AudioContext" in globalThis &&
  "mediaDevices" in globalThis.navigator;

const REFUSALS = new Map([
  ["NotAllowedError", "Allow the microphone to use voice input."],
  ["NotFoundError", "No microphone found."],
  ["NotReadableError", "Another app holds the microphone."],
]);

const release = (held: Recording) => {
  for (const track of held.stream.getTracks()) track.stop();

  void held.context.close();
};

/** How loud the microphone is now, 0 to 1. Zero when nothing records. */
export const level = () => {
  if (recording === null) return 0;

  recording.analyser.getFloatTimeDomainData(recording.samples);

  let sum = 0;

  for (const sample of recording.samples) sum += sample * sample;

  // Speech sits near 0.05 to 0.2 RMS; the root spreads quiet speech over the meter.
  return Math.min(1, Math.sqrt(Math.sqrt(sum / recording.samples.length)) * 1.6);
};

/** True while the microphone records. */
export const isRecording = () => recording !== null;

/** Stop and throw away what was recorded. Safe when nothing records. */
export const discardRecording = () => {
  const held = recording;

  recording = null;

  if (held === null) return;

  if (held.recorder.state !== "inactive") held.recorder.stop();

  release(held);
};

export const RecordingStart = Schema.Struct({ error: Schema.NullOr(Schema.String) });

/** Ask for the microphone and start to record. */
export class StartRecording extends Command.Service<StartRecording>()("farstep/StartRecording", {
  args: {},
  success: RecordingStart,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.tryPromise({
        try: () =>
          globalThis.navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          }),
        catch: (cause) =>
          cause instanceof DOMException
            ? (REFUSALS.get(cause.name) ?? `The microphone did not start: ${cause.name}.`)
            : "The microphone did not start.",
      }).pipe(
        Effect.map((stream) => {
          discardRecording();

          const mimeType = FORMATS.find((format) => MediaRecorder.isTypeSupported(format));

          const recorder = new MediaRecorder(stream, {
            audioBitsPerSecond: BITS_PER_SECOND,
            ...(mimeType === undefined ? undefined : { mimeType }),
          });

          const context = new AudioContext();
          const analyser = context.createAnalyser();
          const chunks: Array<Blob> = [];

          analyser.fftSize = 1024;
          context.createMediaStreamSource(stream).connect(analyser);
          recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
          recorder.start(1000);

          recording = {
            stream,
            recorder,
            chunks,
            context,
            analyser,
            samples: new Float32Array(analyser.fftSize),
            startedAt: Date.now(),
          };

          return { error: null };
        }),
        Effect.catch((error) => Effect.succeed({ error })),
      ),
    ),
  );
}

/** Drop the recording: the person cancelled, or left the page. */
export const CancelRecording = Command.make("farstep/CancelRecording", { args: {} }, () =>
  Effect.sync(discardRecording),
);

const base64Of = (blob: Blob) =>
  Effect.callback<string>((resume) => {
    const reader = new FileReader();

    reader.addEventListener("load", () => {
      const url = String(reader.result);

      resume(Effect.succeed(url.slice(url.indexOf(",") + 1)));
    });
    reader.addEventListener("error", () => resume(Effect.succeed("")));
    reader.readAsDataURL(blob);
  });

/** The clip once the recorder has written its last piece. */
const finished = (held: Recording) =>
  Effect.callback<Blob>((resume) => {
    const done = () =>
      resume(Effect.succeed(new Blob(held.chunks, { type: held.recorder.mimeType })));

    if (held.recorder.state === "inactive") return done();

    held.recorder.addEventListener("stop", done, { once: true });
    held.recorder.stop();
  });

/** Stop recording and return what was said. Nothing recorded gives an empty text. */
export class FinishRecording extends Command.Service<FinishRecording>()("farstep/FinishRecording", {
  args: {},
  success: DictationResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return () =>
        Effect.gen(function* () {
          const held = recording;

          recording = null;

          if (held === null) return { text: "", error: null };

          const clip = yield* finished(held).pipe(
            Effect.ensuring(Effect.sync(() => release(held))),
          );

          if (Date.now() - held.startedAt < SHORTEST_MS || clip.size === 0)
            return { text: "", error: null };

          const heard = yield* client.TranscribeSpeech({
            audio: yield* base64Of(clip),
            // The model reads the container; the codec part is not needed.
            contentType: clip.type.split(";")[0] ?? "audio/webm",
          });

          return {
            text: heard.text,
            error: heard.text === "" ? "No speech heard." : null,
          };
        }).pipe(
          Effect.catchCause((cause) => {
            const error = Cause.squash(cause);

            return Effect.succeed({
              text: "",
              error:
                error instanceof Invalid ? error.message : "Your words could not be written out.",
            });
          }),
        );
    }),
  );
}
