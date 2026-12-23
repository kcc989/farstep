import {
  DEFAULT_EXPLAIN,
  type Explanation,
  isExplaining,
  isOldPage,
} from "@farstep/contract/Explain";
import { type Credential, EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ExplainChange,
  GetExplainSettings,
  GetModelSettings,
  GetProject,
  ListCredentials,
  ListExplanations,
  ListTeamCredentials,
  SaveExplainSettings,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { modelOptions, optionName } from "./ModelMenu.ts";

/**
 * The page that explains a change: `ChangeExplanation` is its line on the change's card and in
 * the review pane, `ExplainSetting` its row in the project's settings.
 */

const Message = UiSchema.TaggedEnum({
  Clicked: {},
  Finished: { notice: Schema.NullOr(Schema.String) },
});

export const ChangeExplanation = Html.component({
  name: "ChangeExplanation",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The change of a thread with several; null: its only one. */
    repository: Schema.NullOr(Schema.String),
    /** The change is open, so a page can be made. */
    open: Schema.Boolean,
    /** The newest commit of the change; null when it is not known. */
    head: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ notice: Schema.NullOr(Schema.String) }),
  message: Message,
  queries: {
    explanations: {
      query: ListExplanations,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: () => ({ notice: null }),
    update: {
      Clicked: ($) =>
        $.evolve({ notice: null }).run(
          ExplainChange.make({
            threadId: ThreadId.make($.props.threadId),
            repository: $.props.repository,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Finished({ notice: null }),
              onFailure: () => Message.Finished({ notice: "The work did not start. Try again." }),
            }),
          ),
        ),
      Finished: ($, { notice }) => $.evolve({ notice }),
    },
    view: (h, model) => {
      const { projectId, repository, open, head } = h.props;

      const item = AsyncResult.getOrElse(
        h.queries.explanations,
        (): ReadonlyArray<Explanation> => [],
      ).find((found) => repository === null || found.repository === repository);

      const page = item?.page ?? null;

      if (page === null && !open) return h.div.class("explanation-none");

      const running = item !== undefined && isExplaining(item, Date.now());
      const old = item !== undefined && isOldPage(item, head);
      const lost = item !== undefined && !running && item.state !== "done";

      const make = (text: string) =>
        h.button
          .class("button button-quiet button-small")
          .attr("type", "button")
          .attr("title", "An agent reads the newest commit and makes a page that explains it")
          .disabled(h.isRunning(ExplainChange))
          .on("click", Message.Clicked())
          .children(text);

      return h.div.class("explanation").children(
        h.div.class("review-agent-head").children(
          running ? spinner(h, 13) : icon(h, "artifact", 13, 2),
          item === undefined
            ? h.span.children("Explanation")
            : h.a
                .attr(
                  "href",
                  AppRoute.Thread.href({ params: { projectId, threadId: item.guideId } }),
                )
                .attr("title", "Open the page, and ask about the change")
                .children(page === null ? "Explanation" : "Open the explanation"),
          h.span.class("spacer"),
          running
            ? h.span
                .class("review-agent-state")
                .children(page === null ? "Making the page" : "Making a new page")
            : open && (page === null || old || lost)
              ? make(lost ? "Try again" : old ? "Update" : "Explain this change")
              : null,
        ),
        old && !running
          ? h.p
              .class("review-agent-note")
              .children(`The page is about the older commit ${page?.head.slice(0, 7) ?? ""}.`)
          : null,
        lost
          ? h.p
              .class("review-agent-note")
              .children(item.problem ?? "The agent stopped before it made the page.")
          : null,
        model.notice === null
          ? null
          : h.p.class("review-agent-note danger").attr("role", "alert").children(model.notice),
      );
    },
  })
  .pipe(Component.provide([ListExplanations.layer, ExplainChange.layer]));

/* ---------- The setting ---------- */

const SettingMessage = UiSchema.TaggedEnum({
  Toggled: {},
  /** `value` is "credentialId|model", or empty for the small model of the threads' account. */
  PickedModel: { value: Schema.String },
  Saved: { ok: Schema.Boolean },
});

const saved = Command.match({
  onSuccess: () => SettingMessage.Saved({ ok: true }),
  onFailure: () => SettingMessage.Saved({ ok: false }),
});

export const ExplainSetting = Html.component({
  name: "ExplainSetting",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: SettingMessage,
  queries: {
    settings: {
      query: GetExplainSettings,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
    teamCredentials: {
      query: ListTeamCredentials,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.project, () => null)?.sharing === undefined ? undefined : {},
    },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
  },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      Toggled: ($) => {
        const now = AsyncResult.getOrElse($.queries.settings, () => DEFAULT_EXPLAIN);

        return $.evolve({ failed: false }).run(
          SaveExplainSettings.make({
            projectId: ProjectId.make($.props.projectId),
            settings: { ...now, auto: !now.auto },
          }).pipe(saved),
        );
      },
      PickedModel: ($, { value }) => {
        const now = AsyncResult.getOrElse($.queries.settings, () => DEFAULT_EXPLAIN);
        const at = value.indexOf("|");

        return $.evolve({ failed: false }).run(
          SaveExplainSettings.make({
            projectId: ProjectId.make($.props.projectId),
            settings: {
              ...now,
              model:
                at < 1
                  ? null
                  : {
                      credentialId: CredentialId.make(value.slice(0, at)),
                      model: value.slice(at + 1),
                    },
            },
          }).pipe(saved),
        );
      },
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      if (AsyncResult.isInitial(h.queries.settings)) return h.div.class("explanation-none");

      const now = AsyncResult.getOrElse(h.queries.settings, () => DEFAULT_EXPLAIN);

      const { options, current } = modelOptions(
        AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
        AsyncResult.getOrElse(
          AsyncResult.getOrElse(h.queries.project, () => null)?.sharing === undefined
            ? h.queries.credentials
            : h.queries.teamCredentials,
          (): ReadonlyArray<Credential> => [],
        ),
        now.model,
      );

      return h.div.class("explain-setting").children(
        h.div.class("review-agent-fix").children(
          h.div.children(
            h.span.class("setting-title").children("Explain large changes"),
            h.p
              .class("setting-sub")
              .children(
                "When a thread finishes a change of 500 lines or more in at least 4 files, an agent makes an interactive page that explains it. You can ask for a page of any change on its card.",
              ),
          ),
          h.button
            .class("switch", now.auto && "on")
            .attr("type", "button")
            .attr("role", "switch")
            .attr("aria-checked", now.auto ? "true" : "false")
            .attr("aria-label", "Explain large changes")
            .on("click", SettingMessage.Toggled())
            .children(h.span.class("switch-knob")),
        ),
        h.label.class("explain-model").children(
          h.span.children("Model"),
          h.select
            .attr("aria-label", "Model that explains changes")
            .on("change", ({ value }) => SettingMessage.PickedModel({ value }))
            .children(
              h.option
                .attr("value", "")
                .selected(now.model === null)
                .children("A small model of the threads' account"),
              options.map((option) =>
                h.option
                  .key(option.value)
                  .attr("value", option.value)
                  .selected(option.value === current)
                  .children(optionName(option)),
              ),
            ),
        ),
        model.failed
          ? h.p.class("save-notice").attr("role", "alert").children("Could not save. Try again.")
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetExplainSettings.layer,
      SaveExplainSettings.layer,
      GetProject.layer,
      ListCredentials.layer,
      ListTeamCredentials.layer,
      GetModelSettings.layer,
    ]),
  );
