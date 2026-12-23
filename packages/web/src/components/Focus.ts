import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";

// Use these in place of the `autofocus` attribute: a browser obeys it only once for a page, so a
// field that opens later does not get the cursor.

/** A field that comes up because the person asked for it is ready to type in. */
export const FocusField = Mount.make("FocusField", {}, (field: HTMLInputElement) =>
  Effect.sync(() => {
    field.focus();
    field.select();

    return Component.noop;
  }),
);

/** The same for a longer text: the cursor goes to its end, and nothing is selected. */
export const FocusText = Mount.make("FocusText", {}, (field: HTMLTextAreaElement) =>
  Effect.sync(() => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);

    return Component.noop;
  }),
);

/** The same for a whole file: the cursor goes to its start, so the file does not jump to its end. */
export const FocusStart = Mount.make("FocusStart", {}, (field: HTMLTextAreaElement) =>
  Effect.sync(() => {
    field.setSelectionRange(0, 0);
    field.focus();

    return Component.noop;
  }),
);
