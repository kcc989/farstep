import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { Html, type Markdown } from "effect/ui/html";
import { codePieces } from "../ui/Code.ts";
import { icon } from "../ui/Icons.ts";

/** How long "Copied" shows before the copy icon comes back. */
const COPIED_MS = 1500;

/** Copies text, then waits: its message comes when the "Copied" mark must go. */
export const CopyForAMoment = Command.make(
  "farstep/CopyForAMoment",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(
      Effect.ignore,
      Effect.andThen(Effect.sleep(COPIED_MS)),
    ),
);

const CopyMessage = UiSchema.TaggedEnum({ Clicked: {}, Passed: {} });

/** The copy button in the corner of a code block. */
const CopyCode = Html.component({
  name: "CopyCode",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({ copied: Schema.Boolean }),
  message: CopyMessage,
}).make({
  init: () => ({ copied: false }),
  update: {
    Clicked: ($) =>
      $.evolve({ copied: true }).run(
        CopyForAMoment.make({ text: $.props.text }).pipe(Command.map(() => CopyMessage.Passed())),
      ),
    Passed: ($) => $.evolve({ copied: false }),
  },
  view: (h, model) =>
    h.button
      .class("code-copy")
      .attr("type", "button")
      .attr("aria-label", model.copied ? "Copied" : "Copy code")
      .attr("title", model.copied ? "Copied" : "Copy code")
      .on("click", CopyMessage.Clicked())
      .children(icon(h, model.copied ? "check" : "copy", 15)),
});

/** Code as colored spans. */
export const codeSpans = <Msg>(h: Html.H<Msg>, code: string, language: string | null) =>
  codePieces(code, language).map((piece, index) =>
    piece.kind === "plain"
      ? piece.text
      : h.span.key(String(index)).class(`code-${piece.kind}`).children(piece.text),
  );

/** A code block in an answer: colored, with a copy button. */
export const codeBlock = <Msg>(h: Html.H<Msg>, block: Markdown.CodeBlock, id: string) =>
  h.div
    .class("code-block")
    .children(
      h.pre.children(h.code.children(codeSpans(h, block.value, Option.getOrNull(block.language)))),
      CopyCode(h, { key: `copy-${id}`, props: { text: block.value } }),
    );
