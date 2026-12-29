import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import type { Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
import { ListDevices, ListProjects, RevokeDevice, SetAgentProjects } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { settingsRow, settingsSection, toggle } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";

/** The projects that an agent can get: a chat outside projects is none. */
export const givable = (projects: ReadonlyArray<Project>) =>
  projects
    .filter(({ kind }) => kind !== "conversation")
    .toSorted((a, b) => a.name.localeCompare(b.name));

/** The ids with this one added, or taken out. */
export const flipped = (ids: ReadonlyArray<ProjectId>, id: ProjectId) =>
  ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];

/** A switch for each project. */
export const projectSwitches = <Msg>(
  h: Html.H<Msg>,
  projects: ReadonlyArray<Project>,
  picked: ReadonlyArray<ProjectId>,
  flip: (id: ProjectId) => Msg,
) =>
  h.div
    .class("agent-projects")
    .attr("role", "group")
    .attr("aria-label", "Projects")
    .children(
      projects.map(({ id, name }) =>
        settingsRow(h, { key: id, label: name }, toggle(h, name, picked.includes(id), flip(id))),
      ),
    );

const Message = UiSchema.TaggedEnum({
  ToggledHow: {},
  ClickedCopy: { text: Schema.String },
  ToggledProjects: { id: Schema.String, now: Schema.Array(ProjectId) },
  Flipped: { id: ProjectId },
  ClickedSave: {},
  Saved: { error: Schema.NullOr(Schema.String) },
  ClickedDisconnect: { id: Schema.String },
});

const CopyText = Command.make(
  "farstep/CopyAgentText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const saved = Command.match({
  onSuccess: () => Message.Saved({ error: null }),
  onFailure: (error) =>
    Message.Saved({
      error: error instanceof Invalid ? error.message : "Could not save. Try again.",
    }),
});

/** In Settings > Account: the agents outside Farstep that may give work to projects here. */
export const OutsideAgentsSection = Html.component({
  name: "OutsideAgentsSection",
  /** Where an agent connects. */
  props: Schema.Struct({ address: Schema.String }),
  model: Schema.Struct({
    how: Schema.Boolean,
    /** The agent whose projects are open, and the ones picked now. */
    open: Schema.NullOr(Schema.String),
    picked: Schema.Array(ProjectId),
    notice: Schema.NullOr(Schema.String),
    copied: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    devices: { query: ListDevices, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
  },
})
  .make({
    init: () => ({ how: false, open: null, picked: [], notice: null, copied: null }),
    update: {
      ToggledHow: ($) => $.evolve({ how: (on) => !on, copied: null }),
      ClickedCopy: ($, { text }) =>
        $.evolve({ copied: text }).run(CopyText.make({ text }).pipe(Command.asNoop)),
      ToggledProjects: ($, { id, now }) =>
        $.evolve({ open: (open) => (open === id ? null : id), picked: now, notice: null }),
      Flipped: ($, { id }) => $.evolve({ picked: (ids) => flipped(ids, id), notice: null }),
      ClickedSave: ($) =>
        $.model.open === null
          ? $.model
          : $.run(
              SetAgentProjects.make({
                deviceId: $.model.open,
                projectIds: $.model.picked,
              }).pipe(saved),
            ),
      Saved: ($, { error }) =>
        error === null ? $.evolve({ open: null, notice: null }) : $.evolve({ notice: error }),
      ClickedDisconnect: ($, { id }) => $.run(RevokeDevice.make({ deviceId: id }).pipe(saved)),
    },
    view: (h, model) => {
      const { address } = h.props;

      if (isLoading(h.queries.projects, h.queries.devices))
        return settingsSection(h, "Outside agents", h.p.class("st-note").children("Loading"));

      const projects = givable(AsyncResult.getOrElse(h.queries.projects, () => []));

      const agents = AsyncResult.getOrElse(h.queries.devices, () => []).flatMap((device) =>
        device.agent === undefined ? [] : [{ ...device, projectIds: device.agent.projectIds }],
      );

      const now = Date.now();

      const copyRow = (label: string, text: string) =>
        h.div.key(label).children(
          h.span.class("field-label small").children(label),
          h.div.class("token-row").children(
            h.code.class("token").children(text),
            h.button
              .class("button")
              .attr("type", "button")
              .attr("aria-label", `Copy: ${label}`)
              .on("click", Message.ClickedCopy({ text }))
              .children(model.copied === text ? "Copied" : "Copy"),
          ),
        );

      return settingsSection(
        h,
        "Outside agents",
        ...agents.flatMap(({ id, lastUsedAt, name, projectIds }) => {
          const names = projects.filter((item) => projectIds.includes(item.id));
          const used = ago(lastUsedAt, now);

          return [
            settingsRow(
              h,
              {
                key: id,
                label: name,
                sub: `${names.length === 0 ? "No projects" : names.map((item) => item.name).join(", ")} · Used ${used === "now" ? "just now" : `${used} ago`}`,
                lead: h.span
                  .class("st-glyph")
                  .attr("aria-hidden", "true")
                  .children(icon(h, "plug", 19, 1.5)),
              },
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .attr("aria-label", `Projects of ${name}`)
                .attr("aria-expanded", model.open === id ? "true" : "false")
                .on("click", Message.ToggledProjects({ id, now: names.map((item) => item.id) }))
                .children(model.open === id ? "Cancel" : "Projects"),
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .attr("aria-label", `Disconnect ${name}`)
                .on("click", Message.ClickedDisconnect({ id }))
                .children("Disconnect"),
            ),
            model.open === id
              ? h.div
                  .key(`${id}-projects`)
                  .class("st-form outside-projects")
                  .children(
                    projectSwitches(h, projects, model.picked, (project) =>
                      Message.Flipped({ id: project }),
                    ),
                    h.div.class("button-row").children(
                      h.button
                        .class("button button-primary")
                        .attr("type", "button")
                        .disabled(model.picked.length === 0 || h.isRunning(SetAgentProjects))
                        .on("click", Message.ClickedSave())
                        .children("Save"),
                    ),
                  )
              : null,
          ];
        }),
        model.notice === null
          ? null
          : h.p.key("notice").class("bad").attr("role", "alert").children(model.notice),
        settingsRow(
          h,
          {
            label: "Connect an agent",
            sub: "An agent such as Claude Code can give work to the projects that you pick.",
          },
          h.button
            .class("button")
            .attr("type", "button")
            .attr("aria-expanded", model.how ? "true" : "false")
            .on("click", Message.ToggledHow())
            .children(model.how ? "Close" : "Show how"),
        ),
        model.how
          ? h.div
              .key("how")
              .class("st-form")
              .children(
                copyRow("MCP server address", address),
                copyRow("For Claude Code", `claude mcp add --transport http farstep ${address}`),
                h.p
                  .class("st-note")
                  .children(
                    "Then start the sign-in in the agent. In Claude Code, type /mcp. Your browser opens Farstep, and you pick the projects there.",
                  ),
              )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      ListDevices.layer,
      ListProjects.layer,
      RevokeDevice.layer,
      SetAgentProjects.layer,
    ]),
  );
