import type { InboxChange } from "@farstep/contract/Inbox";
import type { Html } from "effect/ui/html";
import { icon } from "./Icons.ts";
import { prNumber } from "./View.ts";

/** The open change of a thread: its pull request, its size and what stands in its way. */
export const changeLine = <Msg>(h: Html.H<Msg>, change: InboxChange) =>
  h.div.class("change-line").children(
    change.url === null
      ? change.number === undefined
        ? h.span.children(change.count === 1 ? "Change request" : `${change.count} changes`)
        : h.span.class("change-pull").children(icon(h, "pullRequest", 14, 2), `#${change.number}`)
      : h.a
          .class("change-pull")
          .attr("href", change.url)
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .children(icon(h, "pullRequest", 14, 2), `#${prNumber(change.url)}`),
    // A pull request from before Farstep counted its lines has none.
    change.insertions + change.deletions === 0
      ? null
      : h.span.children(
          h.span.class("change-add").children(`+${change.insertions}`),
          " ",
          h.span.class("change-del").children(`−${change.deletions}`),
        ),
    change.status === ""
      ? null
      : h.span.class("change-status", change.tone).children(change.status),
  );
