import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Detail,
  detail,
  detailLabel,
  SaveDetail,
  SaveSuggests,
  suggests,
} from "../client/Reading.ts";
import { AskNotifications } from "../client/Feeds.ts";
import * as Session from "../client/Session.ts";
import { connectLink } from "../client/MacApp.ts";
import { Push, pushPermission, SetTheme, Theme, theme } from "../client/Theme.ts";

const Message = UiSchema.TaggedEnum({
  PickedTheme: { theme: Theme },
  PickedDetail: { detail: Detail },
  ToggledSuggests: {},
  ClickedPush: {},
  AskedPush: {},
  ToggledToken: {},
  ChangedApiUrl: { value: Schema.String },
  SubmittedApiUrl: {},
  ChangedAccessId: { value: Schema.String },
  ChangedAccessSecret: { value: Schema.String },
  SubmittedAccess: {},
  ClickedSignOut: {},
});

const themeLabel: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };

const pushLabel: Record<Push, string> = {
  granted: "On for this device",
  denied: "Blocked in the browser settings",
  default: "Off",
  unsupported: "This browser cannot show notifications",
};

export const DevicePage = Html.component({
  name: "DevicePage",
  model: Schema.Struct({
    theme: Theme,
    detail: Detail,
    suggests: Schema.Boolean,
    push: Push,
    showToken: Schema.Boolean,
    apiUrl: Schema.String,
    accessId: Schema.String,
    accessSecret: Schema.String,
  }),
  message: Message,
}).make({
  init: () => ({
    theme: theme(),
    detail: detail(),
    suggests: suggests(),
    push: pushPermission(),
    showToken: false,
    apiUrl: Session.apiUrl(),
    accessId: Session.accessClientId(),
    accessSecret: "",
  }),
  update: {
    PickedTheme: ($, { theme: value }) =>
      $.evolve({ theme: value }).run(SetTheme.make({ theme: value }).pipe(Command.asNoop)),
    PickedDetail: ($, { detail: value }) =>
      $.evolve({ detail: value }).run(SaveDetail.make({ detail: value }).pipe(Command.asNoop)),
    ToggledSuggests: ($) =>
      $.evolve({ suggests: (on) => !on }).run(
        SaveSuggests.make({ on: !$.model.suggests }).pipe(Command.asNoop),
      ),
    ClickedPush: ($) => $.run(AskNotifications.make().pipe(Command.map(() => Message.AskedPush()))),
    AskedPush: ($) => $.evolve({ push: pushPermission() }),
    ToggledToken: ($) => $.evolve({ showToken: (value) => !value }),
    ChangedApiUrl: ($, { value }) => $.evolve({ apiUrl: value }),
    SubmittedApiUrl: ($) =>
      $.run(Session.SaveApiUrl.make({ url: $.model.apiUrl }).pipe(Command.asNoop)),
    ChangedAccessId: ($, { value }) => $.evolve({ accessId: value }),
    ChangedAccessSecret: ($, { value }) => $.evolve({ accessSecret: value }),
    SubmittedAccess: ($) =>
      $.run(
        Session.SaveAccessToken.make({
          id: $.model.accessId,
          secret: $.model.accessSecret,
        }).pipe(Command.asNoop),
      ),
    ClickedSignOut: ($) => $.run(Session.SignOut.make().pipe(Command.asNoop)),
  },
  view: (h, model) =>
    h.section.class("page settings-page").children(
      h.div
        .class("page-head")
        .children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("This device"),
              h.p
                .class("page-sub")
                .children(
                  "How Farstep looks and reaches you here. Nothing on this page leaves the device.",
                ),
            ),
        ),

      h.div.class("setting").children(
        h.div
          .class("setting-head")
          .children(
            h.div.children(
              h.h2.class("setting-title").children("Appearance"),
              h.p.class("setting-sub").children("System follows the device setting."),
            ),
          ),
        h.div
          .class("segmented")
          .attr("role", "radiogroup")
          .attr("aria-label", "Theme")
          .children(
            Theme.literals.map((value) =>
              h.button
                .key(value)
                .class("segment", model.theme === value && "selected")
                .attr("role", "radio")
                .attr("aria-checked", model.theme === value ? "true" : "false")
                .on("click", Message.PickedTheme({ theme: value }))
                .children(themeLabel[value]),
            ),
          ),
      ),

      h.div.class("setting").children(
        h.div
          .class("setting-head")
          .children(
            h.div.children(
              h.h2.class("setting-title").children("Chats"),
              h.p
                .class("setting-sub")
                .children(
                  "How much of the agent's work shows. A small model on your own key can suggest your next message.",
                ),
            ),
          ),
        h.div
          .class("segmented")
          .attr("role", "radiogroup")
          .attr("aria-label", "Detail")
          .children(
            Detail.literals.map((value) =>
              h.button
                .key(value)
                .class("segment", model.detail === value && "selected")
                .attr("role", "radio")
                .attr("aria-checked", model.detail === value ? "true" : "false")
                .on("click", Message.PickedDetail({ detail: value }))
                .children(detailLabel[value]),
            ),
          ),
        h.div.class("setting-row").children(
          h.span.class("setting-row-label").children("Suggest the next message"),
          h.span.class("setting-row-meta").children(model.suggests ? "On" : "Off"),
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", Message.ToggledSuggests())
            .children(model.suggests ? "Turn off" : "Turn on"),
        ),
      ),

      h.div
        .class("setting")
        .children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Notifications"),
                h.p
                  .class("setting-sub")
                  .children("You hear about threads that wait on you or are ready for review."),
              ),
            ),
          h.div
            .class("setting-row")
            .children(
              h.span.class("setting-row-label").children("Push to this device"),
              h.span.class("setting-row-meta").children(pushLabel[model.push]),
              model.push === "default"
                ? h.button.class("button").on("click", Message.ClickedPush()).children("Turn on")
                : null,
            ),
        ),

      h.div.class("setting").children(
        h.div
          .class("setting-head")
          .children(
            h.div.children(
              h.h2.class("setting-title").children("Device token"),
              h.p
                .class("setting-sub")
                .children(
                  "This browser's sign-in. Keep it private. For another device, sign in there, or make a token in Profile and sign-in.",
                ),
            ),
          ),
        h.div.class("token-row").children(
          h.code
            .class("token")
            .children(model.showToken ? (Session.token() ?? "") : "••••••••••••••••••••"),
          h.button
            .class("button")
            .on("click", Message.ToggledToken())
            .children(model.showToken ? "Hide" : "Show"),
        ),
      ),

      h.div
        .class("setting")
        .children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Mac app"),
                h.p
                  .class("setting-sub")
                  .children(
                    "Signed and notarized, for macOS 13 or later. After you install it, Open in Mac app fills in this server and signs it in as you.",
                  ),
              ),
            ),
          h.div
            .class("button-row")
            .children(
              h.a.class("button").attr("href", "/mac-download").children("Download for Mac"),
              h.a.class("button").attr("href", connectLink()).children("Open in Mac app"),
            ),
        ),

      h.div.class("setting").children(
        h.div
          .class("setting-head")
          .children(
            h.div.children(
              h.h2.class("setting-title").children("Server"),
              h.p
                .class("setting-sub")
                .children("Desktop and mobile apps point here. Saving reloads the app."),
            ),
          ),
        h.form
          .class("cred-key-row")
          .on("submit", Message.SubmittedApiUrl(), { preventDefault: true })
          .children(
            h.input
              .class("mono")
              .attr("aria-label", "Server URL")
              .value(model.apiUrl)
              .on("input", ({ value }) => Message.ChangedApiUrl({ value })),
            h.button.class("button").attr("type", "submit").children("Save"),
          ),
      ),

      h.div.class("setting").children(
        h.div
          .class("setting-head")
          .children(
            h.div.children(
              h.h2.class("setting-title").children("Cloudflare Access"),
              h.p
                .class("setting-sub")
                .children(
                  "For the desktop and mobile apps when the server is behind Access: the service token's client ID and secret. Leave the ID empty to clear it. The browser signs in on its own.",
                ),
            ),
          ),
        h.form
          .class("cred-key-row")
          .on("submit", Message.SubmittedAccess(), { preventDefault: true })
          .children(
            h.input
              .class("mono")
              .attr("aria-label", "Access client ID")
              .attr("placeholder", "Client ID")
              .value(model.accessId)
              .on("input", ({ value }) => Message.ChangedAccessId({ value })),
            h.input
              .class("mono")
              .attr("type", "password")
              .attr("aria-label", "Access client secret")
              .attr(
                "placeholder",
                Session.accessHeaders()["cf-access-client-secret"] === undefined
                  ? "Client secret"
                  : "Secret saved",
              )
              .value(model.accessSecret)
              .on("input", ({ value }) => Message.ChangedAccessSecret({ value })),
            h.button.class("button").attr("type", "submit").children("Save"),
          ),
      ),

      h.div
        .class("setting")
        .children(
          h.div
            .class("button-row")
            .children(
              h.button
                .class("button")
                .on("click", Message.ClickedSignOut())
                .children("Sign out on this device"),
            ),
        ),
    ),
});
