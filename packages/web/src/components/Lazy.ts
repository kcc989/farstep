/**
 * The pages and windows that a first load does not need, each in a file of its own. The browser
 * gets them as soon as the app runs (`loadRest`), so a click almost never waits for one.
 */
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LayerFocus } from "./LayerFocus.ts";

export const ThreadPage = Component.lazy("ThreadPage", () =>
  import("./ThreadPage.ts").then((module) => module.ThreadPage),
);

export const ArtifactPage = Component.lazy("ArtifactPage", () =>
  import("./Artifact.ts").then((module) => module.ArtifactPage),
);

/** Only a document needs the editor, which is large. */
export const DocumentBody = Component.lazy("DocumentBody", () =>
  import("./Document.ts").then((module) => module.DocumentBody),
);

export const RestoringPage = Component.lazy("RestoringPage", () =>
  import("./Backups.ts").then((module) => module.RestoringPage),
);

export const ChecksPage = Component.lazy("ChecksPage", () =>
  import("./Checks.ts").then((module) => module.ChecksPage),
);

export const PluginsPage = Component.lazy("PluginsPage", () =>
  import("./Plugins.ts").then((module) => module.PluginsPage),
);

export const RunsPage = Component.lazy("RunsPage", () =>
  import("./Runs.ts").then((module) => module.RunsPage),
);

export const SharedPage = Component.lazy("SharedPage", () =>
  import("./Shared.ts").then((module) => module.SharedPage),
);

export const WelcomePage = Component.lazy("WelcomePage", () =>
  import("./Welcome.ts").then((module) => module.WelcomePage),
);

export const NewProjectDialog = Component.lazy("NewProjectDialog", () =>
  import("./NewProject.ts").then((module) => module.NewProjectDialog),
);

export const AccountSettingsWindow = Component.lazy("AccountSettingsWindow", () =>
  import("./AccountSettings.ts").then((module) => module.AccountSettingsWindow),
);

export const ProjectSettingsWindow = Component.lazy("ProjectSettingsWindow", () =>
  import("./SettingsWindow.ts").then((module) => module.ProjectSettingsWindow),
);

/** Threads first: a new chat opens one right after the first message. */
const REST = [
  ThreadPage,
  AccountSettingsWindow,
  ProjectSettingsWindow,
  NewProjectDialog,
  PluginsPage,
  RunsPage,
  ChecksPage,
  ArtifactPage,
  DocumentBody,
  WelcomePage,
];

/**
 * Loads the other pages behind the first one. All of them, also because a deploy removes the old
 * files from the server: a tab that stays open for days must already have them.
 */
export const loadRest = async () => {
  for (const page of REST) await page.preload();
};

const Reload = Command.make("farstep/Reload", {}, () =>
  Effect.sync(() => globalThis.location.reload()),
);

const FaultMessage = UiSchema.TaggedEnum({ ClickedReload: {} });

const LoadFault = Html.component({
  name: "LoadFault",
  props: Schema.Struct({ over: Schema.Boolean }),
  model: Schema.Struct({}),
  message: FaultMessage,
}).make({
  init: () => ({}),
  update: { ClickedReload: ($) => $.run(Reload.make().pipe(Command.asNoop)) },
  view: (h) => {
    const text = h.p.class("muted").children("Farstep may have a new version. Reload to get it.");

    const reload = h.button
      .class("button button-primary")
      .attr("type", "button")
      .on("click", FaultMessage.ClickedReload())
      .children("Reload");

    return h.props.over
      ? h.div
          .class("sheet-layer")
          .children(
            h.div
              .class("auth-sheet")
              .onMount(LayerFocus())
              .attr("role", "alertdialog")
              .attr("aria-modal", "true")
              .attr("aria-labelledby", "load-fault-title")
              .children(
                h.h2
                  .class("auth-sheet-title")
                  .attr("id", "load-fault-title")
                  .children("This window did not load"),
                text,
                reload,
              ),
          )
      : h.section
          .class("page narrow")
          .children(h.h1.class("page-title").children("This page did not load"), text, reload);
  },
});

const standIn =
  (over: boolean) =>
  <Msg>(h: Html.H<Msg>) =>
  (result: Component.Lazy.Result) =>
    AsyncResult.isFailure(result)
      ? LoadFault(h, { key: "load-fault", props: { over } })
      : h.span.attr("hidden", "");

/** What stands in for a page that is still on its way (nothing), or that did not arrive. */
export const untilLoaded = standIn(false);

/** The same for a window over the page. */
export const untilOpened = standIn(true);
