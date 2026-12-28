import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

/** Where the person hid the comments: one document, or one change. Kept on this device. */
const keyOf = (place: string) => `farstep.comments-hidden.${place}`;

export const readHidden = (place: string) => {
  try {
    return globalThis.localStorage.getItem(keyOf(place)) !== null;
  } catch {
    return false;
  }
};

/** With no storage in this browser window, the choice lasts as long as the panel. */
export const KeepHidden = Command.make(
  "farstep/KeepHiddenComments",
  { args: { place: Schema.String, hidden: Schema.Boolean } },
  ({ place, hidden }) =>
    Effect.sync(() => {
      try {
        if (hidden) globalThis.localStorage.setItem(keyOf(place), "1");
        else globalThis.localStorage.removeItem(keyOf(place));
      } catch {
        // Nothing to keep it in.
      }
    }),
);
