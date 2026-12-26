import { shellCommand } from "@farstep/contract/Thread";
import { type Html, Markdown, MarkdownParser } from "effect/ui/html";
import { codeBlock } from "./Code.ts";
import { pictureLinks } from "./Picture.ts";

const written = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
    views: {
      ...pictureLinks(),
      CodeBlock: (inner, block, index) => codeBlock(inner, block, `${id}-${index}`),
    },
  }).class("bubble prose");

/**
 * What a person wrote, as Markdown. The styles keep its line breaks, which Markdown would join.
 * A command (`!ls *.ts`) shows as it was typed.
 */
export const bubble = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  shellCommand(text) === null
    ? h.lazy(written<Msg>, id, text)
    : h.div.class("bubble").children(text);
