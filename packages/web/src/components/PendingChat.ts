import { fallbackChatTitle } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import type { Html } from "effect/ui/html";
import { StagedFile } from "../client/Attachments.ts";
import { AppRoute } from "../routes.ts";
import { Ticking } from "../client/Ticking.ts";
import { icon, workingDots } from "../ui/Icons.ts";
import { stagedFiles } from "./Attachments.ts";
import { bubble } from "./Bubble.ts";

/** A chat's first message, shown while the server makes the chat and takes the message. */
export const PendingMessage = Schema.Struct({
  text: Schema.String,
  files: Schema.Array(StagedFile),
  requestId: Schema.optional(Schema.String),
});

export type PendingMessage = typeof PendingMessage.Type;

/** A conversation's title until the server writes a better one. */
export const chatTitle = fallbackChatTitle;

/** The pending message as a transcript block, the same markup as a sent one. */
export const pendingBlock = <M>(h: Html.H<M>, pending: PendingMessage) =>
  h.div
    .key("pending")
    .class("block", "block-user", "block-pending")
    .children(
      h.div
        .class("msg-user-body")
        .children(
          stagedFiles(h, "", pending.files),
          pending.text.trim() === "" ? null : bubble(h, "pending", pending.text),
        ),
    );

/** How long the turn has run. Hidden from screen readers, which would read it out each second. */
export const workingTime = <M>(h: Html.H<M>, since: number, usualMs?: number) =>
  h.span
    .key(`${since}-${usualMs ?? ""}`)
    .class("working-time")
    .attr("aria-hidden", "true")
    .attr("data-since", String(since))
    .attr("data-usual", usualMs === undefined ? "" : String(usualMs))
    .onMount(Ticking());

/**
 * What the agent does now, and how long it has worked. `since` is when the turn started.
 */
export const activityLine = <M>(
  h: Html.H<M>,
  text: string,
  since: number | null = null,
  /** How long this step took before: the line then says when it will end. */
  usualMs?: number,
) =>
  h.div
    .key("activity")
    .class("block")
    .attr("aria-live", "polite")
    .children(
      h.div
        .class("working-line")
        .children(
          workingDots(h),
          h.span.class("shimmer").children(text),
          since === null ? null : workingTime(h, since, usualMs),
        ),
    );

/**
 * A new chat's page before its thread can be shown: the header, the message,
 * and a still composer. Same layout as the thread, so nothing moves when it loads.
 */
export const pendingThread = <M>(
  h: Html.H<M>,
  pending: PendingMessage,
  failure: { readonly reason: string; readonly retry: M } | null,
) =>
  h.section.class("thread").children(
    h.header.class("thread-head").children(
      h.a
        .class("icon-button thread-back")
        .attr("href", AppRoute.Home.href())
        .attr("aria-label", "New chat")
        .children(icon(h, "back", 18)),
      h.div
        .class("thread-title-block")
        .children(
          h.h1
            .class("thread-title")
            .children(
              chatTitle(pending.text === "" ? (pending.files[0]?.name ?? "") : pending.text),
            ),
          h.span.class("thread-mobile-sub").children("Chat"),
        ),
      h.span.class("spacer"),
    ),
    h.div.class("thread-body").children(
      h.div.class("thread-main").children(
        h.div
          .class("thread-scroll")
          .children(
            h.div
              .class("transcript")
              .children(
                pendingBlock(h, pending),
                failure === null
                  ? activityLine(h, "Thinking")
                  : h.div
                      .class("block")
                      .children(
                        h.div
                          .class("notice pending-failed")
                          .attr("role", "alert")
                          .children(
                            failure.reason,
                            " ",
                            h.button
                              .class("button-quiet")
                              .attr("type", "button")
                              .on("click", failure.retry)
                              .children("Try again"),
                          ),
                      ),
              ),
          ),
        h.div.class("composer-dock").children(
          h.div.class("composer-floor").children(
            h.div.class("composer").children(
              h.div.class("composer-row").children(
                h.span
                  .class("icon-button composer-attach")
                  .attr("aria-hidden", "true")
                  .children(icon(h, "plus", 17)),
                h.textarea
                  .class("composer-input")
                  .attr("rows", "1")
                  .attr("placeholder", "Reply")
                  .attr("aria-label", "Reply to this thread")
                  .disabled(true),
                h.button
                  .class("send-button")
                  .attr("type", "button")
                  .attr("aria-label", "Send")
                  .disabled(true)
                  .children(icon(h, "arrowUp", 16, 2.4)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
