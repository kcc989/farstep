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

/** Light or dark when the owner picked one for the app; null follows the system. */
export const pickedTheme = () => {
  const picked = globalThis.document.documentElement.dataset["theme"];

  return picked === "dark" || picked === "light" ? picked : null;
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

export const Push = Schema.Literals(["granted", "denied", "default", "unsupported", "install"]);

export type Push = typeof Push.Type;

/** An iPad says that it is a Mac, but a Mac has no touch screen. */
const isAppleMobile = () =>
  /iPhone|iPad/.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

/**
 * Notification permission on this device, or "unsupported". "install": an iPhone has notifications
 * only for a web app on its Home Screen.
 */
export const pushPermission = (): Push => {
  if ("Notification" in globalThis) return globalThis.Notification.permission;

  return isAppleMobile() ? "install" : "unsupported";
};
