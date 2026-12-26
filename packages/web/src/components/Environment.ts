import {
  DEFAULT_SIZE,
  Environment,
  NetworkAccess,
  NetworkSecret,
  parseEnv,
  SIZE_LABEL,
} from "@farstep/contract/Environment";
import { ProjectId } from "@farstep/contract/Ids";
import { DEFAULT_POLICY, hostProblem, isHost } from "@farstep/contract/Network";
import { Project } from "@farstep/contract/Project";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetProject, ListEnvironments, SaveEnvironment, UpdateProject } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { segments, settingsRow, toggle } from "../ui/Settings.ts";
import { PreviewKeys } from "./Preview.ts";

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

/**
 * The setup that an agent changed after a yes on a card, and what a new project has in its place.
 * There is nothing to set here: a part shows while it differs, with a way back.
 */
const Setup = Schema.Literals(["size", "setupScript"]);

type Setup = typeof Setup.Type;

const DEFAULTS: Readonly<Record<Setup, Partial<Environment>>> = {
  size: { size: DEFAULT_SIZE },
  setupScript: { setupScript: "" },
};

const Network = Schema.Struct({
  network: NetworkAccess,
  packageManagers: Schema.Boolean,
  webPages: Schema.Boolean,
  allowedHosts: Schema.Array(Schema.String),
});

type Network = typeof Network.Type;

const networkOf = (environment: Environment | null): Network => {
  const { allowedHosts, network, packageManagers, webPages } = environment ?? DEFAULT_POLICY;

  return { network, packageManagers, webPages, allowedHosts };
};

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
  /** The parts of the setup that go back to the defaults on Save. */
  back: Schema.Array(Setup),
  /** null: not edited, so a change from elsewhere, such as a host allowed on a card, stays. */
  envVars: Schema.NullOr(Schema.String),
  network: Schema.NullOr(Network),
  /** The host being typed. */
  host: Schema.String,
  /** Why the typed host was not added. */
  hostProblem: Schema.NullOr(Schema.String),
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

const draftOf = (environment: Environment | null): Draft => ({
  back: [],
  envVars: null,
  network: null,
  host: "",
  hostProblem: null,
  github: environment?.secrets.some(isGithub) ?? false,
  secrets: environment?.secrets.filter((secret) => !isGithub(secret)) ?? [],
  values: [],
  editing: null,
  secret: emptySecret,
  notice: null,
});

const Message = UiSchema.TaggedEnum({
  ClickedBack: { part: Setup },
  ChangedEnvVars: { value: Schema.String },
  ChangedNetwork: { network: Network },
  ChangedHost: { value: Schema.String },
  SubmittedHost: {},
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
  Saved: { environment: Schema.NullOr(Environment) },
  Linked: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const typedHosts = (draft: Draft) =>
  draft.host
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((host) => host !== "");

/** The network as the page shows it, with the host that is typed but not added yet. */
const networkWithHost = (draft: Draft, environment: Environment | null): Network => {
  const network = draft.network ?? networkOf(environment);

  return {
    ...network,
    allowedHosts: [...new Set([...network.allowedHosts, ...typedHosts(draft).filter(isHost)])],
  };
};

const NETWORK_LABELS = [
  ["none", "None"],
  ["limited", "Limited"],
  ["full", "Full"],
] as const satisfies ReadonlyArray<readonly [NetworkAccess, string]>;

const NETWORK_NOTE: Readonly<Record<NetworkAccess, string>> = {
  none: "Agents reach only the project's code, their model and the hosts of secrets.",
  limited:
    "Agents reach the project's code, their model, the hosts of secrets and the hosts that you add.",
  full: "Agents reach every address. Secrets still go only to their own hosts.",
};

/** What differs from a new project: its name, what holds, and its code when it has some. */
const changedParts = (
  environment: Environment,
): ReadonlyArray<{
  readonly part: Setup;
  readonly title: string;
  readonly text: string;
  readonly code: string | null;
}> => {
  const script = environment.setupScript.trim();

  return [
    ...(environment.size === DEFAULT_SIZE
      ? []
      : [
          {
            part: "size" as const,
            title: "Workspace size",
            text: SIZE_LABEL[environment.size],
            code: null,
          },
        ]),
    ...(script === ""
      ? []
      : [
          {
            part: "setupScript" as const,
            title: "Setup script",
            text: "Runs in each new workspace, before the agent works.",
            code: script,
          },
        ]),
  ];
};

const networkEditor = (h: H, network: Network, host: string, problem: string | null) => {
  const change = (part: Partial<Network>) =>
    Message.ChangedNetwork({ network: { ...network, ...part } });

  return h.div.class("setting").children(
    h.div
      .class("setting-head")
      .children(
        h.div.children(
          h.h2.class("setting-title").children("Network access"),
          h.p.class("setting-sub").children(NETWORK_NOTE[network.network]),
        ),
      ),
    segments(h, "Network access", NETWORK_LABELS, network.network, (value) =>
      change({ network: value }),
    ),
    ...(network.network === "limited"
      ? [
          h.div
            .key("hosts")
            .class("host-chips")
            .children(
              network.allowedHosts.map((item) =>
                h.span
                  .key(item)
                  .class("chip")
                  .children(
                    item,
                    h.button
                      .class("chip-remove")
                      .attr("type", "button")
                      .attr("aria-label", `Remove ${item}`)
                      .on(
                        "click",
                        change({
                          allowedHosts: network.allowedHosts.filter((other) => other !== item),
                        }),
                      )
                      .children(icon(h, "close", 12, 2)),
                  ),
              ),
              h.form
                .key("add")
                .class("host-add")
                .on("submit", Message.SubmittedHost(), { preventDefault: true })
                .children(
                  h.input
                    .class("mono")
                    .attr("aria-label", "Add a host")
                    .attr("placeholder", "api.example.com")
                    .attr("autocomplete", "off")
                    .attr("spellcheck", "false")
                    .value(host)
                    .on("input", ({ value }) => Message.ChangedHost({ value })),
                  h.button.class("button").attr("type", "submit").children("Add host"),
                ),
            ),
          problem === null
            ? null
            : h.p.key("host-problem").class("bad small").attr("role", "alert").children(problem),
          h.div.key("more").children(
            settingsRow(
              h,
              {
                label: "Package managers",
                sub: "Download from npm, PyPI, Docker Hub and others.",
              },
              toggle(
                h,
                "Package managers",
                network.packageManagers,
                change({ packageManagers: !network.packageManagers }),
              ),
            ),
            settingsRow(
              h,
              {
                label: "Web pages of other hosts",
                sub: "Only to read a page that you, a search or another page named.",
              },
              toggle(
                h,
                "Web pages of other hosts",
                network.webPages,
                change({ webPages: !network.webPages }),
              ),
            ),
          ),
        ]
      : []),
  );
};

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
      ClickedBack: ($, { part }) => $.evolve({ back: (back) => [...back, part] }),
      ChangedEnvVars: ($, { value }) => $.evolve({ envVars: value, notice: null }),
      ChangedNetwork: ($, { network }) => $.evolve({ network }),
      ChangedHost: ($, { value }) => $.evolve({ host: value, hostProblem: null }),
      SubmittedHost: ($) => {
        const problem = hostProblem(typedHosts($.model));

        // What was typed stays, so a person can correct it.
        if (problem !== null) return $.evolve({ hostProblem: problem });

        return $.evolve({ network: networkWithHost($.model, $.props.environment), host: "" });
      },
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

        if (!/^[A-Z][A-Z0-9_]*$/.test(name) || !isHost(host) || value === "")
          return $.evolve({
            notice: "A secret needs a NAME, a host such as api.example.com and a value.",
          });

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
        const envVars = $.model.envVars ?? environment?.envVars ?? "";

        if (parseEnv(envVars).errors.length > 0)
          return $.evolve({ notice: "Correct the variables first" });

        const typed = $.model.host.trim() !== "";
        const network = networkWithHost($.model, environment);
        const problem = hostProblem(typedHosts($.model));

        // The field shows only for Limited.
        if (network.network === "limited" && problem !== null)
          return $.evolve({ notice: "Correct the hosts first", hostProblem: problem });

        return $.evolve({
          notice: null,
          host: "",
          network: typed ? network : $.model.network,
        }).run(
          SaveEnvironment.make({
            id: environment === null ? null : environment.id,
            projectId: $.props.project.id,
            name: environment?.name ?? $.props.project.name,
            size: environment?.size ?? DEFAULT_SIZE,
            setupScript: environment?.setupScript ?? "",
            envVars,
            ...network,
            ...Object.assign({}, ...$.model.back.map((part) => DEFAULTS[part])),
            secrets: [...($.model.github ? githubSecrets : []), ...$.model.secrets],
            secretValues: values,
          }).pipe(
            Command.match({
              onSuccess: (saved) => Message.Saved({ environment: saved }),
              onFailure: () => Message.Saved({ environment: null }),
            }),
          ),
        );
      },
      Saved: ($, { environment }) => {
        if (environment === null) return $.evolve({ notice: "Could not save" });

        // What was typed while the save ran stays.
        const next = $.evolve({
          notice: "Saved",
          values: [],
          back: [],
          envVars: (value) => (value === environment.envVars ? null : value),
          network: (value) => (Equal.equals(value, networkOf(environment)) ? null : value),
        });

        if ($.props.project.environmentId === environment.id) return next;

        return next.run(
          UpdateProject.make({
            projectId: $.props.project.id,
            environmentId: environment.id,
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

      const parts = (h.props.environment === null ? [] : changedParts(h.props.environment)).filter(
        ({ part }) => !model.back.includes(part),
      );

      const envVars = model.envVars ?? h.props.environment?.envVars ?? "";
      const problems = parseEnv(envVars).errors;

      const saving = h.isRunning(SaveEnvironment) || h.isRunning(UpdateProject);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("Environment"),
              h.p
                .class("page-sub")
                .children(
                  "Agents work in a container of their own, and set it up themselves. You can also ask for a change in the project chat.",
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

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Secrets"),
                h.p
                  .class("setting-sub")
                  .children("Keys that Farstep adds to requests to one host."),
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

        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Variables"),
                h.p
                  .class("setting-sub")
                  .children(
                    "One NAME=value on each line. Agents can read them, so put a key in Secrets.",
                  ),
              ),
            ),
          h.textarea
            .class("mono")
            .attr("rows", String(Math.max(4, envVars.split("\n").length)))
            .attr("spellcheck", "false")
            .attr("aria-label", "Variables")
            .attr("placeholder", "LOG_LEVEL=debug")
            .value(envVars)
            .on("input", ({ value }) => Message.ChangedEnvVars({ value })),
          problems.map((problem) => h.p.key(problem).class("bad small").children(problem)),
        ),

        networkEditor(
          h,
          model.network ?? networkOf(h.props.environment),
          model.host,
          model.hostProblem,
        ),

        parts.map(({ code, part, text, title }) =>
          h.div
            .key(part)
            .class("setting")
            .children(
              h.div.class("setting-line").children(
                h.div
                  .class("in-force-text")
                  .children(
                    h.h2.class("setting-title").children(title),
                    h.span.class("setting-sub").children(text),
                  ),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .attr("aria-label", `${title}: use the default`)
                  .on("click", Message.ClickedBack({ part }))
                  .children(part === "setupScript" ? "Remove" : "Use the default"),
              ),
              code === null ? null : h.pre.class("setup-code").children(code),
            ),
        ),

        h.props.project.deploys === true
          ? PreviewKeys(h, { key: "previews", props: { projectId: h.props.project.id } })
          : null,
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
