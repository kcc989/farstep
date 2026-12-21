import { Invalid } from "@farstep/contract/Errors";
import type { Device, Passkey } from "@farstep/contract/User";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeletePasskey,
  GetMe,
  ListDevices,
  ListPasskeys,
  NewDeviceToken,
  RevokeDevice,
  UpdateMe,
} from "../client/Rpc.ts";
import * as Session from "../client/Session.ts";
import { AddPasskey } from "../client/SignIn.ts";
import { ago } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedEmail: { value: Schema.String },
  ClickedSave: {},
  Saved: { error: Schema.NullOr(Schema.String) },
  ChangedPasskeyName: { value: Schema.String },
  ClickedAddPasskey: {},
  AddedPasskey: { error: Schema.NullOr(Schema.String) },
  ClickedRemovePasskey: { id: Schema.String },
  ClickedRevoke: { id: Schema.String },
  ChangedDeviceName: { value: Schema.String },
  ClickedNewToken: {},
  MadeToken: { token: Schema.NullOr(Schema.String) },
  ClickedCopy: {},
  ClickedSignOut: {},
  Done: {},
});

const CopyText = Command.make(
  "farstep/CopyAccountText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/** Settings > Account > Profile and sign-in: who you are here and how you sign in. */
export const AccountPage = Html.component({
  name: "AccountPage",
  model: Schema.Struct({
    /** Edits not saved yet; null shows the saved values. */
    name: Schema.NullOr(Schema.String),
    email: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    passkeyName: Schema.String,
    passkeyNotice: Schema.NullOr(Schema.String),
    deviceName: Schema.String,
    /** A token just made, shown once. */
    token: Schema.NullOr(Schema.String),
    welcome: Schema.Boolean,
  }),
  message: Message,
  queries: {
    me: { query: GetMe, args: () => ({}) },
    passkeys: { query: ListPasskeys, args: () => ({}) },
    devices: { query: ListDevices, args: () => ({}) },
  },
})
  .make({
    init: () => {
      const welcome = globalThis.location.hash === "#welcome";

      if (welcome) globalThis.history.replaceState(null, "", globalThis.location.pathname);

      return {
        name: null,
        email: null,
        notice: null,
        passkeyName: "",
        passkeyNotice: null,
        deviceName: "",
        token: null,
        welcome,
      };
    },
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value, notice: null }),
      ChangedEmail: ($, { value }) => $.evolve({ email: value, notice: null }),
      ClickedSave: ($) => {
        const saved = AsyncResult.getOrElse($.queries.me, () => null)?.member;

        return $.run(
          UpdateMe.make({
            name: $.model.name ?? saved?.name ?? "",
            email: $.model.email ?? saved?.email ?? "",
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ error: null }),
              onFailure: (error) =>
                Message.Saved({
                  error: error instanceof Invalid ? error.message : "Could not save.",
                }),
            }),
          ),
        );
      },
      Saved: ($, { error }) =>
        error === null
          ? $.evolve({ name: null, email: null, notice: "Saved" })
          : $.evolve({ notice: error }),
      ChangedPasskeyName: ($, { value }) => $.evolve({ passkeyName: value }),
      ClickedAddPasskey: ($) =>
        $.evolve({ passkeyNotice: null }).run(
          AddPasskey.make({ name: $.model.passkeyName }).pipe(
            Command.map((error) => Message.AddedPasskey({ error })),
          ),
        ),
      AddedPasskey: ($, { error }) =>
        error === null
          ? $.evolve({ passkeyName: "", passkeyNotice: "Passkey added", welcome: false })
          : $.evolve({ passkeyNotice: error }),
      ClickedRemovePasskey: ($, { id }) =>
        $.run(
          DeletePasskey.make({ passkeyId: id }).pipe(
            Command.match({ onSuccess: () => Message.Done(), onFailure: () => Message.Done() }),
          ),
        ),
      ClickedRevoke: ($, { id }) =>
        $.run(
          RevokeDevice.make({ deviceId: id }).pipe(
            Command.match({ onSuccess: () => Message.Done(), onFailure: () => Message.Done() }),
          ),
        ),
      ChangedDeviceName: ($, { value }) => $.evolve({ deviceName: value }),
      ClickedNewToken: ($) =>
        $.run(
          NewDeviceToken.make({ name: $.model.deviceName.trim() || "App or CLI" }).pipe(
            Command.match({
              onSuccess: (token) => Message.MadeToken({ token }),
              onFailure: () => Message.MadeToken({ token: null }),
            }),
          ),
        ),
      MadeToken: ($, { token }) => $.evolve({ token, deviceName: "" }),
      ClickedCopy: ($) =>
        $.model.token === null
          ? $.model
          : $.run(CopyText.make({ text: $.model.token }).pipe(Command.asNoop)),
      ClickedSignOut: ($) => $.run(Session.SignOut.make().pipe(Command.asNoop)),
      Done: ($) => $.model,
    },
    view: (h, model) => {
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
      const passkeys: ReadonlyArray<Passkey> = AsyncResult.getOrElse(h.queries.passkeys, () => []);
      const devices: ReadonlyArray<Device> = AsyncResult.getOrElse(h.queries.devices, () => []);
      const name = model.name ?? me?.name ?? "";
      const email = model.email ?? me?.email ?? "";
      const placeholderEmail = (me?.email ?? "").endsWith("@users.farstep.invalid");
      const dirty = model.name !== null || model.email !== null;
      const now = Date.now();

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Profile and sign-in"),
                h.p
                  .class("page-sub")
                  .children(
                    me === null
                      ? ""
                      : `${me.role === "admin" ? "Admin" : "Member"} of this deployment. Your projects, chats, memory and model sign-ins are yours alone.`,
                  ),
              ),
          ),

        model.welcome
          ? h.div
              .class("notice-card")
              .attr("role", "status")
              .children(
                h.strong.children("Welcome to Farstep."),
                " Add a passkey below, so you can sign in again on this device and others.",
              )
          : null,

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Profile"),
                h.p
                  .class("setting-sub")
                  .children(
                    placeholderEmail
                      ? "Add your email address to sign in with a link or with GitHub and Google."
                      : "Magic links and GitHub or Google sign-in use this address.",
                  ),
              ),
            ),
          h.div.class("field-pair").children(
            h.label.class("field").children(
              h.span.class("field-label").children("Name"),
              h.input
                .attr("autocomplete", "name")
                .value(name)
                .on("input", ({ value }) => Message.ChangedName({ value })),
            ),
            h.label.class("field").children(
              h.span.class("field-label").children("Email"),
              h.input
                .attr("type", "email")
                .attr("autocomplete", "email")
                .attr("placeholder", "you@example.com")
                .value(placeholderEmail && model.email === null ? "" : email)
                .on("input", ({ value }) => Message.ChangedEmail({ value })),
            ),
          ),
          h.div.class("button-row end").children(
            model.notice === null ? null : h.span.class("save-notice").children(model.notice),
            h.button
              .class("button button-primary")
              .disabled(!dirty || h.isRunning(UpdateMe))
              .on("click", Message.ClickedSave())
              .children("Save"),
          ),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Passkeys"),
                h.p
                  .class("setting-sub")
                  .children(
                    "Sign in with Touch ID, Face ID, Windows Hello or a security key. No password to keep.",
                  ),
              ),
            ),
          passkeys.length === 0
            ? h.p.class("muted").children("No passkey yet.")
            : h.div.class("setting-list").children(
                passkeys.map((passkey) =>
                  h.div
                    .key(passkey.id)
                    .class("setting-row")
                    .children(
                      h.span.class("setting-row-label").children(passkey.name),
                      h.span
                        .class("setting-row-meta")
                        .children(
                          passkey.createdAt === 0 ? "" : `Added ${ago(passkey.createdAt, now)}`,
                        ),
                      h.button
                        .class("button")
                        .on("click", Message.ClickedRemovePasskey({ id: passkey.id }))
                        .children("Remove"),
                    ),
                ),
              ),
          h.form
            .class("cred-key-row")
            .on("submit", Message.ClickedAddPasskey(), { preventDefault: true })
            .children(
              h.input
                .attr("aria-label", "Passkey name")
                .attr("placeholder", "Name, e.g. MacBook (optional)")
                .value(model.passkeyName)
                .on("input", ({ value }) => Message.ChangedPasskeyName({ value })),
              h.button
                .class(passkeys.length === 0 ? "button button-primary" : "button")
                .attr("type", "submit")
                .disabled(h.isRunning(AddPasskey))
                .children("Add a passkey"),
            ),
          model.passkeyNotice === null
            ? null
            : h.p.class("save-notice").attr("role", "status").children(model.passkeyNotice),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Devices"),
                h.p
                  .class("setting-sub")
                  .children(
                    "Browsers and apps signed in as you. Remove one to sign it out at once.",
                  ),
              ),
            ),
          h.div.class("setting-list").children(
            devices.map((device) =>
              h.div
                .key(device.id)
                .class("setting-row")
                .children(
                  h.span.class("setting-row-label").children(device.name),
                  h.span
                    .class("setting-row-meta")
                    .children(
                      device.current ? "This device" : `Used ${ago(device.lastUsedAt, now)}`,
                    ),
                  device.current
                    ? h.button
                        .class("button")
                        .on("click", Message.ClickedSignOut())
                        .children("Sign out")
                    : h.button
                        .class("button")
                        .on("click", Message.ClickedRevoke({ id: device.id }))
                        .children("Remove"),
                ),
            ),
          ),
          h.form
            .class("cred-key-row")
            .on("submit", Message.ClickedNewToken(), { preventDefault: true })
            .children(
              h.input
                .attr("aria-label", "Device name")
                .attr("placeholder", "New token for an app or the CLI, e.g. Work laptop CLI")
                .value(model.deviceName)
                .on("input", ({ value }) => Message.ChangedDeviceName({ value })),
              h.button
                .class("button")
                .attr("type", "submit")
                .disabled(h.isRunning(NewDeviceToken))
                .children("Make a token"),
            ),
          model.token === null
            ? null
            : h.div
                .class("token-row")
                .children(
                  h.code.class("token").children(model.token),
                  h.button.class("button").on("click", Message.ClickedCopy()).children("Copy"),
                ),
          model.token === null
            ? null
            : h.p
                .class("muted")
                .children("Shown once. Paste it where the app or CLI asks for a token."),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetMe.layer,
      UpdateMe.layer,
      ListPasskeys.layer,
      DeletePasskey.layer,
      ListDevices.layer,
      RevokeDevice.layer,
      NewDeviceToken.layer,
      AddPasskey.layer,
    ]),
  );
