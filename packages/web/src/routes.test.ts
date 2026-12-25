import { expect, it } from "vitest";
import { AppRoute, changesHash, changesIn, pluginsOf, projectSettingsOf } from "./routes.ts";

it("shows a project's plugins in its settings, and the person's on a page", () => {
  const skills = AppRoute.ProjectPluginsTab({ params: { projectId: "p", tab: "skills" } });

  expect(projectSettingsOf(skills)).toEqual({ projectId: "p", section: "plugins" });
  expect(pluginsOf(skills)).toEqual({ projectId: "p", tab: "skills" });
  expect(projectSettingsOf(AppRoute.Plugins({}))).toBeNull();
});

it("reads back which changes an address opens", () => {
  const change = "https://github.com/a/b/pull/9";

  for (const place of [
    { repository: null, change: null },
    { repository: "a/b", change: null },
    { repository: "a/b", change },
  ])
    expect(changesIn(changesHash(place))).toEqual(place);

  expect(changesIn("#m-1")).toBeNull();
  expect(changesIn("#changes=%E0%A4%A")).toEqual({ repository: null, change: null });
});
