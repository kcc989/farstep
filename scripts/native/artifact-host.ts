import {
  ARTIFACT_SANDBOX,
  SCREEN_SANDBOX,
  sandboxDocument,
  screenDocument,
  usesArtifactBridge,
} from "@farstep/contract/ArtifactPage";

/*
 * The page around an artifact in the Mac app's web view (native/mac/src/page.rs), or around a
 * screen of an extension (screen.rs). It stands where the web app stands: it frames the page in the
 * same sandbox, and passes messages between it and the app. native-gen.ts bundles it into the app.
 */

declare global {
  interface Window {
    readonly ipc: { readonly postMessage: (text: string) => void };
  }
}

interface Page {
  readonly html: string;
  readonly theme: "light" | "dark";
  /** Only for a screen: the addresses that it may load code from. */
  readonly sources?: ReadonlyArray<string>;
}

interface Answer {
  readonly farstep: 1;
  readonly id: number;
  /** Where the app keeps the bytes of a file that a screen asked for. */
  readonly bytes?: string;
  readonly value?: { readonly type?: string };
}

/** The frame's origin is opaque, so "*" is the only target that reaches it. */
const pass = async (frame: HTMLIFrameElement, message: Answer) => {
  if (message.bytes === undefined) {
    frame.contentWindow?.postMessage(message, "*");

    return;
  }

  const { farstep, id } = message;

  try {
    const kept = await fetch(message.bytes);

    if (!kept.ok) throw new Error(`${kept.status}`);

    const bytes = await kept.arrayBuffer();
    const value = { bytes, type: message.value?.type ?? "" };

    frame.contentWindow?.postMessage({ farstep, id, ok: true, value }, "*", [bytes]);
  } catch {
    const failed = { farstep, id, ok: false, message: "The file could not be read." };

    frame.contentWindow?.postMessage(failed, "*");
  }
};

const start = async () => {
  const page: Page = await (await fetch("/page")).json();
  const { sources } = page;

  const frame = document.createElement("iframe");

  frame.setAttribute("sandbox", sources === undefined ? ARTIFACT_SANDBOX : SCREEN_SANDBOX);
  frame.setAttribute("title", "Page");
  frame.srcdoc =
    sources === undefined
      ? sandboxDocument(page.html, page.theme)
      : screenDocument(page.html, sources, page.theme);

  // Only a page with the tight policy gets answers, as in the web app. Each page tells of its faults.
  const bridge = sources !== undefined || usesArtifactBridge(page.html);

  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.data?.farstep !== 1) return;

    // Each page tells of Esc. A file that did not load can be the reader's own network or ad filter.
    if (
      event.data.key === "Escape" ||
      (event.data.fault === undefined ? bridge : event.data.fault?.kind === "script")
    )
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app, not a window
      window.ipc.postMessage(JSON.stringify(event.data));
  });
  document.body.appendChild(frame);

  if (!bridge) return;

  // The data can have changed while this window was out of sight.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible")
      frame.contentWindow?.postMessage({ farstep: 1, event: "data" }, "*");
  });

  for (;;) {
    try {
      const messages: ReadonlyArray<Answer> = await (await fetch("/next")).json();

      // A large file does not hold up what comes after it.
      for (const message of messages) void pass(frame, message);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};

void start();
