import * as Effect from "effect/Effect";

/**
 * The ids of what was sent and did not come back as taken, by what it was. The server can have
 * taken it, with only its answer lost: the next try has the same id, and the server takes an id
 * once. Kept over a reload, which is what people do on a bad connection.
 */
const tries = new Map<string, string>();

const PREFIX = "farstep.try.";

const inStorage = <A>(use: (storage: Storage) => A): A | null => {
  try {
    return use(globalThis.sessionStorage);
  } catch {
    return null;
  }
};

const idOf = (what: string) => {
  const id =
    tries.get(what) ??
    inStorage((storage) => storage.getItem(PREFIX + what)) ??
    crypto.randomUUID();

  tries.set(what, id);
  inStorage((storage) => storage.setItem(PREFIX + what, id));

  return id;
};

/** Sends `what` with an id that stays the same until the server says that it has it. */
export const sendOnce = <A, E, R>(
  what: string,
  send: (requestId: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    return send(idOf(what)).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          tries.delete(what);
          inStorage((storage) => storage.removeItem(PREFIX + what));
        }),
      ),
    );
  });
