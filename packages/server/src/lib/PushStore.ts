import { Notification } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Crypto from "./Crypto.ts";
import type * as Kv from "./Kv.ts";
import * as WebPush from "./WebPush.ts";

/** A browser or phone of this person that gets notifications while Farstep is closed there. */
const PushDevice = Schema.Struct({
  endpoint: Schema.String,
  p256dh: Schema.String,
  auth: Schema.String,
  /** What it wants to hear of. A browser must show each push, so the choice is made here. */
  kinds: Schema.Array(Notification.fields.kind),
  /** The signed-in device it belongs to: without that sign-in it gets nothing more. */
  deviceId: Schema.String,
  at: Schema.Number,
});

export type PushDevice = typeof PushDevice.Type;

const KEEP_DEVICES = 20;

const KEY = "push-key";

const rowOf = (endpoint: string) =>
  Effect.map(Crypto.sha256Hex(endpoint), (hash) => `push:${hash}`);

/** The part of the Owner that knows where this person's notifications go. */
export const make = (
  kv: Pick<Effect.Success<typeof Kv.make>, "get" | "list" | "put" | "remove">,
  dataKey: () => Redacted.Redacted<string>,
) => {
  const saved = Effect.gen(function* () {
    const sealed = yield* kv.get(Schema.String, KEY);

    if (Option.isNone(sealed)) return null;

    const text = yield* Crypto.opened(dataKey(), sealed.value);

    return text === null
      ? null
      : Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(WebPush.PushKey))(text));
  });

  /** One key for this person's devices, made when the first one asks. */
  const key = Effect.gen(function* () {
    const before = yield* saved;

    if (before !== null) return before;

    const made = yield* Effect.promise(WebPush.newPushKey);
    const sealed = yield* Crypto.encrypt(dataKey(), JSON.stringify(made));

    // Another device can have asked meanwhile. Its key stays, or its subscription is useless.
    const meanwhile = yield* saved;

    if (meanwhile !== null) return meanwhile;

    yield* kv.put(Schema.String, KEY, sealed);

    return made;
  });

  const devices = kv.list(PushDevice, "push:");

  return {
    pushKey: () => Effect.map(key, ({ publicKey }) => publicKey),

    /** False when the address is not one of a push service. */
    savePush: (device: PushDevice) =>
      Effect.gen(function* () {
        if (!WebPush.isPushTarget(device)) return false;

        yield* kv.put(PushDevice, yield* rowOf(device.endpoint), device);

        const rows = (yield* devices).toSorted(([, a], [, b]) => b.at - a.at);

        for (const [row] of rows.slice(KEEP_DEVICES)) yield* kv.remove(row);

        return true;
      }),

    /** A device that was signed out, or all of them when the person left. */
    forgetPush: (deviceId: string | null) =>
      Effect.gen(function* () {
        for (const [row, device] of yield* devices)
          if (deviceId === null || device.deviceId === deviceId) yield* kv.remove(row);
      }),

    push: (notification: Notification) =>
      Effect.gen(function* () {
        const wanted = (yield* devices).filter(([, { kinds }]) =>
          kinds.includes(notification.kind),
        );

        if (wanted.length === 0) return;

        const signer = yield* key;

        yield* Effect.forEach(
          wanted,
          ([row, device]) =>
            WebPush.send(signer, device, notification).pipe(
              Effect.flatMap((end) => (end === "gone" ? kv.remove(row) : Effect.void)),
            ),
          { concurrency: 5, discard: true },
        );
      }),
  };
};
