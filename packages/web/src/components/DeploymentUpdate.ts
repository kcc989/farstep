import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Session from "../client/Session.ts";
import { icon } from "../ui/Icons.ts";

const Reload = Command.make("farstep/Reload", {}, () =>
  Effect.sync(() => globalThis.location.reload()),
);

const LineMessage = UiSchema.TaggedEnum({ GotNewVersion: {}, ClickedReload: {} });

/** The foot of the sidebar when this page is older than the server (docs/versions.md). */
export const UpdateLine = Html.component({
  name: "UpdateLine",
  model: Schema.Struct({ outdated: Schema.Boolean }),
  message: LineMessage,
}).make({
  init: () => ({ outdated: Session.isOutdated.now }),
  update: {
    GotNewVersion: ($) => $.evolve({ outdated: true }),
    ClickedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
  },
  subscriptions: () => [
    Subscription.make(
      "new-version",
      Stream.fromEventListener(globalThis, Session.NEW_VERSION).pipe(
        Stream.as(LineMessage.GotNewVersion()),
      ),
    ),
  ],
  view: (h, model) =>
    model.outdated
      ? h.div.class("side-update").children(
          h.button
            .class("side-row")
            .attr("type", "button")
            .attr("title", "Farstep was updated. This page still shows the older version.")
            .on("click", LineMessage.ClickedReload())
            .children(
              h.span.class("side-icon").children(icon(h, "reload", 18)),
              h.span.class("side-label").children("Reload to finish the update"),
            ),
        )
      : h.div,
});
