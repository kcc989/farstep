import type { SentComments } from "@farstep/contract/Thread";
import type { Html } from "effect/ui/html";
import { icon } from "../ui/Icons.ts";
import { bubble } from "./Bubble.ts";

type Document = NonNullable<SentComments["document"]>;

/** What the comments are on. A document has its title after this. */
const PLACES = {
  document: "",
  change: "the code changes",
  app: "the running app",
} satisfies Record<SentComments["on"], string>;

const headOf = ({ items, on }: SentComments) =>
  `${items.length === 1 ? "1 comment" : `${items.length} comments`} on ${PLACES[on]}`;

/** The comments that a person sent, one under the other in one message. */
const list = <Msg>(
  h: Html.H<Msg>,
  id: string,
  comments: SentComments,
  /** Opens the document that they are on; null where it cannot open. */
  open: ((document: Document) => Msg) | null,
) =>
  h.div.class("sent-comments").children(
    comments.note === "" ? null : bubble(h, `${id}-note`, comments.note),
    h.div.class("bubble sent-comments-box").children(
      h.div
        .class("sent-comments-head")
        .children(
          icon(h, "chat", 14),
          h.span
            .class("sent-comments-title")
            .children(
              headOf(comments),
              comments.document === undefined
                ? null
                : open === null
                  ? comments.document.title
                  : h.button
                      .class("sent-comments-open")
                      .attr("type", "button")
                      .attr("title", "Open the document")
                      .on("click", open(comments.document))
                      .children(comments.document.title),
            ),
        ),
      comments.items.map((item, index) =>
        h.article
          .key(String(index))
          .class("sent-comment")
          .children(
            item.place === "" ? null : h.p.class("sent-comment-place").children(item.place),
            item.quote === ""
              ? null
              : h.p
                  .class("sent-comment-quote", comments.on === "change" && "sent-comment-code")
                  .attr("title", item.quote)
                  .children(item.quote),
            item.place === "" && item.quote === ""
              ? h.p.class("sent-comment-place").children("The whole document")
              : null,
            h.p.class("sent-comment-text").children(item.text),
            (item.replies ?? []).map((reply, at) =>
              h.div
                .key(`reply-${at}`)
                .class("doc-reply")
                .children(
                  h.span.class("doc-by").children(reply.fromAgent ? "Agent" : "Reply"),
                  h.p.class("sent-comment-text").children(reply.text),
                ),
            ),
          ),
      ),
    ),
  );

/** What a person sent: their words in a bubble, or the comments that the message is made of. */
export const said = <Msg>(
  h: Html.H<Msg>,
  id: string,
  { comments, text }: { readonly text: string; readonly comments?: SentComments | undefined },
  open: ((document: Document) => Msg) | null,
) =>
  comments !== undefined
    ? list(h, id, comments, open)
    : text.trim() === ""
      ? null
      : bubble(h, id, text);
