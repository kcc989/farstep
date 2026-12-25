import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Detail,
  detail,
  detailLabel,
  NoticeKind,
  notifies,
  SaveDetail,
  SaveNotifies,
  SaveSuggests,
  suggests,
} from "../client/Reading.ts";
import { AskNotifications } from "../client/Feeds.ts";
import { SyncPush } from "../client/Push.ts";
import * as Session from "../client/Session.ts";
import { connectLink } from "../client/MacApp.ts";
import { Push, pushPermission, SetTheme, Theme, theme } from "../client/Theme.ts";
import { icon } from "../ui/Icons.ts";
import { segments, settingsRow, settingsSection, toggle } from "../ui/Settings.ts";

const Message = UiSchema.TaggedEnum({
  PickedTheme: { theme: Theme },
  PickedDetail: { detail: Detail },
  ToggledSuggests: {},
  ToggledNotice: { kind: NoticeKind },
  SavedNotices: {},
  AskedPush: {},
});

const themeLabel: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };

const detailSub: Record<Detail, string> = {
  normal: "The answer, with the steps folded away.",
  thinking: "The answer, and what the model thought.",
  verbose: "Every step, open.",
};

const noticeLabel: Record<NoticeKind, string> = {
  WaitingOnYou: "A thread waits on you",
  ReadyForReview: "Work is ready for review",
};

/** Why no notification can show here, or null when one can. */
const blocked: Record<Push, string | null> = {
  granted: null,
  default: null,
  denied: "Your browser blocks them. Allow notifications for this site in its settings.",
  unsupported: "This browser cannot show notifications.",
  install:
    "On an iPhone or iPad, add Farstep to your Home Screen first: press Share, then Add to Home Screen. Open it from there, sign in, and turn notifications on here.",
};

/** A small drawing of the app in one theme. System shows both halves. */
const preview = (h: Html.H<typeof Message.Type>, half: "light" | "dark") =>
  h.span
    .key(half)
    .class("theme-half", `theme-${half}`)
    .children(
      h.span.class("theme-side").children(h.span, h.span, h.span),
      h.span.class("theme-chat").children(h.span, h.span, h.span, h.span),
    );

/** Settings > General: how Farstep looks and reaches you on this device. */
export const GeneralPage = Html.component({
  name: "GeneralPage",
  model: Schema.Struct({
    theme: Theme,
    detail: Detail,
    suggests: Schema.Boolean,
    push: Push,
    /** The notifications this device wants. */
    notices: Schema.Array(NoticeKind),
  }),
  message: Message,
}).make({
  init: () => ({
    theme: theme(),
    detail: detail(),
    suggests: suggests(),
    push: pushPermission(),
    notices: NoticeKind.literals.filter(notifies),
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
    ToggledNotice: ($, { kind }) => {
      const { notices, push } = $.model;

      // Before the browser gives its permission both are off: the one pressed goes on.
      const next =
        push === "default"
          ? [kind]
          : notices.includes(kind)
            ? notices.filter((item) => item !== kind)
            : [...notices, kind];

      const saved = $.evolve({ notices: next });

      const save = SaveNotifies.make({ kinds: next }).pipe(
        Command.map(() => Message.SavedNotices()),
      );

      return push === "default"
        ? saved.run(save, AskNotifications.make().pipe(Command.map(() => Message.AskedPush())))
        : saved.run(save);
    },
    SavedNotices: ($) => $.run(SyncPush.make().pipe(Command.asNoop)),
    AskedPush: ($) =>
      $.evolve({ push: pushPermission() }).run(SyncPush.make().pipe(Command.asNoop)),
  },
  view: (h, model) =>
    h.div.class("st-page").children(
      settingsSection(
        h,
        "Appearance",
        h.div
          .class("theme-cards")
          .attr("role", "radiogroup")
          .attr("aria-label", "Theme")
          .children(
            Theme.literals.map((value) =>
              h.button
                .key(value)
                .class("theme-card", model.theme === value && "selected")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", model.theme === value ? "true" : "false")
                .on("click", Message.PickedTheme({ theme: value }))
                .children(
                  h.span
                    .class("theme-preview")
                    .attr("aria-hidden", "true")
                    .children(
                      value === "dark" ? null : preview(h, "light"),
                      value === "light" ? null : preview(h, "dark"),
                    ),
                  h.span.class("theme-name").children(themeLabel[value]),
                ),
            ),
          ),
      ),
      settingsSection(
        h,
        "Chats",
        settingsRow(
          h,
          { label: "How much of the work shows", sub: detailSub[model.detail] },
          segments(
            h,
            "How much of the work shows",
            Detail.literals.map((value) => [value, detailLabel[value]] as const),
            model.detail,
            (value) => Message.PickedDetail({ detail: value }),
          ),
        ),
        settingsRow(
          h,
          { label: "Suggest the next message" },
          toggle(h, "Suggest the next message", model.suggests, Message.ToggledSuggests()),
        ),
      ),
      settingsSection(
        h,
        "Notifications",
        ...(blocked[model.push] === null
          ? NoticeKind.literals.map((kind) =>
              settingsRow(
                h,
                { label: noticeLabel[kind] },
                toggle(
                  h,
                  noticeLabel[kind],
                  model.push === "granted" && model.notices.includes(kind),
                  Message.ToggledNotice({ kind }),
                ),
              ),
            )
          : [h.p.key("blocked").class("st-note").children(blocked[model.push])]),
      ),
      settingsSection(
        h,
        "Mac app",
        settingsRow(
          h,
          { label: "Farstep for Mac", sub: "Open it from here once, and it signs in as you." },
          h.a.class("button button-quiet").attr("href", connectLink()).children("Open"),
          h.a.class("button").attr("href", "/mac-download").children("Download"),
        ),
      ),
    ),
});

const DetailsMessage = UiSchema.TaggedEnum({
  Toggled: {},
  ToggledToken: {},
  ChangedApiUrl: { value: Schema.String },
  SubmittedApiUrl: {},
  ChangedAccessId: { value: Schema.String },
  ChangedAccessSecret: { value: Schema.String },
  SubmittedAccess: {},
});

/** Settings > Account > Connection details: what almost nobody needs, folded away. */
export const ConnectionDetails = Html.component({
  name: "ConnectionDetails",
  model: Schema.Struct({
    open: Schema.Boolean,
    showToken: Schema.Boolean,
    apiUrl: Schema.String,
    accessId: Schema.String,
    accessSecret: Schema.String,
  }),
  message: DetailsMessage,
}).make({
  init: () => ({
    open: false,
    showToken: false,
    apiUrl: Session.apiUrl(),
    accessId: Session.accessClientId(),
    accessSecret: "",
  }),
  update: {
    Toggled: ($) => $.evolve({ open: (open) => !open, showToken: false }),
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
  },
  view: (h, model) =>
    h.div.class("st-page").children(
      h.button
        .class("st-more")
        .attr("type", "button")
        .attr("aria-expanded", model.open ? "true" : "false")
        .on("click", DetailsMessage.Toggled())
        .children(icon(h, "chevronRight", 14, 2), "Connection details"),
      model.open
        ? h.div.class("st-section st-details").children(
            h.form
              .class("field")
              .on("submit", DetailsMessage.SubmittedApiUrl(), { preventDefault: true })
              .children(
                h.span.class("field-label small").children("Server address"),
                h.div.class("cred-key-row").children(
                  h.input
                    .class("mono")
                    .attr("aria-label", "Server address")
                    .value(model.apiUrl)
                    .on("input", ({ value }) => DetailsMessage.ChangedApiUrl({ value })),
                  h.button.class("button").attr("type", "submit").children("Save"),
                ),
              ),
            h.div.class("field").children(
              h.span.class("field-label small").children("This browser's token"),
              h.div.class("token-row").children(
                h.code
                  .class("token")
                  .children(model.showToken ? (Session.token() ?? "") : "••••••••••••••••••••"),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", DetailsMessage.ToggledToken())
                  .children(model.showToken ? "Hide" : "Show"),
              ),
            ),
            h.form
              .class("field")
              .on("submit", DetailsMessage.SubmittedAccess(), { preventDefault: true })
              .children(
                h.span.class("field-label small").children("Cloudflare Access service token"),
                h.div.class("cred-key-row").children(
                  h.input
                    .class("mono")
                    .attr("aria-label", "Access client ID")
                    .attr("placeholder", "Client ID")
                    .value(model.accessId)
                    .on("input", ({ value }) => DetailsMessage.ChangedAccessId({ value })),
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
                    .on("input", ({ value }) => DetailsMessage.ChangedAccessSecret({ value })),
                  h.button.class("button").attr("type", "submit").children("Save"),
                ),
                h.span
                  .class("field-hint")
                  .children(
                    "Only for the desktop and mobile apps, when the server is behind Cloudflare Access.",
                  ),
              ),
          )
        : null,
    ),
});
