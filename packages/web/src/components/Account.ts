import { Invalid } from "@farstep/contract/Errors";
import type { Device, Passkey } from "@farstep/contract/User";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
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
import { icon, type IconName } from "../ui/Icons.ts";
import { settingsRow, settingsSection } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";
import { AccessLoginSection } from "./AccessLogin.ts";
import { OutsideAgentsSection } from "./OutsideAgents.ts";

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
  ToggledEdit: {},
  ToggledAdd: { what: Schema.Literals(["passkey", "device"]) },
  Done: {},
});

const CopyText = Command.make(
  "farstep/CopyAccountText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/** A picture for a device, guessed from its name. */
const deviceGlyph = (name: string): IconName => {
  if (/cli|terminal|token|\bci\b/i.test(name)) return "terminal";

  return /chrome|safari|firefox|edge|browser|web/i.test(name) ? "globe" : "laptop";
};

/** Settings > Account: who you are here and how you sign in. */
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
    /** Editing the name and email. */
    editing: Schema.Boolean,
    /** The form that is open below its list. */
    adding: Schema.NullOr(Schema.Literals(["passkey", "device"])),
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
        editing: false,
        adding: welcome ? ("passkey" as const) : null,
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
          ? $.evolve({ name: null, email: null, notice: null, editing: false })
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
          ? $.evolve({
              passkeyName: "",
              passkeyNotice: "Passkey added",
              welcome: false,
              adding: null,
            })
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
      MadeToken: ($, { token }) => $.evolve({ token, deviceName: "", adding: null }),
      ToggledEdit: ($) => $.evolve({ editing: (on) => !on, name: null, email: null, notice: null }),
      ToggledAdd: ($, { what }) =>
        $.evolve({
          adding: (open) => (open === what ? null : what),
          token: null,
          passkeyNotice: null,
        }),
      ClickedCopy: ($) =>
        $.model.token === null
          ? $.model
          : $.run(CopyText.make({ text: $.model.token }).pipe(Command.asNoop)),
      ClickedSignOut: ($) => $.run(Session.SignOut.make().pipe(Command.asNoop)),
      Done: ($) => $.model,
    },
    view: (h, model) => {
      if (isLoading(h.queries.me, h.queries.passkeys, h.queries.devices))
        return h.p.class("st-note").children("Loading");

      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
      const address = AsyncResult.getOrElse(h.queries.me, () => null)?.agentAddress;
      const passkeys: ReadonlyArray<Passkey> = AsyncResult.getOrElse(h.queries.passkeys, () => []);

      const devices: ReadonlyArray<Device> = AsyncResult.getOrElse(
        h.queries.devices,
        () => [],
      ).filter(({ agent }) => agent === undefined);

      const name = model.name ?? me?.name ?? "";
      const email = model.email ?? me?.email ?? "";
      const placeholderEmail = (me?.email ?? "").endsWith("@users.farstep.invalid");
      const dirty = model.name !== null || model.email !== null;
      const now = Date.now();

      const shownEmail = placeholderEmail ? "No email yet" : (me?.email ?? "");

      // This device first, then the last used.
      const sorted = devices.toSorted(
        (x, y) => Number(y.current) - Number(x.current) || y.lastUsedAt - x.lastUsedAt,
      );

      return h.div.class("st-page").children(
        model.welcome
          ? h.div
              .class("notice-card")
              .attr("role", "status")
              .children("Welcome to Farstep. Add a passkey below, so you can sign in again.")
          : null,

        h.section.class("st-section").children(
          h.div.class("st-me").children(
            h.span
              .class("avatar st-avatar")
              .attr("aria-hidden", "true")
              .children((me?.name.trim()[0] ?? "·").toUpperCase()),
            h.div
              .class("st-text")
              .children(
                h.span.class("st-me-name").children(me?.name ?? ""),
                h.span
                  .class("st-sub")
                  .children(
                    me === null
                      ? ""
                      : `${shownEmail} · ${me.role === "admin" ? "Admin" : "Member"}`,
                  ),
              ),
            me === null || model.editing
              ? null
              : h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", Message.ToggledEdit())
                  .children("Edit"),
          ),
          model.editing
            ? h.form
                .class("st-form")
                .on("submit", Message.ClickedSave(), { preventDefault: true })
                .children(
                  h.div.class("field-pair").children(
                    h.label.class("field").children(
                      h.span.class("field-label small").children("Name"),
                      h.input
                        .attr("autocomplete", "name")
                        .value(name)
                        .on("input", ({ value }) => Message.ChangedName({ value })),
                    ),
                    h.label.class("field").children(
                      h.span.class("field-label small").children("Email"),
                      h.input
                        .attr("type", "email")
                        .attr("autocomplete", "email")
                        .attr("placeholder", "you@example.com")
                        .value(placeholderEmail && model.email === null ? "" : email)
                        .on("input", ({ value }) => Message.ChangedEmail({ value })),
                    ),
                  ),
                  h.div.class("button-row").children(
                    h.button
                      .class("button button-primary")
                      .attr("type", "submit")
                      .disabled(!dirty || h.isRunning(UpdateMe))
                      .children("Save"),
                    h.button
                      .class("button button-quiet")
                      .attr("type", "button")
                      .on("click", Message.ToggledEdit())
                      .children("Cancel"),
                    model.notice === null
                      ? null
                      : h.span.class("bad").attr("role", "alert").children(model.notice),
                  ),
                )
            : null,
        ),

        settingsSection(
          h,
          "Signed in on",
          ...sorted.map((device) =>
            settingsRow(
              h,
              {
                key: device.id,
                label: device.name,
                sub: device.current
                  ? "This device"
                  : `Used ${ago(device.lastUsedAt, now) === "now" ? "just now" : `${ago(device.lastUsedAt, now)} ago`}`,
                lead: h.span
                  .class("st-glyph")
                  .attr("aria-hidden", "true")
                  .children(icon(h, deviceGlyph(device.name), 19, 1.5)),
              },
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .attr("aria-label", `Sign out ${device.name}`)
                .on(
                  "click",
                  device.current
                    ? Message.ClickedSignOut()
                    : Message.ClickedRevoke({ id: device.id }),
                )
                .children("Sign out"),
            ),
          ),
          settingsRow(
            h,
            {
              label: "Add another device",
              sub: "Open Farstep there and sign in. The CLI needs a token.",
            },
            h.button
              .class("button")
              .attr("type", "button")
              .attr("aria-expanded", model.adding === "device" ? "true" : "false")
              .on("click", Message.ToggledAdd({ what: "device" }))
              .children(model.adding === "device" ? "Cancel" : "Make a token"),
          ),
          model.adding === "device"
            ? h.form
                .key("new-token")
                .class("cred-key-row")
                .on("submit", Message.ClickedNewToken(), { preventDefault: true })
                .children(
                  h.input
                    .attr("aria-label", "Device name")
                    .attr("placeholder", "What it is for, such as Work laptop CLI")
                    .value(model.deviceName)
                    .on("input", ({ value }) => Message.ChangedDeviceName({ value })),
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(h.isRunning(NewDeviceToken))
                    .children("Make it"),
                )
            : null,
          model.token === null
            ? null
            : h.div
                .key("token")
                .class("st-form")
                .children(
                  h.div
                    .class("token-row")
                    .children(
                      h.code.class("token").children(model.token),
                      h.button.class("button").on("click", Message.ClickedCopy()).children("Copy"),
                    ),
                  h.p
                    .class("st-note")
                    .children("Shown once. Paste it where the app or CLI asks for a token."),
                ),
        ),

        // An older server has no address for agents.
        address === undefined
          ? null
          : OutsideAgentsSection(h, { key: "outside-agents", props: { address } }),

        settingsSection(
          h,
          "Passkeys",
          ...passkeys.map((passkey) =>
            settingsRow(
              h,
              {
                key: passkey.id,
                label: passkey.name,
                sub:
                  passkey.createdAt === 0
                    ? null
                    : `Added ${ago(passkey.createdAt, now) === "now" ? "just now" : `${ago(passkey.createdAt, now)} ago`}`,
                lead: h.span
                  .class("st-glyph")
                  .attr("aria-hidden", "true")
                  .children(icon(h, "key", 19, 1.5)),
              },
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .attr("aria-label", `Remove ${passkey.name}`)
                .on("click", Message.ClickedRemovePasskey({ id: passkey.id }))
                .children("Remove"),
            ),
          ),
          passkeys.length === 0
            ? h.p
                .key("none")
                .class("st-note")
                .children("Sign in with Touch ID, Face ID or a security key, and no password.")
            : null,
          model.adding === "passkey"
            ? h.form
                .key("new-passkey")
                .class("cred-key-row")
                .on("submit", Message.ClickedAddPasskey(), { preventDefault: true })
                .children(
                  h.input
                    .attr("aria-label", "Passkey name")
                    .attr("placeholder", "Name, such as MacBook (optional)")
                    .value(model.passkeyName)
                    .on("input", ({ value }) => Message.ChangedPasskeyName({ value })),
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(h.isRunning(AddPasskey))
                    .children("Continue"),
                )
            : h.div
                .key("add-passkey")
                .class("button-row st-actions")
                .children(
                  h.button
                    .class("button")
                    .attr("type", "button")
                    .on("click", Message.ToggledAdd({ what: "passkey" }))
                    .children("Add a passkey"),
                ),
          model.passkeyNotice === null
            ? null
            : h.p
                .key("passkey-notice")
                .class("st-note")
                .attr("role", "status")
                .children(model.passkeyNotice),
        ),

        AccessLoginSection(h, { key: "access-login" }),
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

/* ---------- The welcome flow's step ---------- */

const SignInMessage = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ClickedAdd: {},
  Added: { error: Schema.NullOr(Schema.String) },
  Saved: {},
});

/** The name of a person who has not given one (server: Auth.addMember). */
const NO_NAME = "Owner";

/**
 * A name and a passkey for the person who just claimed the deployment. Until there is a
 * passkey, only the token in this browser's storage gets them in.
 */
export const SignInStep = Html.component({
  name: "SignInStep",
  model: Schema.Struct({
    /** Null until it is edited. */
    name: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: SignInMessage,
  queries: { me: { query: GetMe, args: () => ({}) } },
})
  .make({
    init: () => ({ name: null, error: null }),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      // Both at once: Safari lets a page ask for a passkey only right after the click.
      ClickedAdd: ($) => {
        const me = AsyncResult.getOrElse($.queries.me, () => null)?.member;
        const typed = ($.model.name ?? "").trim();

        const add = AddPasskey.make({ name: typed }).pipe(
          Command.map((error) => SignInMessage.Added({ error })),
        );

        const next = $.evolve({ error: null });

        return me === undefined || typed === "" || typed === me.name
          ? next.run(add)
          : next.run(
              add,
              UpdateMe.make({ name: typed, email: me.email }).pipe(
                Command.match({
                  onSuccess: () => SignInMessage.Saved(),
                  onFailure: () => SignInMessage.Saved(),
                }),
              ),
            );
      },
      Added: ($, { error }) => $.evolve({ error }),
      Saved: ($) => $.model,
    },
    view: (h, model) => {
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;

      if (me === null) return h.p.class("muted").children("Loading…");

      if (me.passkeys + me.providers.length > 0)
        return h.p
          .class("welcome-done")
          .attr("role", "status")
          .children(icon(h, "check", 16, 2.2), `You can sign in again as ${me.name}.`);

      return h.form
        .class("welcome-account")
        .on("submit", SignInMessage.ClickedAdd(), { preventDefault: true })
        .children(
          h.label.class("field").children(
            h.span.class("field-label small").children("Your name"),
            h.input
              .attr("autocomplete", "name")
              .value(model.name ?? (me.name === NO_NAME ? "" : me.name))
              .on("input", ({ value }) => SignInMessage.ChangedName({ value })),
          ),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(h.isRunning(AddPasskey))
            .children(icon(h, "key", 16), "Add a passkey"),
          model.error === null
            ? null
            : h.p
                .class("bad")
                .attr("role", "alert")
                .children(
                  `The passkey was not added (${model.error.replace(/\.$/, "")}). Try again, or do it later in Settings > Account.`,
                ),
        );
    },
  })
  .pipe(Component.provide([GetMe.layer, UpdateMe.layer, AddPasskey.layer]));
