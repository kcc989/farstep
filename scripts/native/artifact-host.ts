import {
  ARTIFACT_SANDBOX,
  sandboxDocument,
  usesArtifactBridge,
} from "@farstep/contract/ArtifactPage";

/*
 * The page around an artifact in the Mac app's web view (native/mac/src/page.rs). It
 * stands where the web app stands: it frames the artifact in the same sandbox, and
 * passes messages between it and the app. native-gen.ts bundles it into the app.
 */

declare global {
  interface Window {
    readonly ipc: { readonly postMessage: (text: string) => void };
  }
}

const start = async () => {
  const page: { readonly html: string; readonly theme: "light" | "dark" } = await (
    await fetch("/page")
  ).json();

  const frame = document.createElement("iframe");

  frame.setAttribute("sandbox", ARTIFACT_SANDBOX);
  frame.setAttribute("title", "Page");
  frame.srcdoc = sandboxDocument(page.html, page.theme);

  // Only a page with the tight policy gets answers, as in the web app. Each page tells of its faults.
  const bridge = usesArtifactBridge(page.html);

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
      const messages: ReadonlyArray<unknown> = await (await fetch("/next")).json();

      // The frame's origin is opaque, so "*" is the only target that reaches it.
      for (const message of messages) frame.contentWindow?.postMessage(message, "*");
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};

void start();
