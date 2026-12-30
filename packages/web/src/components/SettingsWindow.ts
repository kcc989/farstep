import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetProject } from "../client/Rpc.ts";
import { AppRoute, PluginsTab, PROJECT_TABS, ProjectSection } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { EnvironmentPage } from "./Environment.ts";
import { ProjectMemoryPage } from "./Memory.ts";
import { PluginsPage } from "./Plugins.ts";
import { ProjectPeoplePage } from "./ProjectPeople.ts";
import { ProjectSettingsPage } from "./ProjectSettings.ts";
import { LayerFocus } from "./LayerFocus.ts";

const Message = UiSchema.TaggedEnum({
  ClickedSection: { section: ProjectSection },
  ClickedClose: {},
  Navigated: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Navigation = Router.navigable(AppRoute);

const sections: Record<ProjectSection, { readonly label: string; readonly glyph: IconName }> = {
  general: { label: "General", glyph: "gear" },
  projectPeople: { label: "People", glyph: "people" },
  projectMemory: { label: "Memory", glyph: "book" },
  environment: { label: "Environment", glyph: "cloud" },
  plugins: { label: "Plugins", glyph: "plug" },
};

/** Shows a section in place of the last one, so Back leaves the window. */
const show = (section: ProjectSection, projectId: string) => {
  const to = { params: { projectId } };

  switch (section) {
    case "general":
      return Navigation.ProjectSettings.replace(to);
    case "projectPeople":
      return Navigation.ProjectPeople.replace(to);
    case "projectMemory":
      return Navigation.ProjectMemory.replace(to);
    case "environment":
      return Navigation.Environment.replace(to);
    case "plugins":
      return Navigation.ProjectPlugins.replace(to);
  }
};

/** A project's settings: one window over the page, with its sections at the left. */
export const ProjectSettingsWindow = Html.component({
  name: "ProjectSettingsWindow",
  props: Schema.Struct({
    projectId: Schema.String,
    section: ProjectSection,
    /** The part of Plugins, when that is the section. */
    pluginsTab: PluginsTab,
  }),
  model: Schema.Struct({}),
  message: Message,
  events: Events,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {
      ClickedSection: ($, { section }) =>
        section === $.props.section
          ? $.model
          : $.run(show(section, $.props.projectId).pipe(Command.map(() => Message.Navigated()))),
      ClickedClose: ($) => $.emit(Events.Closed()),
      Navigated: ($) => $.model,
    },
    view: (h) => {
      const { projectId, section } = h.props;
      const project = AsyncResult.getOrElse(h.queries.project, () => null);

      const expired =
        project?.mcp.filter((connection) => connection.status === "expired").length ?? 0;

      const options = { key: `${section}-${projectId}`, props: { projectId } };

      const pages = {
        general: () => ProjectSettingsPage(h, options),
        projectPeople: () => ProjectPeoplePage(h, options),
        projectMemory: () => ProjectMemoryPage(h, options),
        environment: () => EnvironmentPage(h, options),
        plugins: () =>
          PluginsPage(h, { ...options, props: { projectId, tab: h.props.pluginsTab } }),
      };

      const tab = (item: ProjectSection) => {
        const on = item === section;

        return h.button
          .key(item)
          .class("side-row ps-tab", on && "selected")
          .attr("type", "button")
          .attr("aria-current", on ? "page" : undefined)
          .on("click", Message.ClickedSection({ section: item }))
          .children(
            h.span.class("side-icon").children(icon(h, sections[item].glyph)),
            h.span.class("side-label").children(sections[item].label),
            item === "plugins" && expired > 0
              ? h.span
                  .class("dot-signal")
                  .attr("role", "img")
                  .attr("aria-label", `${expired} needs you`)
              : null,
          );
      };

      return h.div.class("sheet-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("type", "button")
          .attr("aria-label", "Close")
          .on("click", Message.ClickedClose()),
        h.div
          .class("ps-window")
          .onMount(LayerFocus())
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-labelledby", "ps-title")
          .children(
            h.div.class("ps-head").children(
              h.h2.class("ps-title").attr("id", "ps-title").children("Project settings"),
              project === null ? null : h.span.class("ps-project").children(project.name),
              h.button
                .class("icon-button ps-close")
                .attr("type", "button")
                .attr("aria-label", "Close")
                .on("click", Message.ClickedClose())
                .children(icon(h, "close", 17)),
            ),
            h.nav
              .class("ps-nav")
              .attr("aria-label", "Project settings")
              .children(PROJECT_TABS.map(tab)),
            h.div.key(section).class("ps-body").children(pages[section]()),
          ),
      );
    },
  })
  .pipe(Component.provide([GetProject.layer]));
