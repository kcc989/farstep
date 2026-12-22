import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CarrySignIn, carryTarget } from "../client/SignIn.ts";
import { mark } from "../ui/Icons.ts";

const Message = UiSchema.TaggedEnum({
  ClickedContinue: {},
  Carried: { error: Schema.NullOr(Schema.String) },
});

/**
 * Carries the sign-in of this browser to another address of the deployment.
 * The sign-in page there links here. The person confirms the address, and the
 * server gives a code only for an address it trusts.
 */
export const SignInOnPage = Html.component({
  name: "SignInOn",
  props: Schema.Struct({}),
  model: Schema.Struct({
    to: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: ($) => $.set({ to: carryTarget(), error: null }),
    update: {
      ClickedContinue: ($) =>
        $.model.to === null
          ? $.model
          : $.evolve({ error: null }).run(
              CarrySignIn.make({ origin: $.model.to }).pipe(
                Command.map((error) => Message.Carried({ error })),
              ),
            ),
      Carried: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) =>
      h.div
        .class("gate")
        .children(
          h.div
            .class("gate-card form signin-card")
            .children(
              h.span.class("signin-mark").attr("aria-hidden", "true").children(mark(h, 44)),
              h.h1.children(
                model.to === null
                  ? "This link is not complete"
                  : `Sign in on ${new URL(model.to).host}?`,
              ),
              h.p
                .class("muted signin-center")
                .children(
                  model.to === null
                    ? "Go back to the sign-in page and try again."
                    : "You are signed in here. Continue to use the same account there.",
                ),
              model.error === null
                ? null
                : h.p.class("bad").attr("role", "alert").children(model.error),
              model.to === null
                ? null
                : h.button
                    .class("button button-primary signin-wide")
                    .attr("type", "button")
                    .disabled(h.isRunning(CarrySignIn))
                    .on("click", Message.ClickedContinue())
                    .children("Continue"),
              h.a.class("link-button signin-token-toggle").attr("href", "/").children("Stay here"),
            ),
        ),
  })
  .pipe(Component.provide([CarrySignIn.layer]));
