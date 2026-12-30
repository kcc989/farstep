import type { InboxItem } from "@farstep/contract/Inbox";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Inbox from "./Inbox.ts";
import type * as Kv from "./Kv.ts";

/** What the `Owner` DO keeps of a person's inbox: what they put away, and what is over. */

type Store = Pick<Effect.Success<typeof Kv.make>, "get" | "list" | "put" | "remove">;

const LATER = "later:";

/** The last inbox that the person got, by item. */
const SEEN = "inbox-seen:";

/** The history, in the order of time. */
const ENDED = "inbox-ended:";

/** What the person did lately, by what it was about. */
const DEED = "inbox-deed:";

const endedKey = ({ endedAt, item }: Inbox.Ended) =>
  `${ENDED}${String(endedAt).padStart(15, "0")}:${item.id}`;

export const make = (kv: Store) => {
  /** What was in the inbox and is over, the newest first. */
  const inboxEnded = () =>
    kv.list(Inbox.Ended, ENDED).pipe(Effect.map((rows) => rows.map(([, one]) => one).toReversed()));

  return {
    inboxEnded,

    /** What this person did in the last day. */
    inboxDeeds: () =>
      kv.list(Inbox.Deed, DEED).pipe(Effect.map((rows) => rows.map(([, deed]) => deed))),

    /** What this person put away in the inbox. */
    inboxLater: () =>
      kv.list(Inbox.Later, LATER).pipe(Effect.map((rows) => rows.map(([, item]) => item))),

    setInboxLater: (item: Inbox.Later, on: boolean) =>
      Effect.gen(function* () {
        const now = Date.now();

        for (const [key, { until }] of yield* kv.list(Inbox.Later, LATER))
          if (until < now) yield* kv.remove(key);

        if (!on) return yield* kv.remove(`${LATER}${item.id}`);

        const seen = Option.getOrNull(yield* kv.get(Inbox.Seen, `${SEEN}${item.id}`));

        yield* kv.put(
          Inbox.Later,
          `${LATER}${item.id}`,
          seen === null ? item : { ...item, itemAt: seen.item.at },
        );
      }),

    /** The items that this person got now: what is missing since the last time is over. */
    sawInbox: (items: ReadonlyArray<InboxItem>) =>
      Effect.gen(function* () {
        const seen = new Map(yield* kv.list(Inbox.Seen, SEEN));
        const ended = yield* inboxEnded();
        const next = Inbox.follow([...seen.values()], ended, items, Date.now());
        const known = new Set(ended.map(endedKey));

        for (const one of next.ended) {
          // One that was there already.
          if (known.delete(endedKey(one))) continue;

          yield* kv.put(Inbox.Ended, endedKey(one), one);

          if (!Inbox.endsDismissal(one.item)) continue;

          const away = Option.getOrNull(yield* kv.get(Inbox.Later, `${LATER}${one.item.id}`));

          if (away !== null && away.dismissedAt !== undefined)
            yield* kv.remove(`${LATER}${one.item.id}`);
        }

        for (const key of known) yield* kv.remove(key);

        // Apps ask every few seconds, and most of the time nothing changed.
        for (const one of next.seen) {
          const key = `${SEEN}${one.item.id}`;

          if (!Equal.equals(seen.get(key), one)) yield* kv.put(Inbox.Seen, key, one);

          seen.delete(key);
        }

        for (const key of seen.keys()) yield* kv.remove(key);
      }),

    /** The person did something that ends an item of their inbox, there or in its thread. */
    actedOnInbox: (act: Inbox.Act) =>
      Effect.gen(function* () {
        const now = Date.now();
        const deeds = Inbox.deedsOf(act, now);

        if (deeds.length > 0)
          for (const [old, { at }] of yield* kv.list(Inbox.Deed, DEED))
            if (at < now - Inbox.KEEP_DEEDS_MS) yield* kv.remove(old);

        for (const deed of deeds)
          yield* kv.put(Inbox.Deed, `${DEED}${deed.kind}:${deed.about}`, deed);

        const key = `${SEEN}${act.id}`;
        const one = Option.getOrNull(yield* kv.get(Inbox.Seen, key));
        const how = one === null ? null : Inbox.howOf(one.item, act);

        if (one !== null && how !== null) return yield* kv.put(Inbox.Seen, key, { ...one, how });

        const last = Inbox.justEnded(yield* inboxEnded(), act, Date.now());

        if (last !== undefined)
          yield* kv.put(Inbox.Ended, endedKey(last), { ...last, how: Inbox.howOf(last.item, act) });
      }),
  };
};
