import type { SentComments } from "@farstep/contract/Thread";
import type { Html } from "effect/ui/html";
import { icon, type IconName } from "../ui/Icons.ts";
import type { Passage } from "../client/Passage.ts";
import { bubble } from "./Bubble.ts";
import { writtenWords } from "./Words.ts";

type Document = NonNullable<SentComments["document"]>;

/** Opens the document that the comments are on, at the passage of one of them. */
type Open<Msg> = (document: Document, passage: Passage | null) => Msg;

/** The end of a drag that selects words of a comment is no press on it. */
const isSelecting = () => globalThis.getSelection()?.isCollapsed === false;

const PLACES = {
  document: { glyph: "file", name: "Document" },
  change: { glyph: "codeBlock", name: "Code changes" },
  app: { glyph: "globe", name: "Running app" },
} as const satisfies Record<SentComments["on"], { glyph: IconName; name: string }>;

/** The comments that a person sent, on a card as the one of a page. Their own words have the color of a message. */
const card = <Msg>(
  h: Html.H<Msg>,
  id: string,
  { document, items, note, on }: SentComments,
  /** Null where a document cannot open. */
  open: Open<Msg> | null,
) => {
  const { glyph, name } = PLACES[on];

  const head = [
    h.span.class("artifact-card-tile").children(icon(h, glyph, 18)),
    h.span
      .class("artifact-card-text")
      .children(
        h.span.class("artifact-card-title").children(document?.title ?? name),
        h.span
          .class("artifact-card-sub")
          .children(items.length === 1 ? "1 comment" : `${items.length} comments`),
      ),
  ];

  return h.div.class("sent-comments").children(
    note === "" ? null : bubble(h, `${id}-note`, note),
    h.div.class("sent-comments-card").children(
      document === undefined || open === null
        ? h.div.class("sent-comments-head").children(head)
        : h.button
            .class("sent-comments-head")
            .attr("type", "button")
            .on("click", open(document, null))
            .children(...head, h.span.class("artifact-card-open").children("Open")),
      items.map((item, index) => {
        const { nth = 0, quote } = item;

        const pressed =
          document === undefined || open === null || quote === ""
            ? null
            : open(document, { quote, nth });

        const comment = h.article.key(String(index));

        return (
          pressed === null
            ? comment.class("sent-comment")
            : comment
                .class("sent-comment sent-comment-link")
                .on("click", () => (isSelecting() ? undefined : pressed))
        ).children(
          item.place === "" ? null : h.p.class("sent-comment-place").children(item.place),
          quote === ""
            ? null
            : pressed === null
              ? h.p
                  .class("sent-comment-quote", on === "change" && "sent-comment-code")
                  .attr("title", quote)
                  .children(quote)
              : // For the keyboard: its press goes up to the comment.
                h.button
                  .class("sent-comment-quote")
                  .attr("type", "button")
                  .attr("title", "Show in the document")
                  .children(quote),
          item.place === "" && item.quote === ""
            ? h.p.class("sent-comment-place").children("The whole document")
            : null,
          bubble(h, `${id}-${index}`, item.text),
          (item.replies ?? []).map((reply, at) =>
            reply.fromAgent
              ? h.div
                  .key(`reply-${at}`)
                  .class("sent-comment-answer")
                  .children(
                    h.span.class("doc-by").children("Agent"),
                    writtenWords(h, `${id}-${index}-${at}`, reply.text),
                  )
              : h.div
                  .key(`reply-${at}`)
                  .class("sent-comment-reply")
                  .children(bubble(h, `${id}-${index}-${at}`, reply.text)),
          ),
        );
      }),
    ),
  );
};

/** What a person sent: their words in a bubble, or the comments that the message is made of. */
export const said = <Msg>(
  h: Html.H<Msg>,
  id: string,
  { comments, text }: { readonly text: string; readonly comments?: SentComments | undefined },
  open: Open<Msg> | null,
) =>
  comments !== undefined
    ? card(h, id, comments, open)
    : text.trim() === ""
      ? null
      : bubble(h, id, text);
