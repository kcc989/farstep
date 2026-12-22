import { type Credential, Provider, TEAM_PROVIDERS } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import type { TeamSpend } from "@farstep/contract/Usage";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteCredential,
  GetMe,
  GetTeamSpend,
  ListTeamCredentials,
  SetTeamLimit,
} from "../client/Rpc.ts";
import { money, providerLogo, providerName } from "../ui/View.ts";
import { AuthFlow, statusOf, statusView } from "./Credentials.ts";

/** The sign-in that is open: for a key that stopped working, or for a new one. */
const Connecting = Schema.Struct({
  provider: Provider,
  /** The key to replace, or "" for a new one. */
  renew: Schema.String,
  attempt: Schema.Number,
});

const Message = UiSchema.TaggedEnum({
  ClickedConnect: { provider: Provider, renew: Schema.String },
  ClosedConnect: {},
  ClickedRemove: { id: Schema.String },
  CancelledRemove: {},
  ConfirmedRemove: { id: Schema.String },
  Removed: { error: Schema.NullOr(Schema.String) },
  ChangedLimit: { value: Schema.String },
  SubmittedLimit: {},
  ClickedNoLimit: {},
  SavedLimit: { error: Schema.NullOr(Schema.String) },
});

type H = Html.H<typeof Message.Type>;

const providerAbout = (provider: Provider) =>
  provider === "anthropic-key"
    ? "Claude models, billed to your organization's API credits."
    : "Any model, billed to your organization's OpenRouter account.";

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const saveLimit = (limitUsd: number | null) =>
  SetTeamLimit.make({ limitUsd }).pipe(
    Command.match({
      onSuccess: () => Message.SavedLimit({ error: null }),
      onFailure: () => Message.SavedLimit({ error: "The limit was not saved." }),
    }),
  );

const spendRows = (h: H, spend: TeamSpend) => {
  const people = spend.people.toSorted((a, b) => b.costUsd - a.costUsd);
  const share = spend.limitUsd === null ? null : Math.min(1, spend.totalUsd / spend.limitUsd);

  return [
    h.div
      .key("total")
      .class("setting-row org-total")
      .children(
        h.div
          .class("org-total-head")
          .children(
            h.span.class("setting-row-label").children(monthName(spend.month)),
            h.span
              .class("org-total-value")
              .children(
                spend.limitUsd === null
                  ? money(spend.totalUsd)
                  : `${money(spend.totalUsd)} of ${money(spend.limitUsd)}`,
              ),
          ),
        share === null
          ? null
          : h.div
              .class("plan-meter")
              .attr("role", "img")
              .attr("aria-label", `${Math.round(share * 100)}% of the limit used`)
              .children(
                h.div
                  .class("plan-meter-fill", share >= 0.75 && "low")
                  .attr("style", `width: ${Math.round(share * 100)}%`),
              ),
      ),
    ...people.map((person) =>
      h.div
        .key(person.userId ?? "none")
        .class("setting-row")
        .children(
          h.span.class("setting-row-label").children(person.name),
          h.span.class("setting-row-meta").children(money(person.costUsd)),
        ),
    ),
  ];
};

/** Settings > Organization (admins): the keys, cost and limit of all shared projects. */
export const OrganizationPage = Html.component({
  name: "OrganizationPage",
  model: Schema.Struct({
    connecting: Schema.NullOr(Connecting),
    confirmRemove: Schema.NullOr(Schema.String),
    keyError: Schema.NullOr(Schema.String),
    /** The limit as typed; null until the person types. */
    limit: Schema.NullOr(Schema.String),
    limitNotice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    me: { query: GetMe, args: () => ({}) },
    keys: { query: ListTeamCredentials, args: () => ({}) },
    spend: {
      query: GetTeamSpend,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.me, () => null)?.member.role === "admin" ? {} : undefined,
    },
  },
})
  .make({
    init: () => ({
      connecting: null,
      confirmRemove: null,
      keyError: null,
      limit: null,
      limitNotice: null,
    }),
    update: {
      ClickedConnect: ($, { provider, renew }) =>
        $.evolve({
          connecting: { provider, renew, attempt: ($.model.connecting?.attempt ?? 0) + 1 },
          keyError: null,
        }),
      ClosedConnect: ($) => $.evolve({ connecting: null }),
      ClickedRemove: ($, { id }) => $.evolve({ confirmRemove: id, keyError: null }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: null }),
      ConfirmedRemove: ($, { id }) =>
        $.evolve({ confirmRemove: null }).run(
          DeleteCredential.make({ credentialId: CredentialId.make(id), team: true }).pipe(
            Command.match({
              onSuccess: () => Message.Removed({ error: null }),
              onFailure: () => Message.Removed({ error: "The key was not removed." }),
            }),
          ),
        ),
      Removed: ($, { error }) => $.evolve({ keyError: error }),
      ChangedLimit: ($, { value }) => $.evolve({ limit: value, limitNotice: null }),
      SubmittedLimit: ($) => {
        const typed = ($.model.limit ?? "").trim();
        const limitUsd = Number(typed);

        if (typed === "" || !Number.isFinite(limitUsd) || limitUsd <= 0)
          return $.evolve({ limitNotice: "Type an amount in US dollars, such as 200." });

        return $.run(saveLimit(limitUsd));
      },
      ClickedNoLimit: ($) => $.run(saveLimit(null)),
      SavedLimit: ($, { error }) =>
        error === null
          ? $.evolve({ limit: null, limitNotice: "Saved" })
          : $.evolve({ limitNotice: error }),
    },
    view: (h, model) => {
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;

      const keys: ReadonlyArray<Credential> = AsyncResult.getOrElse(h.queries.keys, () => []);
      const spend = AsyncResult.getOrElse(h.queries.spend, () => null);
      const now = Date.now();

      if (me !== null && me.role !== "admin")
        return h.section
          .class("page settings-page")
          .children(
            h.h1.class("page-title").children("Organization"),
            h.p.class("muted").children("Only an admin of this deployment can see this page."),
          );

      const signIn = (provider: Provider, renew: string) => {
        const open = model.connecting;

        return open === null || open.provider !== provider || open.renew !== renew
          ? null
          : AuthFlow(h, {
              key: `team-${provider}-${renew}-${open.attempt}`,
              props: {
                provider,
                label: providerName[provider],
                renew,
                method: "browser",
                team: true,
                attempt: open.attempt,
              },
              onEmit: {
                Closed: () => Message.ClosedConnect(),
                Finished: () => Message.ClosedConnect(),
                Retry: () => Message.ClickedConnect({ provider, renew }),
              },
            });
      };

      const card = (provider: Provider, key: Credential | null) => {
        const id = key?.id ?? "";
        const flow = signIn(provider, id);
        const works = key !== null && key.status !== "failed";

        const removing = key !== null && model.confirmRemove === key.id;

        return h.div
          .key(key?.id ?? `new-${provider}`)
          .class("cred-card", flow !== null && "active")
          .children(
            h.div.class("cred-head").children(
              providerLogo(h, provider),
              h.div
                .class("cred-name")
                .children(
                  h.div.class("cred-title").children(providerName[provider]),
                  h.div.class("cred-sub").children(providerAbout(provider)),
                ),
              h.div.class("cred-side").children(
                h.div.class("cred-side-row").children(
                  key === null ? null : statusView(h, statusOf(key, now)),
                  works || flow !== null
                    ? null
                    : h.button
                        .class("button button-primary button-small")
                        .attr("type", "button")
                        .on("click", Message.ClickedConnect({ provider, renew: id }))
                        .children(key === null ? "Add key" : "Replace key"),
                  key === null || removing
                    ? null
                    : h.button
                        .class("button button-quiet button-small")
                        .attr("type", "button")
                        .on("click", Message.ClickedRemove({ id: key.id }))
                        .children("Remove"),
                ),
              ),
            ),
            removing
              ? h.div.class("cred-flow").children(
                  h.p
                    .class("cred-text")
                    .children(
                      "Shared projects that run on this key stop until they get another model.",
                    ),
                  h.div.class("button-row").children(
                    h.button
                      .class("button button-danger button-small")
                      .attr("type", "button")
                      .on("click", Message.ConfirmedRemove({ id: key.id }))
                      .children("Remove key"),
                    h.button
                      .class("button button-quiet button-small")
                      .attr("type", "button")
                      .on("click", Message.CancelledRemove())
                      .children("Keep"),
                  ),
                )
              : null,
            flow,
          );
      };

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Organization"),
                h.p
                  .class("page-sub")
                  .children(
                    "Shared projects run on the keys here, and your organization pays for them. They never use one person's sign-in.",
                  ),
              ),
          ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Organization keys"),
                h.p
                  .class("setting-sub")
                  .children(
                    "API keys only. A Claude, ChatGPT or Google subscription is for one person and cannot be shared.",
                  ),
              ),
            ),
          h.div.class("cred-list").children(
            TEAM_PROVIDERS.flatMap((provider) => {
              const saved = keys.filter((key) => key.provider === provider);

              return saved.length === 0
                ? [card(provider, null)]
                : saved.map((key) => card(provider, key));
            }),
          ),
          model.keyError === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(model.keyError),
        ),

        h.div
          .class("setting")
          .children(
            h.div
              .class("setting-head")
              .children(
                h.div.children(
                  h.h2.class("setting-title").children("Cost of shared projects"),
                  h.p
                    .class("setting-sub")
                    .children("This month, by the person who asked for the work."),
                ),
              ),
            spend === null
              ? h.p.class("muted").children("Reading the cost…")
              : h.div.class("setting-list").children(spendRows(h, spend)),
          ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Monthly limit"),
                h.p
                  .class("setting-sub")
                  .children(
                    "One limit for all shared projects. Threads show a notice at 75% and 90%. At the limit, shared projects stop until the next month (UTC) or until you raise it.",
                  ),
              ),
            ),
          h.form
            .class("invite-form")
            .on("submit", Message.SubmittedLimit(), { preventDefault: true })
            .children(
              h.input
                .attr("inputmode", "decimal")
                .attr("aria-label", "Monthly limit in US dollars")
                .attr("placeholder", "No limit")
                .value(
                  model.limit ??
                    (spend === null || spend.limitUsd === null ? "" : String(spend.limitUsd)),
                )
                .on("input", ({ value }) => Message.ChangedLimit({ value })),
              h.span.class("muted").children("US dollars a month"),
              h.button
                .class("button")
                .attr("type", "submit")
                .disabled(model.limit === null || h.isRunning(SetTeamLimit))
                .children("Save"),
              spend === null || spend.limitUsd === null
                ? null
                : h.button
                    .class("button button-quiet")
                    .attr("type", "button")
                    .on("click", Message.ClickedNoLimit())
                    .children("Remove limit"),
            ),
          model.limitNotice === null
            ? null
            : h.p.class("save-notice").attr("role", "status").children(model.limitNotice),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetMe.layer,
      ListTeamCredentials.layer,
      GetTeamSpend.layer,
      SetTeamLimit.layer,
      DeleteCredential.layer,
    ]),
  );
