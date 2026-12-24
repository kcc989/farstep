import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Mount } from "effect/ui";

/**
 * A browser sends `dragover` a few times a second while a drag is over the window, also when the
 * pointer rests. No event says for sure that the drag left, so silence for this long says it.
 */
const SILENCE = 700;

/**
 * Whether files from another app are dragged over the window: the message box then shows where
 * they go, before the pointer is there. A drop beside every target does nothing, where the
 * browser would leave the app and open the file.
 */
export const FilesNear = Mount.makeStream("FilesNear", {}, () =>
  Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const stop = new AbortController();
        let near = false;
        let silence: ReturnType<typeof setTimeout> | undefined;

        const say = (now: boolean) => {
          if (near !== now) Queue.offerUnsafe(queue, now);

          near = now;
        };

        const over = (event: DragEvent) => {
          if (event.dataTransfer?.types.includes("Files") !== true) return;

          if (!event.defaultPrevented) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "none";
          }

          clearTimeout(silence);
          silence = setTimeout(() => say(false), SILENCE);
          say(true);
        };

        const end = () => {
          clearTimeout(silence);
          say(false);
        };

        const { signal } = stop;

        window.addEventListener("dragover", over, { signal });
        window.addEventListener("drop", end, { signal });

        return () => {
          clearTimeout(silence);
          stop.abort();
        };
      }),
      (release) => Effect.sync(release),
    ),
  ),
);
