import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";

/** A field that comes up because the person asked for it is ready to type in. */
export const FocusField = Mount.make("FocusField", {}, (field: HTMLInputElement) =>
  Effect.sync(() => {
    field.focus();
    field.select();

    return Component.noop;
  }),
);
