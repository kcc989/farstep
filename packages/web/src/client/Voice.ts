import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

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
