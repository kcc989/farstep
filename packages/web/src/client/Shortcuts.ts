import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** App-wide keyboard shortcuts, as streams. ⌘K or Ctrl+K opens search. */
export class Shortcuts extends Context.Service<
  Shortcuts,
  { readonly search: Stream.Stream<void> }
>()("farstep/Shortcuts") {
  static readonly layer = Layer.succeed(Shortcuts, {
    search: Stream.fromEventListener<KeyboardEvent>(document, "keydown").pipe(
      Stream.filter((event) => (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k"),
      Stream.tap((event) => Effect.sync(() => event.preventDefault())),
      Stream.as(undefined),
    ),
  });
}
