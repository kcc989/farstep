import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetProject } from "../client/Rpc.ts";
import { ADVANCED_SECTIONS, AppRoute, PROJECT_TABS, ProjectSection } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { AutomationsPage } from "./Automations.ts";
import { DeploysPage } from "./Cloudflare.ts";
import { ProjectControlsPage } from "./Controls.ts";
import { EnvironmentPage } from "./Environment.ts";
import { ProjectMemoryPage } from "./Memory.ts";
import { ProjectPeoplePage } from "./ProjectPeople.ts";
import { ProjectSettingsPage } from "./ProjectSettings.ts";
import { ReviewAgentsPage } from "./ReviewAgents.ts";

const Message = UiSchema.TaggedEnum({
  ClickedSection: { section: ProjectSection },
  ClickedClose: {},
  Navigated: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type H = Html.H<typeof Message.Type>;

const Navigation = Router.navigable(AppRoute);

const sections: Record<ProjectSection, { readonly label: string; readonly glyph: IconName }> = {
  general: { label: "General", glyph: "gear" },
  projectPeople: { label: "People", glyph: "people" },
  projectMemory: { label: "Memory", glyph: "book" },
  environment: { label: "Environment", glyph: "cloud" },
  projectAdvanced: { label: "Advanced", glyph: "tuning" },
  projectControls: { label: "Agent controls", glyph: "sliders" },
  reviewAgents: { label: "Review agents", glyph: "search" },
  deploys: { label: "Deploys", glyph: "rocket" },
  automations: { label: "Automations", glyph: "bolt" },
};

const advancedSubs: Record<(typeof ADVANCED_SECTIONS)[number], string> = {
  projectControls: "What agents may do in this project, and when they ask first.",
  reviewAgents: "The agents that check each change before you see it.",
  deploys: "Where the project goes live, and previews of its changes.",
  automations: "Work that starts at a time or when something happens.",
};

const isAdvanced = (section: ProjectSection) =>
  section === "projectAdvanced" || ADVANCED_SECTIONS.some((item) => item === section);

/** One row for each page that few projects need. */
const advancedPage = (h: H) =>
  h.section.class("page settings-page").children(
    h.div
      .class("page-head")
      .children(
        h.div
          .class("page-head-text")
          .children(
            h.h1.class("page-title").children("Advanced"),
            h.p
              .class("page-sub")
              .children(
                "Most projects need nothing here. You can also ask for a change in the project chat, such as “turn on the security review”.",
              ),
          ),
      ),
    h.div.children(
      ADVANCED_SECTIONS.map((item) =>
        h.button
          .key(item)
          .class("st-row st-row-button")
          .attr("type", "button")
          .on("click", Message.ClickedSection({ section: item }))
          .children(
            icon(h, sections[item].glyph, 18),
            h.span
              .class("st-text")
              .children(
                h.span.class("st-label").children(sections[item].label),
                h.span.class("st-sub").children(advancedSubs[item]),
              ),
            icon(h, "chevronRight", 16),
          ),
      ),
    ),
  );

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
    case "projectAdvanced":
      return Navigation.ProjectAdvanced.replace(to);
    case "projectControls":
      return Navigation.ProjectControls.replace(to);
    case "reviewAgents":
      return Navigation.ReviewAgents.replace(to);
    case "deploys":
      return Navigation.Deploys.replace(to);
    case "automations":
      return Navigation.Automations.replace(to);
  }
};

/** A project's settings: one window over the page, with its sections at the left. */
export const ProjectSettingsWindow = Html.component({
  name: "ProjectSettingsWindow",
  props: Schema.Struct({ projectId: Schema.String, section: ProjectSection }),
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
        projectAdvanced: () => advancedPage(h),
        projectControls: () => ProjectControlsPage(h, options),
        reviewAgents: () => ReviewAgentsPage(h, options),
        deploys: () => DeploysPage(h, options),
        automations: () => AutomationsPage(h, options),
      };

      const tab = (item: ProjectSection) => {
        const on = item === "projectAdvanced" ? isAdvanced(section) : item === section;

        return h.button
          .key(item)
          .class("side-row ps-tab", on && "selected")
          .attr("type", "button")
          .attr("aria-current", on ? "page" : undefined)
          .on("click", Message.ClickedSection({ section: item }))
          .children(
            h.span.class("side-icon").children(icon(h, sections[item].glyph)),
            h.span.class("side-label").children(sections[item].label),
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
              .children(
                PROJECT_TABS.map(tab),
                // A page of its own, with this project chosen.
                h.a
                  .key("plugins")
                  .class("side-row ps-tab")
                  .attr("href", AppRoute.ProjectPlugins.href({ params: { projectId } }))
                  .children(
                    h.span.class("side-icon").children(icon(h, "plug")),
                    h.span.class("side-label").children("Plugins"),
                    expired > 0
                      ? h.span
                          .class("dot-signal")
                          .attr("role", "img")
                          .attr("aria-label", `${expired} needs you`)
                      : null,
                  ),
                tab("projectAdvanced"),
              ),
            h.div
              .key(section)
              .class("ps-body")
              .children(
                isAdvanced(section) && section !== "projectAdvanced"
                  ? h.button
                      .class("st-back ps-back")
                      .attr("type", "button")
                      .on("click", Message.ClickedSection({ section: "projectAdvanced" }))
                      .children(icon(h, "back", 15, 2), sections.projectAdvanced.label)
                  : null,
                pages[section](),
              ),
          ),
      );
    },
  })
  .pipe(Component.provide([GetProject.layer]));
