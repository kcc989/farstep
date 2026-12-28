import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command } from "effect/ui";
import { AppRoute, isPlace } from "../routes.ts";

/** Which ways there is a place to go to. */
export const Trail = Schema.Struct({ back: Schema.Boolean, forward: Schema.Boolean });

export type Trail = typeof Trail.Type;

export const Way = Schema.Literals(["back", "forward"]);

export type Way = typeof Way.Type;

/** The browser's own history, so that its buttons and ours agree. An older browser cannot tell it. */
const known = () => "navigation" in globalThis;

const pathOf = (url: string | null | undefined) => {
  if (url === null || url === undefined) return null;

  const { hash, pathname, search } = new URL(url);

  return `${pathname}${search}${hash}`;
};

/**
 * The nearest entry that way which shows another place. A window that closed leaves the page under it
 * in the history a second time.
 */
const next = (way: Way) => {
  const { currentEntry } = globalThis.navigation;

  if (currentEntry === null) return undefined;

  const here = pathOf(currentEntry.url);
  const entries = globalThis.navigation.entries();

  const ahead =
    way === "back"
      ? entries.slice(0, currentEntry.index).toReversed()
      : entries.slice(currentEntry.index + 1);

  return ahead.find((entry) => {
    const path = pathOf(entry.url);

    return (
      path !== null &&
      path !== here &&
      Option.exists(AppRoute.parse(path), (route) => isPlace(route))
    );
  });
};

/** Null when the browser cannot tell: then it shows no arrows, and its own buttons still work. */
export const readTrail = (): Trail | null =>
  known() ? { back: next("back") !== undefined, forward: next("forward") !== undefined } : null;

/** The trail after each step in the history. */
export const trails: Stream.Stream<Trail | null> = Stream.suspend(() =>
  known()
    ? Stream.fromEventListener(globalThis.navigation, "currententrychange").pipe(
        Stream.map(readTrail),
      )
    : Stream.empty,
);

export const Travel = Command.make("farstep/Travel", { args: { way: Way } }, ({ way }) =>
  Effect.sync(() => {
    const entry = next(way);

    // The router hears of it as of a press on the browser's own button.
    if (entry !== undefined) globalThis.navigation.traverseTo(entry.key);
  }),
);
