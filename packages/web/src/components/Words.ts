import { type Html, Markdown, MarkdownParser } from "effect/ui/html";
import { codeBlock } from "./Code.ts";
import { pictureLinks } from "./Picture.ts";

/** Markdown with code to copy. `id` is its own on the whole page. */
export const markdownOf = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
    views: {
      ...pictureLinks(),
      CodeBlock: (inner, block, index) => codeBlock(inner, block, `${id}-${index}`),
    },
  });

const view = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  markdownOf(h, id, text).class("prose words");

/**
 * What an agent or a person wrote, on a card: Markdown in the size and color of the card, with the
 * line breaks that were written. Wrap it to give it a place or a look of its own.
 */
export const writtenWords = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  h.lazy(view<Msg>, id, text);

/** A comment, the title of a link, a word after the language of code, or an address of no website. */
const HIDDEN =
  /<!--|^\s*(?:```|~~~)[^\s`]*[ \t]+\S|\]\(\s*(?!https?:\/\/|mailto:)|\]\([^)\s]*\s+[^)\s]/m;

/** Whether Markdown would not show a part of the text. */
export const hidesWords = (text: string) => HIDDEN.test(text);

/**
 * The same for a message that the person says yes to before it goes out. Where Markdown would not
 * show a part of it, the text shows as it was written.
 */
export const wordsToAllow = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  hidesWords(text) ? h.div.class("words").children(text) : writtenWords(h, id, text);
