import { MESSAGES_ABOVE, partStart, type Entry } from "@farstep/contract/Thread";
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

type Read<E, R> = (after: number, limit: number) => Effect.Effect<ReadonlyArray<Entry>, E, R>;

/** How many messages a page of older ones has. */
export const PAGE_OF_OLDER = 40;

/** How many entries are looked at to find where a part starts. */
const FAR = 400;

/** The number of an entry id; the first one for an id that is none. */
export const seqOf = (entryId: string) => {
  const seq = Number(entryId);

  return Number.isSafeInteger(seq) && seq > 0 ? seq : 1;
};

/** A part that starts at `from`, and whether there are older entries. */
export const startAt = <E, R>(read: Read<E, R>, from: number) =>
  Effect.map(read(0, 1), ([oldest]) => ({
    from,
    older: oldest !== undefined && Number(oldest.id) < from,
  }));

/** Where a part starts that has `above` messages down to the entry `place`. */
export const partFrom = <E, R>(
  read: Read<E, R>,
  place: number,
  { above = MESSAGES_ABOVE }: { readonly above?: number } = {},
) =>
  Effect.gen(function* () {
    const start = Math.max(0, place - FAR);
    const near = (yield* read(start, FAR)).filter(({ id }) => Number(id) <= place);
    const first = near[partStart(near, above)];

    return yield* startAt(read, first === undefined ? start + 1 : Number(first.id));
  });
