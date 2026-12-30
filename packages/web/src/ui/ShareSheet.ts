import type { ThreadShare } from "@farstep/contract/Thread";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { ago } from "./View.ts";
import { LayerFocus } from "../components/LayerFocus.ts";

const shareUrl = (share: ThreadShare) => `${globalThis.location.origin}/s/${share.token}`;

/** The share dialog: make, copy, move or turn off the read-only link of a thread. */
export const shareSheet = <Msg>(
  h: Html.H<Msg>,
  {
    copied,
    loading,
    share,
    title,
  }: {
    readonly title: string;
    readonly share: ThreadShare | null;
    readonly loading: boolean;
    readonly copied: boolean;
  },
  on: {
    readonly close: Msg;
    readonly make: Msg;
    readonly unshare: Msg;
    readonly copy: (url: string) => Msg;
  },
  /** What stands under the link: the export of the thread, where it is open. */
  below: View.Content<Msg, never> | null,
) =>
  h.div.class("sheet-layer").children(
    h.button.class("sheet-scrim").attr("aria-label", "Close").on("click", on.close),
    h.div
      .class("auth-sheet share-sheet")
      .onMount(LayerFocus())
      .attr("role", "dialog")
      .attr("aria-modal", "true")
      .attr("aria-labelledby", "share-sheet-title")
      .children(
        h.span.class("sheet-grip").attr("aria-hidden", "true"),
        h.h2.class("auth-sheet-title").attr("id", "share-sheet-title").children(title),
        h.p
          .class("auth-sheet-text")
          .children(
            "Anyone with the link can read the messages up to now, and the names of the tools used. Tool output, thinking and files stay private.",
          ),
        loading
          ? h.p.class("muted").children("Loading")
          : share === null
            ? h.button
                .class("button button-primary")
                .attr("type", "button")
                .on("click", on.make)
                .children("Create link")
            : h.div.class("share-link").children(
                h.input
                  .class("share-url")
                  .attr("readonly", "readonly")
                  .attr("aria-label", "Link")
                  .value(shareUrl(share)),
                h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .on("click", on.copy(shareUrl(share)))
                  .children(copied ? "Copied" : "Copy link"),
              ),
        share === null || loading
          ? null
          : h.div
              .class("share-meta")
              .children(
                h.span
                  .class("muted")
                  .children(
                    ago(share.sharedAt, Date.now()) === "now"
                      ? "Shows every message so far."
                      : `Shows messages up to ${ago(share.sharedAt, Date.now())} ago.`,
                  ),
                h.span.class("spacer"),
                h.button
                  .class("button-quiet")
                  .attr("type", "button")
                  .on("click", on.make)
                  .children("Update to now"),
                h.button
                  .class("button-quiet danger")
                  .attr("type", "button")
                  .on("click", on.unshare)
                  .children("Turn off link"),
              ),
        below,
      ),
  );
