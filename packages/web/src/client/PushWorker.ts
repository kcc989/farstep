/** The service worker (`public/sw.js`) that gets pushes, or null where the browser has none. */
export const pushWorker = async () =>
  "serviceWorker" in navigator && "PushManager" in globalThis
    ? ((await navigator.serviceWorker.getRegistration()) ?? null)
    : null;

/** The push service then says that this device is gone, and the server forgets it. */
export const endSubscription = async () => {
  const subscription = await (await pushWorker())?.pushManager.getSubscription();

  await subscription?.unsubscribe();
};
