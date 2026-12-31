import { shellCommand } from "@farstep/contract/Thread";
import type { Html } from "effect/ui/html";
import { markdownOf } from "./Words.ts";

const written = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  markdownOf(h, id, text).class("bubble prose");

/**
 * What a person wrote, as Markdown. The styles keep its line breaks, which Markdown would join.
 * A command (`!ls *.ts`) shows as it was typed.
 */
export const bubble = <Msg>(h: Html.H<Msg>, id: string, text: string) =>
  shellCommand(text) === null
    ? h.lazy(written<Msg>, id, text)
    : h.div.class("bubble").children(text);
