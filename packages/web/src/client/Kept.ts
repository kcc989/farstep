import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { KeyValueStore } from "effect/persistence";
import { QueryPersistence } from "effect/ui";
import * as Session from "./Session.ts";
import * as Transcripts from "./Transcripts.ts";

/** Drop what was kept for another server or token. */
const forgetOthers = (owner: string | null) => {
  for (const key of Session.keptKeys())
    if (owner === null || !key.includes(`${Session.KEPT}${owner}"`))
      globalThis.localStorage.removeItem(key);
};

/**
 * The last answers of the `persist` queries, kept in this browser so that a
 * reload shows them while they are fetched again. They belong to one server and
 * one token. A browser that is not signed in yet keeps nothing, so that whoever
 * signs in next never sees what someone else had.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const owner = Session.owner();

    forgetOthers(owner);
    yield* Effect.forkDetach(Transcripts.forgetOthers(owner));

    return owner === null
      ? Layer.empty
      : QueryPersistence.layerKvs({ prefix: `${Session.KEPT}${owner}`, maxAge: "30 days" }).pipe(
          Layer.provide(KeyValueStore.layerStorage(() => globalThis.localStorage)),
        );
  }),
);
