import { RESUMED_NOTICE } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";

/**
 * Why a workspace stopped under a thread, and how old the files are that it goes on from. Only a
 * stop that Farstep did not make itself is told like this: its own have words of their own.
 */

/** What is known of the end of the workspace that runs now. Kept in storage until the next start. */
export const Stop = Schema.Struct({
  /** Cloudflare asked it to stop, which it does before it moves a container to another machine. */
  moved: Schema.Boolean,
  /** What the platform said when it ended. */
  said: Schema.NullOr(Schema.String),
});

export type Stop = typeof Stop.Type;

/** A turn is saved this often while it runs. */
export const SAVE_EVERY_MS = 10 * 60 * 1000;

/** The same after Cloudflare asked the workspace to stop: it ends it 15 minutes later at most. */
const LAST_SAVES_MS = 2 * 60 * 1000;

/** Then the thread moves by itself, right after a save, so that nothing is lost. */
const MOVE_AFTER_MS = 12 * 60 * 1000;

/** What to do now for the files of a workspace that is at work. */
export const next = (at: {
  readonly now: number;
  /** When the last save was made or tried, or when the work began. */
  readonly savedAt: number;
  /** When Cloudflare asked the workspace to stop. */
  readonly stoppingAt: number | null;
}): "wait" | "save" | "move" => {
  if (at.stoppingAt === null) return at.now - at.savedAt >= SAVE_EVERY_MS ? "save" : "wait";

  if (at.now - at.stoppingAt >= MOVE_AFTER_MS) return "move";

  return at.savedAt < at.stoppingAt || at.now - at.savedAt >= LAST_SAVES_MS ? "save" : "wait";
};

export const whyText = (stop: Stop | null) => {
  if (stop?.moved === true) return "Cloudflare moved it to another machine.";

  const said = stop?.said?.replaceAll(/\s+/g, " ").trim() ?? "";

  return said === ""
    ? "Cloudflare stopped it and gave no reason."
    : `Cloudflare stopped it and said: "${said.slice(0, 200)}"`;
};

const minutesText = (ms: number) => {
  const minutes = Math.round(ms / 60_000);

  if (minutes < 1) return "less than a minute";

  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
};

/** The line in the chat when a turn goes on in a new workspace. `savedAt` null: it had no save. */
export const notice = (stop: Stop | null, savedAt: number | null, now: number) =>
  [
    RESUMED_NOTICE,
    whyText(stop),
    savedAt === null
      ? "There was no save to go on from, so files that were not pushed are gone."
      : `Its files were saved ${minutesText(now - savedAt)} before it went on.`,
  ].join(" ");

/** The save is of an older workspace image, and all work of the thread is pushed. */
export const NEW_IMAGE =
  "Farstep was updated, so this thread has a new workspace. Its pushed work is there. Other files, such as logs and builds, are not.";
