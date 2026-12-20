import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

const THEME_KEY = "farstep.theme";

/** System follows the device; light and dark pin one scheme on this device. */
export const Theme = Schema.Literals(["system", "light", "dark"]);

export type Theme = typeof Theme.Type;

const decodeTheme = Schema.decodeUnknownOption(Theme);

/** The theme saved on this device. */
export const theme = (): Theme =>
  Option.getOrElse(
    decodeTheme(globalThis.localStorage.getItem(THEME_KEY)),
    () => "system" as const,
  );

/** Set `data-theme` on the root, which the design tokens read. */
export const applyTheme = (value: Theme) => {
  if (value === "system") delete document.documentElement.dataset["theme"];
  else document.documentElement.dataset["theme"] = value;
};

export const SetTheme = Command.make(
  "farstep/SetTheme",
  { args: { theme: Theme } },
  ({ theme: value }) =>
    Effect.sync(() => {
      globalThis.localStorage.setItem(THEME_KEY, value);
      applyTheme(value);
    }),
);

export const Push = Schema.Literals(["granted", "denied", "default", "unsupported"]);

export type Push = typeof Push.Type;

/** Notification permission on this device, or "unsupported". */
export const pushPermission = (): Push =>
  "Notification" in globalThis ? globalThis.Notification.permission : "unsupported";
