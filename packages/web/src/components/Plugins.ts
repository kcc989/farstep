import { GENERAL_SCOPE } from "@farstep/contract/Customization";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import type { McpConnection, McpGatewayServer, Project } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  GetMe,
  GetProject,
  ListMcpConnections,
  ListProjects,
  SetMcpGateway,
} from "../client/Rpc.ts";
import { AppRoute, PluginsTab } from "../routes.ts";
import { segments, toggle } from "../ui/Settings.ts";
import { AgentEdits } from "./AgentEdits.ts";
import { McpPage, monogram, shortUrl, statusText } from "./Mcp.ts";
import { McpEvents } from "./McpEvents.ts";
import { SkillsPage } from "./Skills.ts";

/* ---------- What one project uses of the person's connections ---------- */

const GatewayMessage = UiSchema.TaggedEnum({
  PickedMode: { mode: Schema.Literals(["all", "gateway"]) },
  ToggledServer: { id: Schema.String, on: Schema.Boolean },
  ToggledTool: { id: Schema.String, tool: Schema.String, on: Schema.Boolean },
  AllowedAll: { id: Schema.String },
  ClickedTools: { id: Schema.String },
  Saved: { error: Schema.NullOr(Schema.String) },
});

type GatewayMsg = typeof GatewayMessage.Type;

/** The caller's own entries of a project's gateway: all of them in a project of one person. */
const ownEntries = (project: Project, me: string | null) =>
  (project.gateway?.servers ?? []).filter(
    (entry) => project.sharing === undefined || entry.userId === me,
  );

const saveGateway = (projectId: string, servers: ReadonlyArray<McpGatewayServer> | null) =>
  SetMcpGateway.make({
    projectId: ProjectId.make(projectId),
    gateway: servers === null ? null : { servers },
  }).pipe(
    Command.match({
      onSuccess: () => GatewayMessage.Saved({ error: null }),
      onFailure: (error) =>
        GatewayMessage.Saved({
          error: error instanceof Invalid ? error.message : "Could not save. Try again.",
        }),
    }),
  );

const toolCount = (connection: McpConnection, entry: McpGatewayServer | undefined) => {
  if (connection.status !== "active") return statusText(connection);

  const all = connection.tools?.length ?? 0;

  if (entry === undefined) return "Off";

  if (entry.tools === null) return all === 0 ? "On" : `All ${all} tools`;

  return `${entry.tools.length} of ${all} tools`;
};

const ProjectConnections = Html.component({
  name: "ProjectConnections",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    /** The server whose tools are in view. */
    open: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: GatewayMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    connections: { query: ListMcpConnections, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
  },
})
  .make({
    init: () => ({ open: null, error: null }),
    update: {
      PickedMode: ($, { mode }) => {
        const project = AsyncResult.getOrElse($.queries.project, () => null);

        if (project === null || (project.gateway === null) === (mode === "all")) return $.model;

        // A gateway starts with what the project uses now: the switch alone changes nothing.
        return $.run(
          saveGateway(
            $.props.projectId,
            mode === "all"
              ? null
              : project.mcp.map((item) => ({ connectionId: item.id, tools: null })),
          ),
        );
      },
      ToggledServer: ($, { id, on }) => {
        const project = AsyncResult.getOrElse($.queries.project, () => null);
        const me = AsyncResult.getOrElse($.queries.me, () => null)?.member.id ?? null;

        const connection = AsyncResult.getOrElse(
          $.queries.connections,
          (): ReadonlyArray<McpConnection> => [],
        ).find((item) => item.id === id);

        if (project === null || connection === undefined) return $.model;

        const others = ownEntries(project, me).filter((entry) => entry.connectionId !== id);

        return $.run(
          saveGateway(
            $.props.projectId,
            on ? [...others, { connectionId: connection.id, tools: null }] : others,
          ),
        );
      },
      ToggledTool: ($, { id, tool, on }) => {
        const project = AsyncResult.getOrElse($.queries.project, () => null);
        const me = AsyncResult.getOrElse($.queries.me, () => null)?.member.id ?? null;

        const known =
          AsyncResult.getOrElse($.queries.connections, (): ReadonlyArray<McpConnection> => []).find(
            (item) => item.id === id,
          )?.tools ?? [];

        if (project === null) return $.model;

        return $.run(
          saveGateway(
            $.props.projectId,
            ownEntries(project, me).map((entry) =>
              entry.connectionId !== id
                ? entry
                : {
                    ...entry,
                    tools: on
                      ? [...(entry.tools ?? known), tool]
                      : (entry.tools ?? known).filter((name) => name !== tool),
                  },
            ),
          ),
        );
      },
      AllowedAll: ($, { id }) => {
        const project = AsyncResult.getOrElse($.queries.project, () => null);
        const me = AsyncResult.getOrElse($.queries.me, () => null)?.member.id ?? null;

        if (project === null) return $.model;

        return $.run(
          saveGateway(
            $.props.projectId,
            ownEntries(project, me).map((entry) =>
              entry.connectionId === id ? { ...entry, tools: null } : entry,
            ),
          ),
        );
      },
      ClickedTools: ($, { id }) => $.evolve({ open: $.model.open === id ? null : id }),
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const project = AsyncResult.getOrElse(h.queries.project, () => null);
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member.id ?? null;

      const connections = AsyncResult.getOrElse(
        h.queries.connections,
        (): ReadonlyArray<McpConnection> => [],
      );

      if (project === null) return h.div.class("plug-part");

      const shared = project.sharing !== undefined;
      const gateway = project.gateway !== null;
      const entries = ownEntries(project, me);

      const others = !shared
        ? []
        : project.mcp.filter((item) => !connections.some((own) => own.id === item.id));

      const row = (connection: McpConnection) => {
        const entry = entries.find((item) => item.connectionId === connection.id);
        const on = !gateway || entry !== undefined;
        const tools = connection.tools ?? [];
        const open = gateway && entry !== undefined && model.open === connection.id;

        return h.div
          .key(connection.id)
          .class("mcp-row")
          .children(
            h.span
              .class("mono-tile")
              .attr("aria-hidden", "true")
              .children(monogram(connection.name)),
            h.div
              .class("mcp-name")
              .children(
                h.div.class("mcp-title").children(entry?.name ?? connection.name),
                h.div.class("mcp-url mono").children(shortUrl(connection.url)),
              ),
            h.span
              .class("mcp-status", connection.status !== "active" && on && "signal")
              .children(gateway ? toolCount(connection, entry) : statusText(connection)),
            !gateway
              ? null
              : h.div.class("button-row").children(
                  entry === undefined || tools.length === 0
                    ? null
                    : h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .attr("aria-expanded", open ? "true" : "false")
                        .on("click", GatewayMessage.ClickedTools({ id: connection.id }))
                        .children(open ? "Hide tools" : "Choose tools"),
                  toggle(
                    h,
                    `Use ${connection.name}`,
                    entry !== undefined,
                    GatewayMessage.ToggledServer({ id: connection.id, on: entry === undefined }),
                  ),
                ),
            !open || entry === undefined
              ? null
              : h.div.class("mcp-detail plug-tools").children(
                  ...tools.map((tool) => {
                    const allowed = entry.tools === null || entry.tools.includes(tool);

                    return h.label
                      .key(tool)
                      .class("plug-tool")
                      .children(
                        h.input
                          .attr("type", "checkbox")
                          .checked(allowed)
                          .on(
                            "change",
                            GatewayMessage.ToggledTool({ id: connection.id, tool, on: !allowed }),
                          ),
                        h.span.class("mono").children(tool),
                      );
                  }),
                  entry.tools === null
                    ? h.p
                        .key("note")
                        .class("st-sub")
                        .children("Tools that the server adds later are on too.")
                    : h.button
                        .key("all")
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", GatewayMessage.AllowedAll({ id: connection.id }))
                        .children("Allow all, also new ones"),
                ),
            !on || connection.status !== "active"
              ? null
              : McpEvents(h, {
                  key: `events-${connection.id}`,
                  props: { projectId: h.props.projectId, connectionId: connection.id },
                }),
          );
      };

      return h.div.class("plug-part").children(
        h.div.class("setting-head").children(
          h.h2.class("setting-title").children("MCP connections"),
          shared
            ? null
            : segments<GatewayMsg, "all" | "gateway">(
                h,
                "What this project uses",
                [
                  ["all", "All of mine"],
                  ["gateway", "Only what I choose"],
                ],
                gateway ? "gateway" : "all",
                (mode) => GatewayMessage.PickedMode({ mode }),
              ),
        ),
        h.p
          .class("setting-sub")
          .children(
            shared
              ? "Turn on what this project may use. Everyone in the project then acts with your sign-in."
              : gateway
                ? "Agents here see only what is on. A connection that you add later starts off."
                : "Agents here can use every connection you have, also ones you add later.",
          ),
        model.error === null
          ? null
          : h.p.class("mcp-error bad").attr("role", "alert").children(model.error),
        connections.length === 0
          ? h.p
              .class("st-none")
              .children(
                "You have no connections yet. ",
                h.a.attr("href", AppRoute.Plugins.href()).children("Add one"),
              )
          : h.div.class("mcp-list plug-uses").children(connections.map(row)),
        others.length === 0
          ? null
          : h.div.class("setting").children(
              h.h2.class("setting-title").children("From other people"),
              h.div.class("mcp-list").children(
                others.map((connection) =>
                  h.div
                    .key(connection.id)
                    .class("mcp-row")
                    .children(
                      h.span
                        .class("mono-tile")
                        .attr("aria-hidden", "true")
                        .children(monogram(connection.name)),
                      h.div
                        .class("mcp-name")
                        .children(
                          h.div.class("mcp-title").children(connection.name),
                          h.div.class("mcp-url mono").children(shortUrl(connection.url)),
                        ),
                      h.span.class("mcp-status").children(statusText(connection)),
                    ),
                ),
              ),
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetProject.layer,
      ListMcpConnections.layer,
      GetMe.layer,
      SetMcpGateway.layer,
    ]),
  );

/* ---------- The page ---------- */

const Message = UiSchema.TaggedEnum({
  PickedTab: { tab: PluginsTab },
  PickedScope: { projectId: Schema.String },
  Navigated: {},
});

const Navigation = Router.navigable(AppRoute);

/** Shows a part in place of the last one, so Back leaves the page. */
const show = (projectId: string | null, tab: PluginsTab) =>
  (projectId === null
    ? Navigation.PluginsTab.replace({ params: { tab } })
    : Navigation.ProjectPluginsTab.replace({ params: { projectId, tab } })
  ).pipe(Command.map(() => Message.Navigated()));

const TABS: ReadonlyArray<readonly [PluginsTab, string]> = [
  ["connections", "Connections"],
  ["skills", "Skills"],
  ["plugins", "Plugins and hooks"],
  ["changes", "Changes by agents"],
];

/** Everything that adds to what agents can do: of the person, or as one project uses it. */
export const PluginsPage = Html.component({
  name: "PluginsPage",
  props: Schema.Struct({ projectId: Schema.NullOr(Schema.String), tab: PluginsTab }),
  model: Schema.Struct({}),
  message: Message,
  queries: { projects: { query: ListProjects, args: () => ({}) } },
})
  .make({
    init: () => ({}),
    update: {
      PickedTab: ($, { tab }) => $.run(show($.props.projectId, tab)),
      PickedScope: ($, { projectId }) =>
        $.run(show(projectId === "" ? null : projectId, $.props.tab)),
      Navigated: ($) => $.model,
    },
    view: (h) => {
      const { projectId, tab } = h.props;
      const scope = projectId ?? GENERAL_SCOPE;

      const projects = AsyncResult.getOrElse(
        h.queries.projects,
        (): ReadonlyArray<Project> => [],
      ).filter((project) => project.kind !== "conversation" || project.id === projectId);

      return h.section.class("page settings-page plug-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("Plugins"),
              h.p.class("page-sub").children("What agents can use besides their own tools."),
            ),
          h.select
            .class("plug-scope")
            .attr("aria-label", "Show for")
            .on("change", ({ value }) => Message.PickedScope({ projectId: value }))
            .children(
              h.option
                .key("all")
                .attr("value", "")
                .selected(projectId === null)
                .children("All projects"),
              projects.map((project) =>
                h.option
                  .key(project.id)
                  .attr("value", project.id)
                  .selected(project.id === projectId)
                  .children(project.name),
              ),
            ),
        ),
        segments(h, "Part", TABS, tab, (next) => Message.PickedTab({ tab: next })),
        tab === "changes"
          ? AgentEdits(h, { key: `changes-${scope}`, props: { projectId: scope } })
          : tab !== "connections"
            ? SkillsPage(h, { key: `${tab}-${scope}`, props: { projectId: scope, part: tab } })
            : projectId === null
              ? McpPage(h, { key: "connections" })
              : ProjectConnections(h, { key: `connections-${projectId}`, props: { projectId } }),
      );
    },
  })
  .pipe(Component.provide([ListProjects.layer]));
