// Installable app shell. All data is live from the server, so the worker only
// keeps the shell for offline starts; API calls always go to the network.
const SHELL = "farstep-shell-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(["/"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SHELL).map((key) => caches.delete(key))),
      ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/")));
  }
});

/* A notification while Farstep is closed. The server sends it (server/src/lib/WebPush.ts). */

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

// Safari ends the subscription of a site that gets a push and shows nothing.
const mustShow = /AppleWebKit/.test(navigator.userAgent) && !/Chrom/.test(navigator.userAgent);

const show = async ({ id, title, body, path }) => {
  const open = await windows();

  // The person is in Farstep now and sees the thread there.
  if (!mustShow && open.some((page) => page.focused)) return;

  await self.registration.showNotification(title, {
    body,
    tag: id,
    icon: "/apple-touch-icon.png",
    data: { path },
  });
};

const visit = async (path) => {
  const url = new URL(path, self.location.origin).href;
  const open = await windows();
  const page = open.find((item) => item.url === url) ?? open[0];

  if (page === undefined) {
    await self.clients.openWindow(url);

    return;
  }

  // A click may bring a page to the front only at once, so first this.
  await page.focus();

  // A page that this worker does not serve yet cannot be sent elsewhere.
  if (page.url !== url) await page.navigate(url).catch(() => self.clients.openWindow(url));
};

self.addEventListener("push", (event) => {
  if (event.data !== null) event.waitUntil(show(event.data.json()));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(visit(event.notification.data?.path ?? "/"));
});
