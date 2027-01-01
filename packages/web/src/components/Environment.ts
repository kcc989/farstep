import {
  DEFAULT_SIZE,
  Environment,
  NetworkAccess,
  NetworkSecret,
  parseEnv,
  SIZE_LABEL,
} from "@farstep/contract/Environment";
import { ProjectId } from "@farstep/contract/Ids";
import { DEFAULT_POLICY } from "@farstep/contract/Network";
import { Project } from "@farstep/contract/Project";
import { headersOf, hostProblem, hostsOf, valueProblem } from "@farstep/contract/Secrets";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Change,
  forgetForm,
  heldForm,
  holdForm,
  keepForm,
  readForm,
  stillHolds,
} from "../client/Forms.ts";
import { isLoading } from "../client/Loading.ts";
import { GetProject, ListEnvironments, SaveEnvironment, UpdateProject } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { newSecret, secretDraft, SecretDraft, secretFields, secretOf } from "../ui/SecretForm.ts";
import { segments, settingsRow, toggle } from "../ui/Settings.ts";
import { DeploymentSecrets } from "./DeploymentSecrets.ts";
import { PreviewKeys } from "./Preview.ts";
import { loadFailed, PROJECT_GONE, lastGood } from "./LoadFailed.ts";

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

const Draft = Schema.Struct({
  /** The parts of the setup that go back to the defaults on Save. */
  back: Schema.Array(Setup),
  /** null: not edited, so a change from elsewhere, such as a host allowed on a card, stays. */
  envVars: Schema.NullOr(Schema.String),
  network: Schema.NullOr(Network),
  /** The host being typed. */
  host: Schema.String,
  /** Why it cannot be added. */
  hostProblem: Schema.NullOr(Schema.String),
  github: Schema.Boolean,
  secrets: Schema.Array(NetworkSecret),
  /** The secrets as they were saved when this draft began. */
  saved: Schema.Array(NetworkSecret),
  /** New values by key (`headersOf`). Keys left out keep their stored value. */
  values: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  /** null: no editor open; "": a new secret; otherwise the name of the one being changed. */
  editing: Schema.NullOr(Schema.String),
  secret: SecretDraft,
  /** The GitHub token being typed. */
  token: Schema.String,
  /** What is wrong in the open editor. */
  problem: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});

type Draft = typeof Draft.Type;

const newDraft = (environment: Environment | null): Draft => ({
  back: [],
  envVars: null,
  network: null,
  host: "",
  hostProblem: null,
  github: environment?.secrets.some(isGithub) ?? false,
  secrets: environment?.secrets.filter((secret) => !isGithub(secret)) ?? [],
  saved: environment?.secrets ?? [],
  values: [],
  editing: null,
  secret: newSecret,
  token: "",
  problem: null,
  notice: null,
});

/** What stays in the browser when the window closes. No secret is in it. */
const Kept = Schema.Struct({
  envVars: Schema.NullOr(Schema.String),
  network: Schema.optional(Change(Network)),
  host: Schema.String,
});

/** The secrets, with the values that are typed and not saved: only for as long as the page. */
const Held = Schema.Struct({
  github: Schema.Boolean,
  secrets: Draft.fields.secrets,
  saved: Draft.fields.saved,
  values: Draft.fields.values,
  editing: Draft.fields.editing,
  secret: SecretDraft,
  token: Schema.String,
});

const formOf = (projectId: string) => `environment.${projectId}`;

/** What is saved, with what the person typed and did not save on top. */
const draftOf = (projectId: string, environment: Environment | null): Draft => {
  const fresh = newDraft(environment);
  const kept = readForm(formOf(projectId), Kept);
  const held = heldForm(formOf(projectId), Held);
  const same = held !== null && Equal.equals(held.saved, fresh.saved);

  return {
    ...fresh,
    ...(kept === null
      ? undefined
      : {
          envVars: kept.envVars,
          network: stillHolds(kept.network, networkOf(environment)) ?? null,
          host: kept.host,
        }),
    // An agent can add a secret too: a list from before that would take it out again.
    ...(same
      ? held
      : held?.editing === ""
        ? { editing: held.editing, secret: held.secret }
        : undefined),
  };
};

/** Whether Save has something to do. */
const isChanged = (draft: Draft, environment: Environment | null) =>
  draft.back.length > 0 ||
  draft.values.length > 0 ||
  draft.host.trim() !== "" ||
  (draft.envVars !== null && draft.envVars !== (environment?.envVars ?? "")) ||
  (draft.network !== null && !Equal.equals(draft.network, networkOf(environment))) ||
  draft.github !== draft.saved.some(isGithub) ||
  !Equal.equals(
    draft.secrets,
    draft.saved.filter((secret) => !isGithub(secret)),
  );

const Message = UiSchema.TaggedEnum({
  ClickedBack: { part: Setup },
  ChangedEnvVars: { value: Schema.String },
  ChangedNetwork: { network: Network },
  ChangedHost: { value: Schema.String },
  SubmittedHost: {},
  ClickedAddSecret: {},
  ClickedEditSecret: { name: Schema.String },
  ClickedRemoveSecret: { name: Schema.String },
  ChangedSecret: { draft: SecretDraft },
  ChangedToken: { value: Schema.String },
  SubmittedSecret: {},
  ClosedSecret: {},
  ClickedDiscard: {},
  ClickedSave: {},
  Saved: { environment: Schema.NullOr(Environment) },
  Linked: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/**
 * The network as the page shows it, with the host that is typed but not added yet, or why that host
 * cannot be added. While its field is not on the page, a wrong one is left out.
 */
const networkWithHost = (draft: Draft, environment: Environment | null) => {
  const network = draft.network ?? networkOf(environment);

  const typed = draft.host
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((host) => host !== "" && !network.allowedHosts.includes(host));

  const problem = hostProblem(typed);

  if (problem !== null) return { network, problem: network.network === "limited" ? problem : null };

  return {
    network: { ...network, allowedHosts: [...new Set([...network.allowedHosts, ...typed])] },
    problem: null,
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
            : h.p.key("problem").class("bad small").attr("role", "alert").children(problem),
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
  const { editing, problem, secret, token } = draft;

  return h.form
    .key("editor")
    .class("secret-editor")
    .on("submit", Message.SubmittedSecret(), { preventDefault: true })
    .children(
      editing === "" ? null : h.div.class("secret-editor-title mono").children(editing),
      editing === GITHUB
        ? h.label.class("field").children(
            h.span.class("field-label small").children("Token"),
            h.input
              .class("mono")
              .attr("type", "password")
              .attr("autocomplete", "off")
              .attr("placeholder", "Paste the token")
              .value(token)
              .on("input", ({ value }) => Message.ChangedToken({ value })),
          )
        : secretFields(h, secret, (next) => Message.ChangedSecret({ draft: next }), {
            named: editing === "",
            stored: editing !== "",
          }),
      h.div.class("button-row end").children(
        problem === null
          ? null
          : h.span.class("secret-problem bad").attr("role", "alert").children(problem),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClosedSecret())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .children(editing === "" ? "Add" : "Done"),
      ),
    );
};

const secretRow = (
  h: H,
  options: {
    readonly name: string;
    readonly hosts: ReadonlyArray<string>;
    readonly set: boolean;
    readonly pending: boolean;
    readonly removable: boolean;
  },
) =>
  h.div
    .key(options.name)
    .class("secret-row")
    .children(
      h.div
        .class("secret-what")
        .children(
          h.span.class("secret-name mono").children(options.name),
          h.div
            .class("secret-hosts")
            .children(
              options.hosts.map((host) =>
                h.span.key(host).class("secret-host mono").children(host),
              ),
            ),
        ),
      h.span
        .class("secret-value mono", !options.set && "unset")
        .children(options.pending ? "new value" : options.set ? "••••••••" : "Not set"),
      h.div.class("secret-actions").children(
        h.button
          .class("icon-button")
          .attr("type", "button")
          .attr("aria-label", `Edit ${options.name}`)
          .attr("title", options.set ? "Edit" : "Add")
          .on("click", Message.ClickedEditSecret({ name: options.name }))
          .children(icon(h, options.set ? "pen" : "plus", 15)),
        options.removable
          ? h.button
              .class("icon-button")
              .attr("type", "button")
              .attr("aria-label", `Remove ${options.name}`)
              .attr("title", "Remove")
              .on("click", Message.ClickedRemoveSecret({ name: options.name }))
              .children(icon(h, "trash", 15))
          : null,
      ),
    );

const withValue = (values: Draft["values"], name: string, value: string) => [
  ...values.filter((item) => item.name !== name),
  { name, value },
];

type Props = { readonly project: Project; readonly environment: Environment | null };

/** Keeps what is typed and not saved, in case the window closes. */
const keepText = ({ envVars, host, network }: Draft, { project, environment }: Props) => {
  const from = networkOf(environment);
  const typed = envVars === (environment?.envVars ?? "") ? null : envVars;
  const to = Equal.equals(network, from) ? null : network;

  return typed === null && to === null && host === ""
    ? forgetForm(formOf(project.id))
    : keepForm(formOf(project.id), Kept, {
        envVars: typed,
        host,
        network: to === null ? undefined : { from, to },
      });
};

const holdSecrets = (draft: Draft, { project }: Props) => {
  const { github, secrets, saved, values, editing, secret, token } = draft;

  return holdForm(formOf(project.id), { github, secrets, saved, values, editing, secret, token });
};

type Editor = Component.Step<Draft, Msg, never> & { readonly props: Props };

const editText = ($: Editor, change: Partial<Draft>) => {
  const draft = { ...$.model, ...change, notice: null };

  return $.set(draft).run(keepText(draft, $.props));
};

const editSecrets = ($: Editor, change: Partial<Draft>) => {
  const draft = { ...$.model, ...change };

  return $.set(draft).run(holdSecrets(draft, $.props));
};

const EnvironmentEditor = Html.component({
  name: "EnvironmentEditor",
  props: Schema.Struct({ project: Project, environment: Schema.NullOr(Environment) }),
  model: Draft,
  message: Message,
})
  .make({
    init: ($) => draftOf($.props.project.id, $.props.environment),
    update: {
      ClickedBack: ($, { part }) => $.evolve({ back: (back) => [...back, part] }),
      ChangedEnvVars: ($, { value }) => editText($, { envVars: value }),
      ChangedNetwork: ($, { network }) => editText($, { network }),
      ChangedHost: ($, { value }) => editText($, { host: value, hostProblem: null }),
      SubmittedHost: ($) => {
        const { network, problem } = networkWithHost($.model, $.props.environment);

        return problem === null
          ? editText($, { network, host: "", hostProblem: null })
          : $.evolve({ hostProblem: problem });
      },
      ClickedAddSecret: ($) =>
        editSecrets($, { editing: "", secret: newSecret, token: "", problem: null }),
      ClickedEditSecret: ($, { name }) => {
        const saved = $.model.secrets.find((secret) => secret.name === name);

        return editSecrets($, {
          editing: name,
          secret: saved === undefined ? newSecret : secretDraft(saved),
          token: "",
          problem: null,
        });
      },
      ClickedRemoveSecret: ($, { name }) => {
        const gone = $.model.secrets.filter((secret) => secret.name === name).flatMap(headersOf);

        return editSecrets($, {
          editing: $.model.editing === name ? null : $.model.editing,
          secrets: $.model.secrets.filter((secret) => secret.name !== name),
          values: $.model.values.filter((item) => !gone.some(({ key }) => key === item.name)),
        });
      },
      ChangedSecret: ($, { draft }) => editSecrets($, { secret: draft, problem: null }),
      ChangedToken: ($, { value }) => editSecrets($, { token: value, problem: null }),
      SubmittedSecret: ($) => {
        const { editing, secret, token } = $.model;
        const closed = { editing: null, secret: newSecret, token: "", problem: null, notice: null };

        if (editing === null) return $.model;

        if (editing === GITHUB) {
          const problem = valueProblem(token);

          return problem === null
            ? editSecrets($, {
                ...closed,
                github: true,
                values: withValue($.model.values, GITHUB, token.trim()),
              })
            : editSecrets($, { problem });
        }

        // Its value is stored, or it waits for Save in `values`.
        const before = $.model.secrets.find((item) => item.name === editing) ?? null;
        const made = secretOf(secret, before);

        if ("problem" in made) return editSecrets($, { problem: made.problem });

        const { name } = made.secret;

        if (
          editing === "" &&
          ($.model.secrets.some((item) => item.name === name) || isGithub(made.secret))
        )
          return editSecrets($, {
            problem: `${name} is there already. Edit it, or give another name.`,
          });

        return editSecrets($, {
          ...closed,
          secrets:
            before === null
              ? [...$.model.secrets, made.secret]
              : $.model.secrets.map((item) => (item.name === name ? made.secret : item)),
          values: Object.entries(made.values).reduce(
            (all, [key, value]) => withValue(all, key, value),
            $.model.values,
          ),
        });
      },
      ClosedSecret: ($) =>
        editSecrets($, { editing: null, secret: newSecret, token: "", problem: null }),
      ClickedDiscard: ($) => {
        const draft = newDraft($.props.environment);

        return $.set(draft).run(
          forgetForm(formOf($.props.project.id)),
          holdSecrets(draft, $.props),
        );
      },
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
        const { network, problem } = networkWithHost($.model, environment);

        if (problem !== null)
          return $.evolve({ notice: "Correct the hosts first", hostProblem: problem });

        return $.evolve({
          notice: null,
          host: "",
          hostProblem: null,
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
        const { envVars, network } = $.model;

        const draft: Draft = {
          ...$.model,
          notice: "Saved",
          values: [],
          saved: environment.secrets,
          back: [],
          envVars: envVars === environment.envVars ? null : envVars,
          network: Equal.equals(network, networkOf(environment)) ? null : network,
        };

        const props = { project: $.props.project, environment };
        const next = $.set(draft).run(keepText(draft, props), holdSecrets(draft, props));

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
      const idle = saving || !isChanged(model, h.props.environment);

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
            h.button
              .class("button")
              .disabled(idle)
              .on("click", Message.ClickedDiscard())
              .children("Discard"),
            h.button
              .class("button button-primary")
              .disabled(idle)
              .on("click", Message.ClickedSave())
              .children(saving ? "Saving" : "Save"),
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
                  .children(
                    "Requests to the websites you add go through a proxy that adds the secret.",
                  ),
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
              hosts: ["github.com", "api.github.com"],
              set: model.github,
              pending: pending(GITHUB),
              removable: false,
            }),
            model.editing === GITHUB ? secretEditor(h, model) : null,
            model.secrets.flatMap((secret) => [
              secretRow(h, {
                name: secret.name,
                hosts: hostsOf(secret),
                set: true,
                pending: headersOf(secret).some(({ key }) => pending(key)),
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
                    "One NAME=value on each line. Agents can read them, so put a key in Network secrets.",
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
          ? DeploymentSecrets(h, {
              key: "production",
              props: {
                projectId: h.props.project.id,
                repositories: h.props.project.repositories.map(({ slug }) => slug),
              },
            })
          : null,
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

      return AsyncResult.match(lastGood(h.queries.project), {
        onInitial: () => loading,
        onFailure: (failure) =>
          h.section
            .class("page settings-page")
            .children(loadFailed(h, failure, "This project did not load", PROJECT_GONE)),
        onSuccess: ({ value: project }) => {
          if (isLoading(h.queries.project)) return loading;

          return AsyncResult.match(lastGood(h.queries.environments), {
            onInitial: () => loading,
            onFailure: (failure) =>
              h.section
                .class("page settings-page")
                .children(loadFailed(h, failure, "The environment did not load")),
            onSuccess: ({ value: environments }) => {
              const environment =
                environments.find((item) => item.id === project.environmentId) ?? null;

              return EnvironmentEditor(h, {
                key: `${project.id}-${environment?.id ?? "new"}`,
                props: { project, environment },
              });
            },
          });
        },
      });
    },
  })
  .pipe(Component.provide([GetProject.layer, ListEnvironments.layer]));
