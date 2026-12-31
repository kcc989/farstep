import { NetworkSecret } from "@farstep/contract/Environment";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ThreadId } from "@farstep/contract/Ids";
import { hostsOf } from "@farstep/contract/Secrets";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command, Component, Mount, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AnswerMcpInput, GiveSecret } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { writtenWords } from "./Words.ts";
import {
  newSecret,
  secretDraft,
  SecretDraft,
  secretFields,
  secretOf,
  valueFields,
} from "../ui/SecretForm.ts";

/**
 * The prompt for a key that an agent asked for (`secret_request`). The key goes to the project's
 * environment with a call of its own, never as an answer in the chat, which agents read. So the
 * card has no field for other words either: a person could paste the key there.
 */

const WITHOUT = "Go on without it";

/** The caret is in the field for the key, so that a paste does not land in the message box. */
const FocusKey = Mount.make("FocusKey", {}, (form: HTMLFormElement) =>
  // On a chat that opens, the message box takes the focus first.
  Effect.map(Effect.sleep(50), () => {
    const at = globalThis.document.activeElement;
    const typing = at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement;

    if (!typing || (at.matches(".composer-input") && at.value.trim() === ""))
      form.querySelector<HTMLInputElement>("input[type=password]")?.focus({ preventScroll: true });

    return Component.noop;
  }),
);

const Message = UiSchema.TaggedEnum({
  Changed: { draft: SecretDraft },
  ToggledPlace: {},
  Submitted: {},
  WentOn: {},
  Saved: {},
  Failed: { error: Schema.String },
});

const wordsOf = (error: ApiError | UiRpc.UiRpcError) =>
  error instanceof Invalid ? error.message : "The key was not saved. Try again.";

export const SecretPrompt = Html.component({
  name: "SecretPrompt",
  props: Schema.Struct({
    threadId: Schema.String,
    inputId: Schema.String,
    /** The question, and under it what the key is for. */
    message: Schema.String,
    secret: NetworkSecret,
    done: Schema.Boolean,
    /** It was closed because the key is there. */
    hasKey: Schema.Boolean,
  }),
  model: Schema.Struct({
    draft: SecretDraft,
    /** Shows where the key goes, to change it. */
    place: Schema.Boolean,
    saving: Schema.Boolean,
    /** The answer that this card gave. */
    gave: Schema.NullOr(Schema.Literals(["key", "without"])),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: ($) => ({
      draft: secretDraft($.props.secret),
      place: false,
      saving: false,
      gave: null,
      error: null,
    }),
    update: {
      Changed: ($, { draft }) => $.evolve({ draft, error: null }),
      ToggledPlace: ($) => $.evolve({ place: (place) => !place }),
      Submitted: ($) => {
        if ($.model.saving) return $.model;

        const made = secretOf($.model.draft, null);

        if ("problem" in made) return $.evolve({ error: made.problem });

        return $.evolve({ saving: true, error: null }).run(
          GiveSecret.make({
            threadId: ThreadId.make($.props.threadId),
            inputId: $.props.inputId,
            ...made,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved(),
              onFailure: (error) => Message.Failed({ error: wordsOf(error) }),
            }),
          ),
        );
      },
      WentOn: ($) =>
        $.evolve({ gave: "without", error: null }).run(
          AnswerMcpInput.make({
            threadId: ThreadId.make($.props.threadId),
            inputId: $.props.inputId,
            answers: { answer: { action: "accept", content: { answer: WITHOUT } } },
          }).pipe(
            Command.match({
              onSuccess: () => Component.noop,
              onFailure: () => Message.Failed({ error: "Could not send the answer." }),
            }),
          ),
        ),
      // The page does not keep the key.
      Saved: ($) => $.evolve({ saving: false, gave: "key", draft: newSecret }),
      Failed: ($, { error }) => $.evolve({ saving: false, gave: null, error }),
    },
    view: (h, model) => {
      const { done, hasKey, message, secret } = h.props;
      const [question = "", ...reason] = message.split("\n\n");
      const { saving } = model;

      if (done || model.gave !== null) {
        const saved = model.gave === "key" || (model.gave === null && hasKey);

        return h.div
          .class("ask closed")
          .children(
            h.div
              .class("ask-question")
              .children(writtenWords(h, `${h.props.inputId}-asked`, question)),
            h.p
              .class("secret-ended")
              .children(
                saved ? icon(h, "check", 14, 2) : null,
                saved ? "The key is saved. The agent does not see it." : "No key was added here.",
              ),
          );
      }

      const changed = (draft: SecretDraft) => Message.Changed({ draft });

      return h.form
        .class("ask secret-prompt")
        .attr("aria-label", question)
        .attr("autocomplete", "off")
        .onMount(FocusKey())
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.div
            .class("ask-question")
            .children(writtenWords(h, `${h.props.inputId}-asked`, question)),
          reason.length === 0
            ? null
            : h.div
                .class("secret-reason")
                .children(writtenWords(h, `${h.props.inputId}-reason`, reason.join("\n\n"))),
          model.place
            ? secretFields(h, model.draft, changed, { named: false, stored: false })
            : valueFields(h, model.draft, changed, saving),
          h.div
            .class("secret-safe")
            .children(
              icon(h, "lock", 14),
              h.span.children(
                "Farstep stores the key encrypted and adds it to requests to ",
                model.place ? "these websites" : hostsOf(secret).join(" and "),
                " only. The agent never sees it.",
              ),
            ),
          model.error === null
            ? null
            : h.p.class("ask-error bad").attr("role", "alert").children(model.error),
          h.div.class("secret-actions-row").children(
            h.button
              .class("button button-quiet button-small")
              .attr("type", "button")
              .disabled(saving)
              .on("click", Message.ToggledPlace())
              .children(model.place ? "Show only the key" : "Change where it goes"),
            h.span.class("secret-space"),
            h.button
              .class("button button-quiet button-small")
              .attr("type", "button")
              .disabled(saving)
              .on("click", Message.WentOn())
              .children(WITHOUT),
            h.button
              .class("button button-primary button-small")
              .attr("type", "submit")
              .disabled(saving)
              .children(saving ? "Saving" : "Save key"),
          ),
        );
    },
  })
  .pipe(Component.provide([AnswerMcpInput.layer, GiveSecret.layer]));
