import {
  DEFAULT_SIZE,
  Environment,
  NetworkAccess,
  NetworkSecret,
  parseEnv,
  SIZE_LABEL,
  WorkspaceSize,
} from "@farstep/contract/Environment";
import { EnvironmentId, ProjectId } from "@farstep/contract/Ids";
import { PACKAGE_MANAGER_HOSTS } from "@farstep/contract/Network";
import { Project } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ClearSetupCache,
  GetProject,
  GetSetupCache,
  ListEnvironments,
  SaveEnvironment,
  UpdateProject,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { Dropdown } from "./Dropdown.ts";

/** The GitHub token is one secret to the owner, two to the proxy: git over HTTPS and the REST API. */
const GITHUB = "GITHUB_TOKEN";

const githubSecrets: ReadonlyArray<NetworkSecret> = [
  {
    name: GITHUB,
    host: "github.com",
    header: "authorization",
    template: "Basic {basic:x-access-token}",
  },
  {
    name: "GITHUB_TOKEN_API",
    host: "api.github.com",
    header: "authorization",
    template: "Bearer {secret}",
  },
];

const isGithub = (secret: NetworkSecret) => secret.name.startsWith(GITHUB);

const SecretDraft = Schema.Struct({
  name: Schema.String,
  host: Schema.String,
  header: Schema.String,
  template: Schema.String,
  value: Schema.String,
});

const emptySecret: typeof SecretDraft.Type = {
  name: "",
  host: "",
  header: "authorization",
  template: "Bearer {secret}",
  value: "",
};

const Draft = Schema.Struct({
  name: Schema.String,
  size: WorkspaceSize,
  setup: Schema.String,
  envVars: Schema.String,
  network: NetworkAccess,
  packageManagers: Schema.Boolean,
  webPages: Schema.Boolean,
  /** The package-manager list is shown. */
  showList: Schema.Boolean,
  hosts: Schema.Array(Schema.String),
  hostDraft: Schema.String,
  github: Schema.Boolean,
  secrets: Schema.Array(NetworkSecret),
  /** New values by secret name. Names left out keep their stored value. */
  values: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  /** null: no editor open; "": a new secret; otherwise the name being replaced. */
  editing: Schema.NullOr(Schema.String),
  secret: SecretDraft,
  notice: Schema.NullOr(Schema.String),
});

type Draft = typeof Draft.Type;

const WEB_PAGES_NOTE =
  "Agents can read a page that you, a search or a page they read named. Commands and the browser reach only the hosts above, and package managers are for downloads only.";

const draftOf = (environment: Environment | null): Draft => ({
  name: environment?.name ?? "Default",
  size: environment?.size ?? DEFAULT_SIZE,
  setup: environment?.setupScript ?? "",
  envVars: environment?.envVars ?? "",
  network: environment?.network ?? "limited",
  packageManagers: environment?.packageManagers ?? true,
  webPages: environment?.webPages ?? true,
  showList: false,
  hosts: environment?.allowedHosts ?? [],
  hostDraft: "",
  github: environment?.secrets.some(isGithub) ?? false,
  secrets: environment?.secrets.filter((secret) => !isGithub(secret)) ?? [],
  values: [],
  editing: null,
  secret: emptySecret,
  notice: null,
});

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  PickedSize: { size: WorkspaceSize },
  ChangedSetup: { value: Schema.String },
  ChangedEnvVars: { value: Schema.String },
  PickedNetwork: { network: NetworkAccess },
  ToggledPackageManagers: { on: Schema.Boolean },
  ToggledWebPages: { on: Schema.Boolean },
  ToggledList: {},
  ChangedHostDraft: { value: Schema.String },
  SubmittedHost: {},
  ClickedRemoveHost: { host: Schema.String },
  ClickedAddSecret: {},
  ClickedReplace: { name: Schema.String },
  ClickedRemoveSecret: { name: Schema.String },
  ChangedSecret: {
    field: Schema.Literals(["name", "host", "header", "template", "value"]),
    value: Schema.String,
  },
  SubmittedSecret: {},
  ClosedSecret: {},
  ClickedDiscard: {},
  ClickedSave: {},
  Saved: { id: Schema.NullOr(Schema.String) },
  Linked: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const lineCount = (text: string) => Math.max(1, text.split("\n").length);

const codeEditor = (
  h: H,
  options: {
    readonly text: string;
    readonly label: string;
    readonly placeholder: string;
    readonly onInput: (value: string) => Msg;
  },
) => {
  const lines = Math.max(5, lineCount(options.text));

  return h.div.class("code-editor").children(
    h.div
      .class("code-gutter")
      .attr("aria-hidden", "true")
      .children(
        Array.from({ length: lines }, (_, index) =>
          h.span.key(String(index)).children(String(index + 1)),
        ),
      ),
    h.textarea
      .class("code-input")
      .attr("rows", String(lines))
      .attr("spellcheck", "false")
      .attr("aria-label", options.label)
      .attr("placeholder", options.placeholder)
      .value(options.text)
      .on("input", ({ value }) => options.onInput(value)),
  );
};

const networkLabel: Record<NetworkAccess, string> = {
  none: "None",
  limited: "Limited",
  full: "Full",
};

const networkNote: Record<NetworkAccess, string> = {
  none: "No internet. Only GitHub, the agent's own model service and network-secret hosts.",
  limited: "GitHub, the model service, network-secret hosts and the hosts below.",
  full: "Any host. Network secrets still go only to their own hosts.",
};

const packageHostCount = PACKAGE_MANAGER_HOSTS.reduce((sum, group) => sum + group.hosts.length, 0);

const CacheMessage = UiSchema.TaggedEnum({ ClickedRebuild: {}, Cleared: {} });

const formatBytes = (bytes: number) =>
  bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6
      ? `${Math.round(bytes / 1e6)} MB`
      : `${Math.max(1, Math.round(bytes / 1e3))} KB`;

const formatAge = (at: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));

  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes} min ago`;

  const hours = Math.round(minutes / 60);

  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
};

/** The setup cache of a saved environment: when it was built, and a way to drop it. */
const SetupCacheRow = Html.component({
  name: "SetupCacheRow",
  props: Schema.Struct({ environmentId: Schema.String }),
  model: Schema.Struct({}),
  message: CacheMessage,
  queries: {
    cache: {
      query: GetSetupCache,
      args: ({ props }) => ({ environmentId: EnvironmentId.make(props.environmentId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {
      ClickedRebuild: ($) =>
        $.run(
          ClearSetupCache.make({ environmentId: EnvironmentId.make($.props.environmentId) }).pipe(
            Command.match({
              onSuccess: () => CacheMessage.Cleared(),
              onFailure: () => CacheMessage.Cleared(),
            }),
          ),
        ),
      Cleared: ($) => $.model,
    },
    view: (h) => {
      const status = AsyncResult.match(h.queries.cache, {
        onInitial: () => "Checking the setup cache",
        onFailure: () => "The setup cache could not be read.",
        onSuccess: ({ value }) =>
          value === null
            ? "No setup cache yet. The next new container runs the script and saves what it installs."
            : `Setup cache built ${formatAge(value.builtAt)}, ${formatBytes(value.bytes)}. New containers restore it and skip the script.`,
      });

      const cached = AsyncResult.match(h.queries.cache, {
        onInitial: () => false,
        onFailure: () => false,
        onSuccess: ({ value }) => value !== null,
      });

      return h.div
        .class("cache-row")
        .children(
          h.span.class("setting-sub").children(status),
          cached
            ? h.button
                .class("button button-small")
                .disabled(h.isRunning(ClearSetupCache))
                .on("click", CacheMessage.ClickedRebuild())
                .children("Rebuild")
            : null,
        );
    },
  })
  .pipe(Component.provide([GetSetupCache.layer, ClearSetupCache.layer]));

const secretEditor = (h: H, draft: Draft) => {
  const replacing = draft.editing !== null && draft.editing !== "";

  const input = (
    name: "name" | "host" | "header" | "template" | "value",
    label: string,
    placeholder: string,
    options?: { readonly secret?: boolean; readonly mono?: boolean },
  ) =>
    h.label.class("field").children(
      h.span.class("field-label small").children(label),
      h.input
        .class(options?.mono === false ? undefined : "mono")
        .attr("type", options?.secret === true ? "password" : "text")
        .attr("autocomplete", "off")
        .attr("placeholder", placeholder)
        .value(draft.secret[name])
        .on("input", ({ value }) => Message.ChangedSecret({ field: name, value })),
    );

  return h.form
    .class("secret-editor")
    .on("submit", Message.SubmittedSecret(), { preventDefault: true })
    .children(
      replacing
        ? h.div.class("secret-editor-title mono").children(draft.editing)
        : h.div
            .class("secret-editor-grid")
            .children(
              input("name", "Name", "NPM_TOKEN"),
              input("host", "Host", "registry.npmjs.org"),
              input("header", "Header", "authorization"),
              input("template", "Value template", "Bearer {secret}"),
            ),
      input("value", replacing ? "New value" : "Value", "Paste the secret", { secret: true }),
      h.div.class("button-row end").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClosedSecret())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .children(replacing ? "Replace" : "Add secret"),
      ),
    );
};

const secretRow = (
  h: H,
  options: {
    readonly name: string;
    readonly host: string;
    readonly set: boolean;
    readonly pending: boolean;
    readonly removable: boolean;
  },
) =>
  h.div
    .key(options.name)
    .class("secret-row")
    .children(
      h.span.class("secret-name mono").children(options.name),
      h.span.class("secret-host mono").children(options.host),
      h.span
        .class("secret-value mono", !options.set && "unset")
        .children(options.pending ? "new value" : options.set ? "••••••••" : "Not set"),
      h.div.class("secret-actions").children(
        h.button
          .class("button button-quiet button-small")
          .on("click", Message.ClickedReplace({ name: options.name }))
          .children(options.set ? "Replace" : "Add"),
        options.removable
          ? h.button
              .class("button button-quiet button-small")
              .on("click", Message.ClickedRemoveSecret({ name: options.name }))
              .children("Remove")
          : null,
      ),
    );

const withValue = (draft: Draft, name: string, value: string) => [
  ...draft.values.filter((item) => item.name !== name),
  { name, value },
];

const EnvironmentEditor = Html.component({
  name: "EnvironmentEditor",
  props: Schema.Struct({ project: Project, environment: Schema.NullOr(Environment) }),
  model: Draft,
  message: Message,
})
  .make({
    init: ($) => draftOf($.props.environment),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      PickedSize: ($, { size }) => $.evolve({ size }),
      ChangedSetup: ($, { value }) => $.evolve({ setup: value }),
      ChangedEnvVars: ($, { value }) => $.evolve({ envVars: value }),
      PickedNetwork: ($, { network }) => $.evolve({ network }),
      ToggledPackageManagers: ($, { on }) => $.evolve({ packageManagers: on }),
      ToggledWebPages: ($, { on }) => $.evolve({ webPages: on }),
      ToggledList: ($) => $.evolve({ showList: (shown) => !shown }),
      ChangedHostDraft: ($, { value }) => $.evolve({ hostDraft: value }),
      SubmittedHost: ($) => {
        const added = $.model.hostDraft
          .split(/[\s,]+/)
          .map((host) => host.trim().toLowerCase())
          .filter((host) => host !== "" && !$.model.hosts.includes(host));

        return $.evolve({ hosts: (hosts) => [...hosts, ...new Set(added)], hostDraft: "" });
      },
      ClickedRemoveHost: ($, { host }) =>
        $.evolve({ hosts: (hosts) => hosts.filter((item) => item !== host) }),
      ClickedAddSecret: ($) => $.evolve({ editing: "", secret: emptySecret }),
      ClickedReplace: ($, { name }) =>
        $.evolve({ editing: name, secret: { ...emptySecret, name } }),
      ClickedRemoveSecret: ($, { name }) =>
        $.evolve({
          secrets: (secrets) => secrets.filter((secret) => secret.name !== name),
          values: (values) => values.filter((item) => item.name !== name),
        }),
      ChangedSecret: ($, { field, value }) =>
        $.evolve({ secret: (secret) => ({ ...secret, [field]: value }) }),
      SubmittedSecret: ($) => {
        const { editing, secret } = $.model;
        const value = secret.value.trim();

        if (editing === null) return $.model;

        if (editing === GITHUB) {
          if (value === "") return $.model;

          return $.evolve({
            github: true,
            values: withValue($.model, GITHUB, value),
            editing: null,
            secret: emptySecret,
          });
        }

        if (editing !== "") {
          if (value === "") return $.model;

          return $.evolve({
            values: withValue($.model, editing, value),
            editing: null,
            secret: emptySecret,
          });
        }

        const name = secret.name.trim().toUpperCase();
        const host = secret.host.trim().toLowerCase();

        if (!/^[A-Z][A-Z0-9_]*$/.test(name) || host === "" || value === "")
          return $.evolve({ notice: "A secret needs a NAME, a host and a value." });

        return $.evolve({
          secrets: (secrets) => [
            ...secrets.filter((item) => item.name !== name),
            {
              name,
              host,
              header: secret.header.trim() || "authorization",
              template: secret.template.trim() || "{secret}",
            },
          ],
          values: withValue($.model, name, value),
          editing: null,
          secret: emptySecret,
          notice: null,
        });
      },
      ClosedSecret: ($) => $.evolve({ editing: null, secret: emptySecret }),
      ClickedDiscard: ($) => $.set(draftOf($.props.environment)),
      ClickedSave: ($) => {
        const values: Record<string, string> = {};

        for (const { name, value } of $.model.values) {
          if (name === GITHUB) {
            values[GITHUB] = value;
            values["GITHUB_TOKEN_API"] = value;
          } else {
            values[name] = value;
          }
        }

        const environment = $.props.environment;

        if (parseEnv($.model.envVars).errors.length > 0)
          return $.evolve({ notice: "Fix the environment variables first" });

        return $.evolve({ notice: null }).run(
          SaveEnvironment.make({
            id: environment === null ? null : environment.id,
            projectId: $.props.project.id,
            name: $.model.name.trim() || "Default",
            size: $.model.size,
            setupScript: $.model.setup,
            envVars: $.model.envVars,
            network: $.model.network,
            packageManagers: $.model.packageManagers,
            webPages: $.model.webPages,
            allowedHosts: $.model.hosts,
            secrets: [...($.model.github ? githubSecrets : []), ...$.model.secrets],
            secretValues: values,
          }).pipe(
            Command.match({
              onSuccess: (saved) => Message.Saved({ id: saved.id }),
              onFailure: () => Message.Saved({ id: null }),
            }),
          ),
        );
      },
      Saved: ($, { id }) => {
        if (id === null) return $.evolve({ notice: "Could not save" });

        const next = $.evolve({ notice: "Saved", values: [] });

        if ($.props.project.environmentId === id) return next;

        return next.run(
          UpdateProject.make({
            projectId: $.props.project.id,
            environmentId: EnvironmentId.make(id),
          }).pipe(
            Command.match({
              onSuccess: () => Message.Linked({ ok: true }),
              onFailure: () => Message.Linked({ ok: false }),
            }),
          ),
        );
      },
      Linked: ($, { ok }) =>
        $.evolve({ notice: ok ? "Saved" : "Saved, but not linked to this project" }),
    },
    view: (h, model) => {
      const pending = (name: string) => model.values.some((item) => item.name === name);
      const envErrors = parseEnv(model.envVars).errors;

      const saving = h.isRunning(SaveEnvironment) || h.isRunning(UpdateProject);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children(`${model.name.trim() || "Default"} environment`),
              h.p
                .class("page-sub")
                .children(
                  "A template for every container in this project. Changes apply to new containers.",
                ),
            ),
          h.div.class("button-row").children(
            model.notice === null ? null : h.span.class("save-notice").children(model.notice),
            h.button.class("button").on("click", Message.ClickedDiscard()).children("Discard"),
            h.button
              .class("button button-primary")
              .disabled(saving)
              .on("click", Message.ClickedSave())
              .children(saving ? "Saving" : "Save"),
          ),
        ),

        h.div.class("field-pair").children(
          h.label.class("field").children(
            h.span.class("field-label").children("Workspace size"),
            Dropdown(h, {
              key: "size",
              props: {
                label: "Workspace size",
                options: WorkspaceSize.literals.map((size) => ({
                  value: size,
                  label: `${SIZE_LABEL[size]}${size === DEFAULT_SIZE ? " (default)" : ""}`,
                })),
                value: model.size,
              },
              onEmit: {
                Picked: ({ value }) =>
                  Message.PickedSize({
                    size: WorkspaceSize.literals.find((size) => size === value) ?? DEFAULT_SIZE,
                  }),
              },
            }),
            h.span
              .class("setting-sub")
              .children(
                "Larger workspaces cost more. A workspace takes a new size at its next start.",
              ),
          ),
          h.label.class("field").children(
            h.span.class("field-label").children("Name"),
            h.input.value(model.name).on("input", ({ value }) => Message.ChangedName({ value })),
          ),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Setup script"),
                h.p
                  .class("setting-sub")
                  .children(
                    "Runs with bash in the repository after a fresh clone, before the agent starts. What it installs is cached for two days when it finishes within five minutes.",
                  ),
              ),
            ),
          codeEditor(h, {
            text: model.setup,
            label: "Setup script",
            placeholder: "bun install --frozen-lockfile",
            onInput: (value) => Message.ChangedSetup({ value }),
          }),
          h.props.environment === null
            ? null
            : SetupCacheRow(h, {
                key: h.props.environment.id,
                props: { environmentId: h.props.environment.id },
              }),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Environment variables"),
                h.p
                  .class("setting-sub")
                  .children(
                    "One NAME=value per line, in .env format. Set in every command the agent runs, not in the setup script.",
                  ),
              ),
            ),
          codeEditor(h, {
            text: model.envVars,
            label: "Environment variables",
            placeholder: "NODE_ENV=development\nLOG_LEVEL=debug",
            onInput: (value) => Message.ChangedEnvVars({ value }),
          }),
          envErrors.length === 0
            ? h.p
                .class("setting-sub")
                .children(
                  "Agents can read these values. Put keys and tokens in a network secret instead.",
                )
            : h.ul
                .class("env-errors bad")
                .children(envErrors.map((error) => h.li.key(error).children(error))),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Network access"),
                h.p.class("setting-sub").children(networkNote[model.network]),
              ),
            ),
          h.div
            .class("segmented")
            .attr("role", "radiogroup")
            .attr("aria-label", "Network access")
            .children(
              NetworkAccess.literals.map((value) =>
                h.button
                  .key(value)
                  .class("segment", model.network === value && "selected")
                  .attr("role", "radio")
                  .attr("aria-checked", model.network === value ? "true" : "false")
                  .on("click", Message.PickedNetwork({ network: value }))
                  .children(networkLabel[value]),
              ),
            ),
          model.network !== "limited"
            ? null
            : h.div.class("network-limited").children(
                h.label.class("check-row").children(
                  h.input
                    .attr("type", "checkbox")
                    .prop("checked", model.packageManagers)
                    .on("change", ({ checked }) => Message.ToggledPackageManagers({ on: checked })),
                  h.span.children("Allow package managers"),
                  h.button
                    .class("link-button small")
                    .attr("aria-expanded", model.showList ? "true" : "false")
                    .on("click", Message.ToggledList())
                    .children(
                      model.showList ? "Hide the list" : `See the ${packageHostCount} hosts`,
                    ),
                ),
                model.showList
                  ? h.div.class("host-groups").children(
                      PACKAGE_MANAGER_HOSTS.map((group) =>
                        h.div
                          .key(group.name)
                          .class("host-group")
                          .children(
                            h.span.class("host-group-name small").children(group.name),
                            h.span
                              .class("host-group-hosts mono small")
                              .children(group.hosts.join("  ")),
                          ),
                      ),
                    )
                  : null,
                h.span.class("field-label").children("Allowed hosts"),
                h.div.class("host-chips").children(
                  model.hosts.map((host) =>
                    h.span
                      .key(host)
                      .class("chip")
                      .children(
                        host,
                        h.button
                          .class("chip-remove")
                          .attr("aria-label", `Remove ${host}`)
                          .on("click", Message.ClickedRemoveHost({ host }))
                          .children(icon(h, "close", 12, 2)),
                      ),
                  ),
                  h.form
                    .class("host-add")
                    .on("submit", Message.SubmittedHost(), { preventDefault: true })
                    .children(
                      h.input
                        .class("chip-input")
                        .attr("aria-label", "Add a host")
                        .attr("placeholder", "Add a host, *.example.com")
                        .value(model.hostDraft)
                        .on("input", ({ value }) => Message.ChangedHostDraft({ value })),
                    ),
                ),
                h.label.class("check-row").children(
                  h.input
                    .attr("type", "checkbox")
                    .prop("checked", model.webPages)
                    .on("change", ({ checked }) => Message.ToggledWebPages({ on: checked })),
                  h.span.children("Read web pages of other hosts"),
                ),
                h.p.class("muted small").children(WEB_PAGES_NOTE),
              ),
        ),

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Network secrets"),
                h.p
                  .class("setting-sub")
                  .children("Added to requests by the proxy, after they leave the container."),
              ),
              h.button
                .class("button")
                .on("click", Message.ClickedAddSecret())
                .children("Add secret"),
            ),
          h.div
            .class("lock-note")
            .children(
              icon(h, "lock", 15),
              h.span.children(
                "Secret values never enter the container, so an agent cannot read or leak them.",
              ),
            ),
          model.editing === "" ? secretEditor(h, model) : null,
          h.div.class("secret-list").children(
            secretRow(h, {
              name: GITHUB,
              host: "github.com, api.github.com",
              set: model.github,
              pending: pending(GITHUB),
              removable: false,
            }),
            model.editing === GITHUB ? secretEditor(h, model) : null,
            model.secrets.flatMap((secret) => [
              secretRow(h, {
                name: secret.name,
                host: secret.host,
                set: true,
                pending: pending(secret.name),
                removable: true,
              }),
              model.editing === secret.name ? secretEditor(h, model) : null,
            ]),
          ),
          model.github
            ? null
            : h.p
                .class("setting-sub")
                .children("Add a GitHub token so threads can clone, push and open pull requests."),
        ),
      );
    },
  })
  .pipe(Component.provide([SaveEnvironment.layer, UpdateProject.layer]));

const PageMessage = UiSchema.TaggedEnum({});

export const EnvironmentPage = Html.component({
  name: "EnvironmentPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: PageMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    environments: { query: ListEnvironments, args: () => ({}) },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) => {
      const loading = h.section
        .class("page settings-page")
        .children(h.p.class("page-loading").children("Loading environment"));

      return AsyncResult.match(h.queries.project, {
        onInitial: () => loading,
        onFailure: () =>
          h.section
            .class("page settings-page")
            .children(h.p.class("bad").children("This project could not be loaded.")),
        onSuccess: ({ value: project }) =>
          AsyncResult.match(h.queries.environments, {
            onInitial: () => loading,
            onFailure: () =>
              h.section
                .class("page settings-page")
                .children(h.p.class("bad").children("Environments could not be loaded.")),
            onSuccess: ({ value: environments }) => {
              const environment =
                environments.find((item) => item.id === project.environmentId) ?? null;

              return EnvironmentEditor(h, {
                key: `${project.id}-${environment?.id ?? "new"}`,
                props: { project, environment },
              });
            },
          }),
      });
    },
  })
  .pipe(Component.provide([GetProject.layer, ListEnvironments.layer]));
