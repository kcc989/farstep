import { DeploymentSecret } from "@farstep/contract/Cloudflare";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteDeploymentSecret,
  ListDeploymentSecrets,
  SaveDeploymentSecret,
} from "../client/Rpc.ts";
import { Dropdown } from "./Dropdown.ts";

const Draft = Schema.Struct({
  secret: DeploymentSecret,
  mode: Schema.Literals(["add", "replace", "remove"]),
});

const Message = UiSchema.TaggedEnum({
  Opened: { draft: Draft },
  Closed: {},
  Changed: { secret: DeploymentSecret },
  ChangedValue: { value: Schema.String },
  Submitted: {},
  Failed: { error: Schema.String },
});

const action = { add: "Save", replace: "Replace", remove: "Remove from Farstep" };

const scope = ({ repository, worker }: DeploymentSecret) => `${repository} · ${worker}`;

export const DeploymentSecrets = Html.component({
  name: "DeploymentSecrets",
  props: Schema.Struct({ projectId: ProjectId, repositories: Schema.Array(Schema.String) }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft),
    value: Schema.String,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    secrets: {
      query: ListDeploymentSecrets,
      args: ({ props }) => ({ projectId: props.projectId }),
    },
  },
})
  .make({
    init: () => ({ draft: null, value: "", notice: null }),
    update: {
      Opened: ($, { draft }) => $.evolve({ draft, value: "", notice: null }),
      Closed: ($) => $.evolve({ draft: null, value: "", notice: null }),
      Changed: ($, { secret }) => $.evolve({ draft: { mode: "add", secret }, notice: null }),
      ChangedValue: ($, { value }) => $.evolve({ value }),
      Failed: ($, { error }) => $.evolve({ notice: error }),
      Submitted: ($) => {
        const { draft, value } = $.model;

        if (draft === null) return $.model;

        const { mode } = draft;

        const secret = {
          ...draft.secret,
          worker: draft.secret.worker.trim(),
          name: draft.secret.name.trim(),
        };

        const payload = { projectId: $.props.projectId, ...secret };

        if (mode === "remove") {
          return $.evolve({ notice: null }).run(
            DeleteDeploymentSecret.make(payload).pipe(
              Command.match({
                onSuccess: () => Message.Closed(),
                onFailure: () => Message.Failed({ error: "Not removed. Try again." }),
              }),
            ),
          );
        }

        if (!AsyncResult.isSuccess($.queries.secrets)) return $.model;

        if (
          mode === "add" &&
          $.queries.secrets.value.some(
            (saved) =>
              saved.repository === secret.repository &&
              saved.worker === secret.worker &&
              saved.name === secret.name,
          )
        )
          return $.evolve({ notice: "This binding already exists. Choose Replace to change it." });

        if (!$.props.repositories.includes(secret.repository))
          return $.evolve({ notice: "Choose a repository in this project." });

        if (!/^[a-z0-9-]+$/.test(secret.worker))
          return $.evolve({
            notice: "Use the exact Worker name, with lowercase letters, digits or hyphens.",
          });

        if (!/^[A-Z_][A-Z0-9_]*$/.test(secret.name))
          return $.evolve({
            notice:
              "Use uppercase letters, digits and underscores. Start with a letter or underscore.",
          });

        if (value.length === 0) return $.evolve({ notice: "Enter the secret value." });

        return $.evolve({ notice: null, value: "" }).run(
          SaveDeploymentSecret.make({ ...payload, value }).pipe(
            Command.match({
              onSuccess: () => Message.Closed(),
              onFailure: (error) =>
                Message.Failed({
                  error:
                    error instanceof Invalid
                      ? error.message
                      : "Not saved. Enter the value again and retry.",
                }),
            }),
          ),
        );
      },
    },
    view: (h, { draft, value, notice }) => {
      const { repositories } = h.props;

      const secrets = AsyncResult.getOrElse(
        h.queries.secrets,
        (): ReadonlyArray<DeploymentSecret> => [],
      );

      const busy = h.isRunning(SaveDeploymentSecret) || h.isRunning(DeleteDeploymentSecret);

      const form = ({ secret, mode }: typeof Draft.Type) =>
        h.form
          .class("github-form")
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            mode === "add"
              ? [
                  h.div.class("field").children(
                    h.span.class("field-label small").children("Repository"),
                    Dropdown(h, {
                      key: "repository",
                      props: {
                        label: "Repository",
                        options: repositories.map((slug) => ({ label: slug, value: slug })),
                        value: secret.repository,
                        disabled: busy,
                      },
                      onEmit: {
                        Picked: ({ value: repository }) =>
                          Message.Changed({ secret: { ...secret, repository } }),
                      },
                    }),
                  ),
                  h.label.class("field").children(
                    h.span.class("field-label small").children("Exact Worker name (lowercase)"),
                    h.input
                      .class("mono")
                      .attr("autocomplete", "off")
                      .attr("spellcheck", "false")
                      .attr("placeholder", "notes-api")
                      .disabled(busy)
                      .value(secret.worker)
                      .on("input", ({ value: worker }) =>
                        Message.Changed({ secret: { ...secret, worker } }),
                      ),
                  ),
                  h.label.class("field").children(
                    h.span.class("field-label small").children("Binding name (uppercase)"),
                    h.input
                      .class("mono")
                      .attr("autocomplete", "off")
                      .attr("spellcheck", "false")
                      .attr("placeholder", "MAIL_API_KEY")
                      .disabled(busy)
                      .value(secret.name)
                      .on("input", ({ value: name }) =>
                        Message.Changed({ secret: { ...secret, name } }),
                      ),
                  ),
                ]
              : h.p
                  .class("setting-sub")
                  .children(
                    `${mode === "remove" ? "Remove" : "Replace"} ${secret.name} for ${scope(secret)}?`,
                  ),
            mode === "remove"
              ? h.p
                  .class("setting-sub")
                  .children(
                    "This stops Farstep from sending the secret. Also delete it from the Worker in Cloudflare.",
                  )
              : h.label.class("field").children(
                  h.span
                    .class("field-label small")
                    .children(mode === "replace" ? "New value" : "Value"),
                  h.input
                    .class("mono")
                    .attr("type", "password")
                    .attr("autocomplete", "off")
                    .disabled(busy)
                    .value(value)
                    .on("input", ({ value: text }) => Message.ChangedValue({ value: text })),
                ),
            h.div
              .class("button-row")
              .children(
                h.button
                  .class("button button-primary")
                  .attr("type", "submit")
                  .disabled(busy)
                  .children(action[mode]),
                h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .disabled(busy)
                  .on("click", Message.Closed())
                  .children("Cancel"),
              ),
          );

      return h.div.class("setting").children(
        h.h2.class("setting-title").children("Production Worker secrets"),
        h.p
          .class("setting-sub")
          .children(
            "Farstep applies each secret on the next production upload of that Worker from the selected repository. Previews never get these values.",
          ),
        AsyncResult.isFailure(h.queries.secrets)
          ? h.p.class("bad").children("Could not load production secrets.")
          : null,
        secrets.length === 0
          ? null
          : h.div.class("set-list").children(
              secrets.map((secret) =>
                h.div
                  .key(JSON.stringify(secret))
                  .class("deploy-row")
                  .children(
                    h.div
                      .class("deploy-main")
                      .children(
                        h.span.class("set-row-name mono").children(secret.name),
                        h.span.class("deploy-state deployment-scope").children(scope(secret)),
                      ),
                    h.button
                      .class("button button-quiet button-small")
                      .attr("type", "button")
                      .disabled(draft !== null)
                      .on("click", Message.Opened({ draft: { mode: "replace", secret } }))
                      .children("Replace"),
                    h.button
                      .class("button button-quiet button-small")
                      .attr("type", "button")
                      .disabled(draft !== null)
                      .on("click", Message.Opened({ draft: { mode: "remove", secret } }))
                      .children("Remove"),
                  ),
              ),
            ),
        draft !== null
          ? form(draft)
          : repositories.length === 0
            ? h.p.class("setting-sub").children("Add a repository to set up production secrets.")
            : h.div.class("button-row").children(
                h.button
                  .class("button")
                  .attr("type", "button")
                  .disabled(!AsyncResult.isSuccess(h.queries.secrets))
                  .on(
                    "click",
                    Message.Opened({
                      draft: {
                        mode: "add",
                        secret: { repository: repositories[0] ?? "", worker: "", name: "" },
                      },
                    }),
                  )
                  .children("Add a production secret"),
              ),
        notice === null ? null : h.p.class("bad").attr("role", "alert").children(notice),
      );
    },
  })
  .pipe(
    Component.provide([
      ListDeploymentSecrets.layer,
      SaveDeploymentSecret.layer,
      DeleteDeploymentSecret.layer,
    ]),
  );
