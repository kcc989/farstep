import { PUSH_PATH, PushKeyAnswer, type PushSubscriptionBody } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { endSubscription, pushWorker } from "./PushWorker.ts";
import { NoticeKind, notifies } from "./Reading.ts";
import * as Session from "./Session.ts";
import { pushPermission } from "./Theme.ts";

/**
 * Notifications while Farstep is closed: the browser's push service wakes `public/sw.js`, which
 * shows them. Where that is not possible, `Feeds.ts` shows them while the page is open.
 */

/** This page made sure that the server sends here, so the page itself shows nothing. */
let pushed = false;

export const isPushed = () => pushed;

const request = async (init: RequestInit = {}) => {
  const response = await fetch(`${Session.apiUrl()}${PUSH_PATH}`, {
    ...init,
    headers: Session.apiHeaders(),
  });

  if (!response.ok) throw new Error(`${PUSH_PATH}: ${response.status}`);

  return response;
};

const base64url = (bytes: ArrayBuffer | null) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes ?? new ArrayBuffer(0))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** The subscription of this browser for the server's key. Another person's key needs a new one. */
const subscribed = async (manager: PushManager, publicKey: string) => {
  const before = await manager.getSubscription();

  if (before !== null) {
    if (base64url(before.options.applicationServerKey) === publicKey) return before;

    await before.unsubscribe();
  }

  return manager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
};

const sync = async () => {
  const kinds = pushPermission() === "granted" ? NoticeKind.literals.filter(notifies) : [];

  if (kinds.length === 0) {
    pushed = false;

    return endSubscription();
  }

  const registration = await pushWorker();

  if (registration === null) return;

  const answer: unknown = await (await request()).json();
  const { publicKey } = Schema.decodeUnknownSync(PushKeyAnswer)(answer);
  const subscription = await subscribed(registration.pushManager, publicKey);

  const body: typeof PushSubscriptionBody.Type = {
    endpoint: subscription.endpoint,
    p256dh: base64url(subscription.getKey("p256dh")),
    auth: base64url(subscription.getKey("auth")),
    kinds,
  };

  await request({ method: "POST", body: JSON.stringify(body) });
  pushed = true;
};

/** One at a time, so that the last change of the setting is also the last that the server hears. */
let last = Promise.resolve();

/**
 * Tell the server what this device wants, after each start and each change of the setting. A browser
 * without push, or a server from before it, leaves the page's own notifications.
 */
export const syncPush = Effect.promise(() => {
  last = last.then(sync).catch(() => {
    pushed = false;
  });

  return last;
});

export const SyncPush = Command.make("farstep/SyncPush", {}, () => syncPush);
