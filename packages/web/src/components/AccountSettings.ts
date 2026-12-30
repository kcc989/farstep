import type { Credential } from "@farstep/contract/Credential";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMe, ListCredentials, ListPendingMemory } from "../client/Rpc.ts";
import { AppRoute, SettingsPart, SettingsSection } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { AccountPage } from "./Account.ts";
import { ThinkingSection, ToolRules } from "./Controls.ts";
import { CredentialsPage } from "./Credentials.ts";
import { BackupsSection } from "./Backups.ts";
import { UpdateSection } from "./DeploymentUpdate.ts";
import { ConnectionDetails, GeneralPage } from "./General.ts";
import { IntegrationsPage } from "./Integrations.ts";
import { KeysPage } from "./Keys.ts";
import { MemoryPage, MemorySummary } from "./Memory.ts";
import { ModelsPage } from "./Models.ts";
import { PeoplePage } from "./People.ts";
import { PreferencesPage } from "./Preferences.ts";
import { needsRenewal } from "./Sidebar.ts";
import { UsagePage } from "./Usage.ts";
import { LayerFocus } from "./LayerFocus.ts";

const Message = UiSchema.TaggedEnum({
  ClickedSection: { section: SettingsSection },
  ClickedPart: { part: SettingsPart },
  ClickedClose: {},
  ChangedSearch: { value: Schema.String },
  SubmittedSearch: {},
  Navigated: {},
});

type Msg = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Navigation = Router.navigable(AppRoute);

const sections: Record<SettingsSection, { readonly label: string; readonly glyph: IconName }> = {
  general: { label: "General", glyph: "tuning" },
  preferences: { label: "Preferences", glyph: "threads" },
  models: { label: "Models", glyph: "layers" },
  tools: { label: "Tools", glyph: "blocks" },
  shortcuts: { label: "Keyboard shortcuts", glyph: "keyboard" },
  account: { label: "Account", glyph: "person" },
  usage: { label: "Usage", glyph: "chart" },
  team: { label: "Team", glyph: "people" },
};

interface Entry {
  readonly label: string;
  /** Other words that people type for it. */
  readonly words: string;
  readonly to: SettingsSection | SettingsPart;
}

const entry = (to: Entry["to"], label: string, words = ""): Entry => ({ label, words, to });

/** What Search finds: each setting by its name, and by the names it had before. */
const index: ReadonlyArray<Entry> = [
  entry("general", "Appearance", "theme dark light system mode color"),
  entry("general", "How much of the work shows", "detail thinking steps verbose chats"),
  entry("general", "Suggest the next message", "suggestions chats"),
  entry("general", "Notifications", "push alerts this device"),
  entry("general", "Mac app", "download desktop update"),
  entry(
    "general",
    "Updates",
    "update version new upgrade server deployment changelog cloudflare sign in",
  ),
  entry("preferences", "About you", "instructions rules role custom"),
  entry("preferences", "How agents answer", "response style tone concise formal"),
  entry("memory", "Memory", "remember forget facts topics"),
  entry(
    "models",
    "Model accounts",
    "credentials claude chatgpt openrouter antigravity api key subscription",
  ),
  entry("models", "Model list", "default order picker"),
  entry("models", "How long agents think", "effort thinking reasoning"),
  entry("tools", "GitHub", "integrations repositories pull requests"),
  entry("tools", "Other Git hosts", "integrations gitlab github enterprise repositories"),
  entry("tools", "Linear", "integrations issues"),
  entry("tools", "Cloudflare", "integrations deploys"),
  entry("tools", "Run commands", "agent controls permissions bash allow ask"),
  entry("tools", "Change files", "agent controls permissions edit"),
  entry("tools", "Search the web and read pages", "agent controls permissions browse"),
  entry("shortcuts", "Keyboard shortcuts", "keys hotkeys commands"),
  entry("account", "Name and email", "profile"),
  entry("account", "Signed in on", "devices sign out token cli sessions"),
  entry("account", "Passkeys", "touch id face id sign-in security"),
  entry("account", "Connection details", "server address url token cloudflare access"),
  entry("usage", "What is left on each plan", "limits subscription balance credits"),
  entry("usage", "Tokens and cost", "spend price money days projects threads models"),
  entry("usage", "Cloudflare cost", "bill spend"),
  entry("team", "People", "members invite admin"),
  entry("team", "Organization keys", "shared projects api key"),
  entry("team", "Monthly limit", "budget cost spend shared projects"),
  entry("team", "Sign-in methods", "google github oauth email links addresses"),
];

const partHome: Record<SettingsPart, SettingsSection> = {
  memory: "preferences",
};

const isPart = Schema.is(SettingsPart);

const homeOf = (to: Entry["to"]) => (isPart(to) ? partHome[to] : to);

/** Every word typed must be in the name, the other words or the page's name. */
const search = (text: string, admin: boolean) => {
  const typed = text.toLowerCase().split(/\s+/).filter(Boolean);

  return index.filter((item) => {
    if (item.to === "team" && !admin) return false;

    const all = `${item.label} ${item.words} ${sections[homeOf(item.to)].label}`.toLowerCase();

    return typed.every((word) => all.includes(word));
  });
};

/** Shows a page in place of the last one, so Back leaves the window. */
const show = (to: Entry["to"]) => {
  switch (to) {
    case "general":
      return Navigation.General.replace({});
    case "preferences":
      return Navigation.Preferences.replace({});
    case "models":
      return Navigation.Models.replace({});
    case "tools":
      return Navigation.Tools.replace({});
    case "shortcuts":
      return Navigation.Shortcuts.replace({});
    case "usage":
      return Navigation.Usage.replace({});
    case "account":
      return Navigation.Account.replace({});
    case "team":
      return Navigation.Team.replace({});
    case "memory":
      return Navigation.Memory.replace({});
  }
};

const go = (to: Entry["to"]) => show(to).pipe(Command.map(() => Message.Navigated()));

const messageFor = (to: Entry["to"]): Msg =>
  isPart(to) ? Message.ClickedPart({ part: to }) : Message.ClickedSection({ section: to });

/** The account's settings: one window over the page, with a search and its pages at the left. */
export const AccountSettingsWindow = Html.component({
  name: "AccountSettingsWindow",
  props: Schema.Struct({ section: SettingsSection, part: Schema.NullOr(SettingsPart) }),
  model: Schema.Struct({ search: Schema.String }),
  message: Message,
  events: Events,
  queries: {
    me: { query: GetMe, args: () => ({}) },
    credentials: { query: ListCredentials, args: () => ({}) },
    pendingMemory: { query: ListPendingMemory, args: () => ({}) },
  },
})
  .make({
    init: () => ({ search: "" }),
    update: {
      ClickedSection: ($, { section }) => $.evolve({ search: "" }).run(go(section)),
      ClickedPart: ($, { part }) => $.evolve({ search: "" }).run(go(part)),
      ClickedClose: ($) => $.emit(Events.Closed()),
      ChangedSearch: ($, { value }) => $.evolve({ search: value }),
      // Enter opens the first result.
      SubmittedSearch: ($) => {
        const admin = AsyncResult.getOrElse($.queries.me, () => null)?.member.role === "admin";
        const first = $.model.search.trim() === "" ? undefined : search($.model.search, admin)[0];

        return first === undefined ? $.model : $.evolve({ search: "" }).run(go(first.to));
      },
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      const { section, part } = h.props;
      const now = Date.now();
      const admin = AsyncResult.getOrElse(h.queries.me, () => null)?.member.role === "admin";

      const renewals = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      ).filter((credential) => needsRenewal(credential, now)).length;

      const pending = AsyncResult.getOrElse(h.queries.pendingMemory, () => []).length;

      const waiting: Partial<Record<SettingsSection, string>> = {
        models: renewals === 0 ? "" : `${renewals} to renew`,
        preferences: pending === 0 ? "" : `${pending} to review`,
      };

      const tab = (item: SettingsSection) => {
        const note = waiting[item] ?? "";

        return h.button
          .key(item)
          .class("side-row ps-tab", item === section && "selected")
          .attr("type", "button")
          .attr("aria-current", item === section ? "page" : undefined)
          .on("click", Message.ClickedSection({ section: item }))
          .children(
            h.span.class("side-icon").children(icon(h, sections[item].glyph, 17, 1.6)),
            h.span.class("side-label").children(sections[item].label),
            note === ""
              ? null
              : h.span
                  .class("dot-signal")
                  .attr("role", "img")
                  .attr("aria-label", note)
                  .attr("title", note),
          );
      };

      const results = () => {
        const found = search(model.search, admin);

        return found.length === 0
          ? [h.p.key("none").class("st-none").children("No setting has that name.")]
          : found.map((item) =>
              h.button
                .key(`${item.to}-${item.label}`)
                .class("side-row ps-tab st-result")
                .attr("type", "button")
                .on("click", messageFor(item.to))
                .children(
                  h.span.class("st-label").children(item.label),
                  h.span.class("st-sub").children(sections[homeOf(item.to)].label),
                ),
            );
      };

      const page = () => {
        if (part === "memory") return [MemoryPage(h, { key: "memory" })];

        switch (section) {
          case "general":
            return [
              UpdateSection(h, { key: "update" }),
              BackupsSection(h, { key: "backups" }),
              GeneralPage(h, { key: "general" }),
            ];
          case "preferences":
            return [
              PreferencesPage(h, { key: "preferences" }),
              MemorySummary(h, {
                key: "memory-summary",
                onEmit: { Opened: () => Message.ClickedPart({ part: "memory" }) },
              }),
            ];
          case "models":
            return [
              CredentialsPage(h, { key: "credentials" }),
              ModelsPage(h, { key: "models" }),
              ThinkingSection(h, { key: "thinking" }),
            ];
          case "tools":
            return [
              IntegrationsPage(h, { key: "integrations", props: { welcome: false } }),
              ToolRules(h, { key: "rules" }),
            ];
          case "account":
            return [
              AccountPage(h, { key: "account" }),
              ConnectionDetails(h, { key: "connection" }),
            ];
          case "shortcuts":
            return [KeysPage(h, { key: "shortcuts" })];
          case "usage":
            return [UsagePage(h, { key: "usage" })];
          case "team":
            return [PeoplePage(h, { key: "people" })];
        }
      };

      return h.div.class("sheet-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("type", "button")
          .attr("aria-label", "Close")
          .on("click", Message.ClickedClose()),
        h.div
          .class("ps-window st-window")
          .onMount(LayerFocus())
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-labelledby", "st-window-title")
          .children(
            h.div.class("ps-head").children(
              h.h2.class("ps-title").attr("id", "st-window-title").children("Settings"),
              h.button
                .class("icon-button ps-close")
                .attr("type", "button")
                .attr("aria-label", "Close")
                .on("click", Message.ClickedClose())
                .children(icon(h, "close", 17)),
            ),
            h.div.class("ps-nav st-nav").children(
              h.form
                .class("st-search")
                .attr("role", "search")
                .on("submit", Message.SubmittedSearch(), { preventDefault: true })
                .children(
                  icon(h, "search", 16),
                  h.input
                    .attr("aria-label", "Search settings")
                    .attr("placeholder", "Search")
                    .value(model.search)
                    .on("input", ({ value }) => Message.ChangedSearch({ value })),
                ),
              h.nav
                .class("st-tabs")
                .attr("aria-label", "Settings")
                .children(
                  model.search.trim() === ""
                    ? [
                        tab("general"),
                        tab("preferences"),
                        tab("models"),
                        tab("tools"),
                        tab("shortcuts"),
                        h.div.key("line").class("st-line").attr("role", "separator"),
                        tab("account"),
                        tab("usage"),
                        admin ? tab("team") : null,
                      ]
                    : results(),
                ),
            ),
            h.div
              .key(part ?? section)
              .class("ps-body st-body")
              .children(
                part === null
                  ? null
                  : h.button
                      .class("st-back")
                      .attr("type", "button")
                      .on("click", Message.ClickedSection({ section }))
                      .children(icon(h, "back", 15, 2), sections[section].label),
                ...page(),
              ),
          ),
      );
    },
  })
  .pipe(Component.provide([GetMe.layer, ListCredentials.layer, ListPendingMemory.layer]));
