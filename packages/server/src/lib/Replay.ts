import type { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** How many entries are read from storage at once. */
const PAGE = 500;

/** Every entry with an id above `after`, in order and page by page, however long the thread is. */
export const allAfter = <E, R>(
  read: (after: number, limit: number) => Effect.Effect<ReadonlyArray<Entry>, E, R>,
  after: number,
) =>
  Stream.paginate(after, (from) =>
    read(from, PAGE).pipe(
      Effect.map((page) => {
        const last = page.at(-1);

        return [
          page,
          last === undefined || page.length < PAGE ? Option.none() : Option.some(Number(last.id)),
        ] as const;
      }),
    ),
  );
