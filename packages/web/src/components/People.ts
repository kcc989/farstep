import { Invalid } from "@farstep/contract/Errors";
import { type AuthSettings, type Member, OAuthProvider, Role } from "@farstep/contract/User";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  GetAuthSettings,
  GetMe,
  InviteMember,
  ListMembers,
  NewInviteLink,
  RemoveAuthOrigin,
  RemoveMember,
  SaveAuthProvider,
  SetMemberRole,
} from "../client/Rpc.ts";
import { ago } from "../ui/View.ts";

const InviteShown = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
  link: Schema.String,
  emailed: Schema.Boolean,
});

const Message = UiSchema.TaggedEnum({
  ChangedEmail: { value: Schema.String },
  ChangedName: { value: Schema.String },
  PickedRole: { role: Role },
  SubmittedInvite: {},
  Invited: { invite: Schema.NullOr(InviteShown), error: Schema.NullOr(Schema.String) },
  ClickedNewLink: { memberId: Schema.String },
  ClickedRole: { memberId: Schema.String, role: Role },
  ClickedRemove: { memberId: Schema.String },
  ConfirmedRemove: { memberId: Schema.String },
  CancelledRemove: {},
  Failed: { error: Schema.NullOr(Schema.String) },
  ClickedCopy: {},
  ClosedInvite: {},
  ChangedClientId: { provider: OAuthProvider, value: Schema.String },
  ChangedClientSecret: { provider: OAuthProvider, value: Schema.String },
  ClickedSaveProvider: { provider: OAuthProvider },
  ClickedRemoveProvider: { provider: OAuthProvider },
  ClickedRemoveOrigin: { origin: Schema.String },
  SavedProvider: { error: Schema.NullOr(Schema.String) },
});

const CopyText = Command.make("farstep/CopyInvite", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const providerLabel: Record<OAuthProvider, string> = { github: "GitHub", google: "Google" };

const providerName = (id: string) =>
  Schema.decodeUnknownOption(OAuthProvider)(id).pipe(
    Option.map((provider) => providerLabel[provider]),
    Option.getOrElse(() => id),
  );

const providerHelp: Record<OAuthProvider, string> = {
  github:
    "Make an OAuth app at github.com/settings/developers (New OAuth app). Paste the callback URL below as its Authorization callback URL.",
  google:
    "Make an OAuth client (Web application) in Google Cloud Console > APIs & Services > Credentials. Add the callback URL below as an authorized redirect URI.",
};

const linkOf = (code: string) => `${globalThis.location.origin}/#invite=${code}`;

const failure = (error: Error) =>
  Message.Failed({ error: error instanceof Invalid ? error.message : "That did not work." });

/** Settings > Deployment > People (admins): who can sign in, and how. */
export const PeoplePage = Html.component({
  name: "PeoplePage",
  model: Schema.Struct({
    email: Schema.String,
    name: Schema.String,
    role: Role,
    error: Schema.NullOr(Schema.String),
    invite: Schema.NullOr(InviteShown),
    confirmRemove: Schema.NullOr(Schema.String),
    clientIds: Schema.Record(Schema.String, Schema.String),
    clientSecrets: Schema.Record(Schema.String, Schema.String),
    providerNotice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    me: { query: GetMe, args: () => ({}) },
    members: { query: ListMembers, args: () => ({}) },
    settings: { query: GetAuthSettings, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      email: "",
      name: "",
      role: "member" as const,
      error: null,
      invite: null,
      confirmRemove: null,
      clientIds: {},
      clientSecrets: {},
      providerNotice: null,
    }),
    update: {
      ChangedEmail: ($, { value }) => $.evolve({ email: value, error: null }),
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      PickedRole: ($, { role }) => $.evolve({ role }),
      SubmittedInvite: ($) =>
        $.model.email.trim() === ""
          ? $.model
          : $.run(
              InviteMember.make({
                email: $.model.email.trim(),
                name: $.model.name.trim(),
                role: $.model.role,
              }).pipe(
                Command.match({
                  onSuccess: (invite) =>
                    Message.Invited({
                      invite: {
                        name: invite.member.name,
                        email: invite.member.email,
                        link: linkOf(invite.code),
                        emailed: invite.emailed,
                      },
                      error: null,
                    }),
                  onFailure: (error) =>
                    Message.Invited({
                      invite: null,
                      error: error instanceof Invalid ? error.message : "The invite was not made.",
                    }),
                }),
              ),
            ),
      Invited: ($, { invite, error }) =>
        invite === null
          ? $.evolve({ error })
          : $.evolve({ invite, error: null, email: "", name: "", role: "member" }),
      ClickedNewLink: ($, { memberId }) =>
        $.run(
          NewInviteLink.make({ memberId }).pipe(
            Command.match({
              onSuccess: (invite) =>
                Message.Invited({
                  invite: {
                    name: invite.member.name,
                    email: invite.member.email,
                    link: linkOf(invite.code),
                    emailed: invite.emailed,
                  },
                  error: null,
                }),
              onFailure: failure,
            }),
          ),
        ),
      ClickedRole: ($, { memberId, role }) =>
        $.run(
          SetMemberRole.make({ memberId, role }).pipe(
            Command.match({ onSuccess: () => Message.Failed({ error: null }), onFailure: failure }),
          ),
        ),
      ClickedRemove: ($, { memberId }) => $.evolve({ confirmRemove: memberId }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: null }),
      ConfirmedRemove: ($, { memberId }) =>
        $.evolve({ confirmRemove: null }).run(
          RemoveMember.make({ memberId }).pipe(
            Command.match({ onSuccess: () => Message.Failed({ error: null }), onFailure: failure }),
          ),
        ),
      Failed: ($, { error }) => $.evolve({ error }),
      ClickedCopy: ($) =>
        $.model.invite === null
          ? $.model
          : $.run(CopyText.make({ text: $.model.invite.link }).pipe(Command.asNoop)),
      ClosedInvite: ($) => $.evolve({ invite: null }),
      ChangedClientId: ($, { provider, value }) =>
        $.evolve({ clientIds: (ids) => ({ ...ids, [provider]: value }), providerNotice: null }),
      ChangedClientSecret: ($, { provider, value }) =>
        $.evolve({
          clientSecrets: (secrets) => ({ ...secrets, [provider]: value }),
          providerNotice: null,
        }),
      ClickedSaveProvider: ($, { provider }) => {
        const saved = AsyncResult.getOrElse($.queries.settings, () => null);
        const current = saved?.providers.find((item) => item.provider === provider);

        return $.run(
          SaveAuthProvider.make({
            provider,
            clientId: $.model.clientIds[provider] ?? current?.clientId ?? "",
            clientSecret: $.model.clientSecrets[provider] ?? "",
          }).pipe(
            Command.match({
              onSuccess: () => Message.SavedProvider({ error: null }),
              onFailure: () => Message.SavedProvider({ error: "Not saved." }),
            }),
          ),
        );
      },
      ClickedRemoveProvider: ($, { provider }) =>
        $.run(
          SaveAuthProvider.make({ provider, clientId: "", clientSecret: "" }).pipe(
            Command.match({
              onSuccess: () => Message.SavedProvider({ error: null }),
              onFailure: () => Message.SavedProvider({ error: "Not removed." }),
            }),
          ),
        ),
      ClickedRemoveOrigin: ($, { origin }) =>
        $.run(
          RemoveAuthOrigin.make({ origin }).pipe(
            Command.match({ onSuccess: () => Message.Failed({ error: null }), onFailure: failure }),
          ),
        ),
      SavedProvider: ($, { error }) =>
        $.evolve({ providerNotice: error ?? "Saved", clientIds: {}, clientSecrets: {} }),
    },
    view: (h, model) => {
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
      const members: ReadonlyArray<Member> = AsyncResult.getOrElse(h.queries.members, () => []);
      const settings: AuthSettings | null = AsyncResult.getOrElse(h.queries.settings, () => null);
      const now = Date.now();

      if (me !== null && me.role !== "admin")
        return h.section
          .class("page settings-page")
          .children(
            h.h1.class("page-title").children("People"),
            h.p.class("muted").children("Only an admin of this deployment can see this page."),
          );

      const memberRow = (member: Member) => {
        const self = member.id === me?.id;

        const status = member.joined
          ? [
              member.passkeys > 0
                ? `${member.passkeys} passkey${member.passkeys === 1 ? "" : "s"}`
                : "",
              ...member.providers.map((item) => providerName(item)),
            ]
              .filter((item) => item !== "")
              .join(", ") || `Joined ${ago(member.createdAt, now)}`
          : "Invited, not joined yet";

        return h.div
          .key(member.id)
          .class("setting-row person-row")
          .children(
            h.span.class("avatar").children((member.name.trim()[0] ?? "·").toUpperCase()),
            h.div
              .class("person-text")
              .children(
                h.span
                  .class("setting-row-label")
                  .children(member.name, self ? h.span.class("muted").children(" (you)") : null),
                h.span
                  .class("setting-row-meta")
                  .children(
                    member.email.endsWith("@users.farstep.invalid") ? "No email yet" : member.email,
                    " · ",
                    status,
                  ),
              ),
            h.span
              .class("pill", member.role === "admin" && "pill-strong")
              .children(member.role === "admin" ? "Admin" : "Member"),
            self
              ? null
              : model.confirmRemove === member.id
                ? h.div.class("button-row").children(
                    h.button
                      .class("button button-danger")
                      .on("click", Message.ConfirmedRemove({ memberId: member.id }))
                      .children("Remove"),
                    h.button
                      .class("button")
                      .on("click", Message.CancelledRemove())
                      .children("Keep"),
                  )
                : h.div.class("button-row").children(
                    h.button
                      .class("button")
                      .on("click", Message.ClickedNewLink({ memberId: member.id }))
                      .children(member.joined ? "Sign-in link" : "Invite link"),
                    h.button
                      .class("button")
                      .on(
                        "click",
                        Message.ClickedRole({
                          memberId: member.id,
                          role: member.role === "admin" ? "member" : "admin",
                        }),
                      )
                      .children(member.role === "admin" ? "Make member" : "Make admin"),
                    h.button
                      .class("button")
                      .on("click", Message.ClickedRemove({ memberId: member.id }))
                      .children("Remove"),
                  ),
          );
      };

      const providerBlock = (provider: OAuthProvider) => {
        const saved = settings?.providers.find((item) => item.provider === provider) ?? null;

        const callback =
          saved?.callbackUrl ?? `${globalThis.location.origin}/api/auth/callback/${provider}`;

        return h.div
          .key(provider)
          .class("provider-block")
          .children(
            h.div
              .class("setting-row")
              .children(
                h.span.class("setting-row-label").children(providerLabel[provider]),
                h.span
                  .class("setting-row-meta")
                  .children(saved === null ? "Off" : `On · ${saved.clientId}`),
                saved === null
                  ? null
                  : h.button
                      .class("button")
                      .on("click", Message.ClickedRemoveProvider({ provider }))
                      .children("Turn off"),
              ),
            h.p.class("field-hint").children(providerHelp[provider]),
            h.div.class("token-row").children(h.code.class("token").children(callback)),
            h.form
              .class("cred-key-row")
              .on("submit", Message.ClickedSaveProvider({ provider }), { preventDefault: true })
              .children(
                h.input
                  .class("mono")
                  .attr("aria-label", `${providerLabel[provider]} client ID`)
                  .attr("placeholder", saved?.clientId ?? "Client ID")
                  .value(model.clientIds[provider] ?? "")
                  .on("input", ({ value }) => Message.ChangedClientId({ provider, value })),
                h.input
                  .class("mono")
                  .attr("type", "password")
                  .attr("autocomplete", "off")
                  .attr("aria-label", `${providerLabel[provider]} client secret`)
                  .attr("placeholder", saved === null ? "Client secret" : "Secret (kept)")
                  .value(model.clientSecrets[provider] ?? "")
                  .on("input", ({ value }) => Message.ChangedClientSecret({ provider, value })),
                h.button
                  .class("button")
                  .attr("type", "submit")
                  .disabled(h.isRunning(SaveAuthProvider))
                  .children("Save"),
              ),
          );
      };

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("People"),
                h.p
                  .class("page-sub")
                  .children(
                    "Everyone here has their own projects, chats, memory and model sign-ins. Admins also invite people and set up what the deployment shares: sign-in, GitHub and Linear.",
                  ),
              ),
          ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Invite someone"),
                h.p
                  .class("setting-sub")
                  .children(
                    settings?.emailFrom === null || settings === null
                      ? "You get a link to send them. It works once, for 7 days."
                      : "They get an email with a link. You also get the link to send yourself.",
                  ),
              ),
            ),
          h.form
            .class("invite-form")
            .on("submit", Message.SubmittedInvite(), { preventDefault: true })
            .children(
              h.input
                .attr("type", "email")
                .attr("aria-label", "Email address")
                .attr("placeholder", "name@example.com")
                .value(model.email)
                .on("input", ({ value }) => Message.ChangedEmail({ value })),
              h.input
                .attr("aria-label", "Name")
                .attr("placeholder", "Name (optional)")
                .value(model.name)
                .on("input", ({ value }) => Message.ChangedName({ value })),
              h.div
                .class("segmented")
                .attr("role", "radiogroup")
                .attr("aria-label", "Role")
                .children(
                  Role.literals.map((role) =>
                    h.button
                      .key(role)
                      .attr("type", "button")
                      .class("segment", model.role === role && "selected")
                      .attr("role", "radio")
                      .attr("aria-checked", model.role === role ? "true" : "false")
                      .on("click", Message.PickedRole({ role }))
                      .children(role === "admin" ? "Admin" : "Member"),
                  ),
                ),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(model.email.trim() === "" || h.isRunning(InviteMember))
                .children("Invite"),
            ),
          model.error === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(model.error),
          model.invite === null
            ? null
            : h.div
                .class("notice-card")
                .attr("role", "status")
                .children(
                  h.p.children(
                    model.invite.emailed
                      ? `Emailed ${model.invite.email}. You can also send them this link:`
                      : `Send ${model.invite.name} this link. It signs them in as ${model.invite.email}, once, within 7 days:`,
                  ),
                  h.div
                    .class("token-row")
                    .children(
                      h.code.class("token").children(model.invite.link),
                      h.button.class("button").on("click", Message.ClickedCopy()).children("Copy"),
                      h.button.class("button").on("click", Message.ClosedInvite()).children("Done"),
                    ),
                ),
        ),

        h.div
          .class("setting")
          .children(
            h.div
              .class("setting-head")
              .children(
                h.div.children(
                  h.h2.class("setting-title").children(`People (${members.length})`),
                  h.p
                    .class("setting-sub")
                    .children(
                      "Removing someone signs them out everywhere. Their data stays in storage.",
                    ),
                ),
              ),
            h.div.class("setting-list").children(members.map(memberRow)),
          ),

        h.div
          .class("setting")
          .children(
            h.div
              .class("setting-head")
              .children(
                h.div.children(
                  h.h2.class("setting-title").children("Sign-in methods"),
                  h.p
                    .class("setting-sub")
                    .children(
                      "Passkeys always work. GitHub and Google sign in people whose account email matches the one here.",
                    ),
                ),
              ),
            h.div
              .class("setting-row")
              .children(
                h.span.class("setting-row-label").children("Email links"),
                h.span
                  .class("setting-row-meta")
                  .children(
                    settings?.emailFrom == null
                      ? "Off. Set FARSTEP_EMAIL_FROM and deploy to turn on."
                      : `On, from ${settings.emailFrom}`,
                  ),
              ),
            OAuthProvider.literals.map(providerBlock),
            model.providerNotice === null
              ? null
              : h.p.class("save-notice").children(model.providerNotice),
          ),

        settings === null || settings.origins.length === 0
          ? null
          : h.div.class("setting").children(
              h.div
                .class("setting-head")
                .children(
                  h.div.children(
                    h.h2.class("setting-title").children("Addresses"),
                    h.p
                      .class("setting-sub")
                      .children(
                        "Sign-in works only from these web addresses. One is added when an admin opens the app there.",
                      ),
                  ),
                ),
              h.div.class("setting-list").children(
                settings.origins.map((origin) =>
                  h.div
                    .key(origin)
                    .class("setting-row")
                    .children(
                      h.span.class("setting-row-label mono").children(origin),
                      origin === globalThis.location.origin
                        ? h.span.class("setting-row-meta").children("This address")
                        : h.button
                            .class("button")
                            .on("click", Message.ClickedRemoveOrigin({ origin }))
                            .children("Remove"),
                    ),
                ),
              ),
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetMe.layer,
      ListMembers.layer,
      InviteMember.layer,
      NewInviteLink.layer,
      SetMemberRole.layer,
      RemoveMember.layer,
      GetAuthSettings.layer,
      SaveAuthProvider.layer,
      RemoveAuthOrigin.layer,
    ]),
  );
