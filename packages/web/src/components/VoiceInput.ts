import type { Credential } from "@farstep/contract/Credential";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CancelRecording,
  Dictate,
  FinishRecording,
  LONGEST_SECONDS,
  StartRecording,
  canDictate,
  canRecord,
  discardRecording,
  isRecording,
  level,
} from "../client/Voice.ts";
import { icon, spinner } from "../ui/Icons.ts";

/**
 * Voice input for a message box: the microphone button, and while it records a bar over
 * the box with a level meter, the time, Cancel and Done. What was said comes out as text
 * for the draft; the person reads it and sends it.
 *
 * With `cloud` a transcription model hears the clip (the space's OpenRouter credential).
 * Without, the browser's own dictation is used where it has one.
 */

const Message = UiSchema.TaggedEnum({
  ClickedMic: {},
  Started: { error: Schema.NullOr(Schema.String) },
  Ticked: {},
  ClickedDone: {},
  ClickedCancel: {},
  Heard: { text: Schema.String, error: Schema.NullOr(Schema.String) },
});

const Events = UiSchema.TaggedEnum({
  /** Words for the draft. */
  Heard: { text: Schema.String },
  /** Why there are none; null clears an older reason. */
  Failed: { reason: Schema.NullOr(Schema.String) },
});

type H = Html.H<typeof Message.Type>;

/** One bar of the meter and the gap after it, in CSS pixels. */
const BAR = 3;

const GAP = 2;

/** How often the meter takes a level: a bar stands for this much time. */
const SAMPLE_MS = 70;

/**
 * Draws the microphone level as bars that move left, newest at the right. It draws
 * from the recorder itself, frame by frame, so the page does not render for each bar.
 * When the bar goes away with the microphone still on (the person left the page),
 * the recording is dropped.
 */
const LevelMeter = Mount.make("LevelMeter", {}, (canvas: HTMLCanvasElement) =>
  Effect.gen(function* () {
    const levels: Array<number> = [];
    let last = 0;
    let frame = 0;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);

      if (!isRecording() || now - last < SAMPLE_MS) return;

      last = now;

      const scale = globalThis.devicePixelRatio;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const room = Math.floor(width / (BAR + GAP));

      levels.push(level());

      if (levels.length > room) levels.splice(0, levels.length - room);

      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);

      const pen = canvas.getContext("2d");

      if (pen === null) return;

      pen.scale(scale, scale);
      pen.fillStyle = getComputedStyle(canvas).color;

      levels.forEach((value, index) => {
        const tall = Math.max(BAR, value * height);
        const x = width - (levels.length - index) * (BAR + GAP);

        pen.beginPath();
        pen.roundRect(x, (height - tall) / 2, BAR, tall, BAR / 2);
        pen.fill();
      });
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        frame = requestAnimationFrame(draw);
      }),
      () =>
        Effect.sync(() => {
          cancelAnimationFrame(frame);
          discardRecording();
        }),
    );

    return yield* Effect.never;
  }),
);

/** Done takes the keyboard, so Enter ends the recording and Escape reaches the bar. */
const TakeFocus = Mount.make("TakeFocus", {}, (button: HTMLButtonElement) =>
  Effect.sync(() => {
    button.focus();

    return Component.noop;
  }),
);

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const recordingBar = (h: H, seconds: number, hearing: boolean) =>
  h.div
    .class("voice-bar", hearing && "voice-bar-hearing")
    .attr("role", "group")
    .attr("aria-label", "Voice input")
    .on("keydown", ({ key }) => (key === "Escape" ? Message.ClickedCancel() : undefined))
    .children(
      h.button
        .class("icon-button voice-cancel")
        .attr("type", "button")
        .attr("aria-label", "Cancel voice input")
        .attr("title", "Cancel (Esc)")
        .on("click", Message.ClickedCancel())
        .children(icon(h, "close", 16)),
      h.canvas.class("voice-meter").attr("aria-hidden", "true").onMount(LevelMeter()),
      h.span
        .class("voice-status")
        .attr("aria-live", "polite")
        .children(hearing ? "Writing your words" : clock(seconds)),
      hearing
        ? h.span.class("voice-wait").children(spinner(h, 16))
        : h.button
            .class("send-button voice-done")
            .attr("type", "button")
            .attr("aria-label", "Done, write my words")
            .attr("title", "Done (Enter)")
            .onMount(TakeFocus())
            .on("click", Message.ClickedDone())
            .children(icon(h, "check", 16, 2.4)),
    );

export const VoiceInputNoDeps = Html.component({
  name: "VoiceInput",
  props: Schema.Struct({
    /** A transcription model hears the clip; false uses the browser's dictation. */
    cloud: Schema.Boolean,
  }),
  model: Schema.Struct({
    state: Schema.Literals(["idle", "starting", "recording", "hearing"]),
    seconds: Schema.Number,
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ state: "idle" as const, seconds: 0 }),
  update: {
    ClickedMic: ($) => {
      if ($.model.state !== "idle") return $.model;

      const quiet = $.emit(Events.Failed({ reason: null }));

      return $.props.cloud && canRecord()
        ? quiet
            .evolve({ state: "starting" as const, seconds: 0 })
            .run(StartRecording.make({}).pipe(Command.map((result) => Message.Started(result))))
        : quiet.run(Dictate.make({}).pipe(Command.map((result) => Message.Heard(result))));
    },
    Started: ($, { error }) =>
      error === null
        ? $.evolve({ state: "recording" as const })
        : $.evolve({ state: "idle" as const }).emit(Events.Failed({ reason: error })),
    Ticked: ($) => {
      const seconds = $.model.seconds + 1;

      return seconds < LONGEST_SECONDS
        ? $.evolve({ seconds })
        : $.evolve({ seconds, state: "hearing" as const }).run(
            FinishRecording.make({}).pipe(Command.map((result) => Message.Heard(result))),
          );
    },
    ClickedDone: ($) =>
      $.model.state === "recording"
        ? $.evolve({ state: "hearing" as const }).run(
            FinishRecording.make({}).pipe(Command.map((result) => Message.Heard(result))),
          )
        : $.model,
    ClickedCancel: ($) =>
      $.evolve({ state: "idle" as const }).run(CancelRecording.make({}).pipe(Command.asNoop)),
    Heard: ($, { text, error }) => {
      // Cancelled while the model was writing: the words are not wanted any more.
      if ($.props.cloud && $.model.state !== "hearing") return $.model;

      const idle = $.evolve({ state: "idle" as const });
      const told = error === null ? idle : idle.emit(Events.Failed({ reason: error }));

      return text === "" ? told : told.emit(Events.Heard({ text }));
    },
  },
  subscriptions: ({ model }) => [
    model.state === "recording" &&
      Subscription.make(
        "voice-clock",
        Stream.tick("1 second").pipe(Stream.drop(1), Stream.as(Message.Ticked())),
      ),
  ],
  view: (h, model) => {
    const listening = h.isRunning(Dictate);
    const busy = model.state !== "idle" || listening;

    return h.span.class("voice-input").children(
      h.button
        .class("dictate-button", listening && "listening")
        .attr("type", "button")
        .attr("aria-label", busy ? "Listening" : "Voice input")
        .attr("title", busy ? "Listening" : "Voice input")
        .disabled(busy)
        .on("click", Message.ClickedMic())
        .children(icon(h, "mic", 16)),
      model.state === "recording" || model.state === "hearing"
        ? recordingBar(h, model.seconds, model.state === "hearing")
        : null,
    );
  },
});

export const VoiceInput = VoiceInputNoDeps.pipe(
  Component.provide([Dictate.layer, StartRecording.layer, FinishRecording.layer]),
);

/** True when the space has the credential a transcription model is reached with. */
export const hearsWith = (credentials: ReadonlyArray<Credential>) =>
  credentials.some((item) => item.provider === "openrouter-key" && item.status !== "failed");

/** True when a message box can offer voice input at all. */
export const hasVoiceInput = (cloud: boolean) => (cloud && canRecord()) || canDictate();

/** `text` added to the end of `draft`, as a new sentence. */
export const withHeard = (draft: string, text: string) =>
  text === "" ? draft : draft.trim() === "" ? text : `${draft.trimEnd()} ${text}`;
