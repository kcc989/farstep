import { AccessLogin } from "@farstep/contract/User";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChangeAccessLogin } from "../client/SignIn.ts";
import { settingsRow, settingsSection } from "../ui/Settings.ts";

const Message = UiSchema.TaggedEnum({
  Loaded: { login: Schema.NullOr(AccessLogin) },
  Clicked: { method: Schema.Literals(["POST", "DELETE"]) },
  Changed: { login: Schema.NullOr(AccessLogin) },
});

/** In Settings > Account: sign in here with the login of Cloudflare Access. Not there without Access. */
export const AccessLoginSection = Html.component({
  name: "AccessLoginSection",
  model: Schema.Struct({ login: Schema.NullOr(AccessLogin), failed: Schema.Boolean }),
  message: Message,
})
  .make({
    init: ($) =>
      $.set({ login: null, failed: false }).run(
        ChangeAccessLogin.make({ method: "GET" }).pipe(
          Command.map((login) => Message.Loaded({ login })),
        ),
      ),
    update: {
      Loaded: ($, { login }) => $.evolve({ login }),
      Clicked: ($, { method }) =>
        $.evolve({ failed: false }).run(
          ChangeAccessLogin.make({ method }).pipe(
            Command.map((login) => Message.Changed({ login })),
          ),
        ),
      Changed: ($, { login }) =>
        login === null ? $.evolve({ failed: true }) : $.evolve({ login }),
    },
    view: (h, { login, failed }) => {
      const linked = login?.linked ?? null;
      const email = linked ?? login?.current ?? null;

      // Nothing to show, and no gap of a section.
      if (email === null) return h.div.class("update-none");

      return settingsSection(
        h,
        "Cloudflare",
        settingsRow(
          h,
          {
            label: "Continue with Cloudflare",
            sub:
              linked === null
                ? `Sign in on any phone or laptop with your Cloudflare Access login, ${email}.`
                : `On for ${email}. Anyone who can use this Cloudflare login can sign in as you.`,
          },
          h.button
            .class("button")
            .attr("type", "button")
            .disabled(h.isRunning(ChangeAccessLogin))
            .on("click", Message.Clicked({ method: linked === null ? "POST" : "DELETE" }))
            .children(linked === null ? "Turn on" : "Turn off"),
        ),
        failed
          ? h.p.class("st-note").attr("role", "alert").children("Could not save. Try again.")
          : null,
      );
    },
  })
  .pipe(Component.provide([ChangeAccessLogin.layer]));
