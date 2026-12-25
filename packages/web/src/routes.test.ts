import { expect, it } from "vitest";
import { AppRoute, pluginsOf, projectSettingsOf } from "./routes.ts";

it("shows a project's plugins in its settings, and the person's on a page", () => {
  const skills = AppRoute.ProjectPluginsTab({ params: { projectId: "p", tab: "skills" } });

  expect(projectSettingsOf(skills)).toEqual({ projectId: "p", section: "plugins" });
  expect(pluginsOf(skills)).toEqual({ projectId: "p", tab: "skills" });
  expect(projectSettingsOf(AppRoute.Plugins({}))).toBeNull();
});
