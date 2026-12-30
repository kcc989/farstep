/** The tab's icon with a blue dot on it: the same mark as `favicon.svg`. */
const WAITING = "/favicon-waiting.svg";
const PLAIN = "/favicon.svg";

/** What an installed app shows on its icon. Not every browser has it. */
const showOnApp = (count: number) => {
  if (!("setAppBadge" in navigator)) return;

  // A browser can refuse it, such as in a private window: then the icon stays plain.
  void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(
    () => undefined,
  );
};

/** Says outside the page how much needs the person: a dot on the tab, the number on the app. */
export const showWaiting = (count: number) => {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const href = count > 0 ? WAITING : PLAIN;

  // The same address again would make the browser read the icon again.
  if (link !== null && link.getAttribute("href") !== href) link.setAttribute("href", href);

  showOnApp(count);
};

/**
 * The number stays on the app's icon after its last page closed, and then nothing takes it away. A
 * page that is still open puts it back at its next look.
 */
export const clearOnClose = () => globalThis.addEventListener("pagehide", () => showOnApp(0));
