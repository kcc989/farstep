import {
  approveText,
  behindText,
  changeGroups,
  type DeploymentUpdate,
  signInText,
  type UpdateChange,
  type UpdateRun,
} from "@farstep/contract/Update";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CancelUpdate,
  GetUpdate,
  KeepUpdateSignIn,
  LookForUpdate,
  StartUpdate,
} from "../client/Rpc.ts";
import * as Session from "../client/Session.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { settingsRow, settingsSection, toggle } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";

/** An update of the deployment itself, from the browser. Only an admin sees it (docs/self-host.md). */

const Reload = Command.make("farstep/Reload", {}, () =>
  Effect.sync(() => globalThis.location.reload()),
);

const Message = UiSchema.TaggedEnum({
  ClickedLook: {},
  ClickedStart: {},
  ClickedCancel: {},
  ClickedReload: {},
  ToggledSignIn: { keep: Schema.Boolean },
  Answered: { error: Schema.NullOr(Schema.String) },
});

type H = Html.H<typeof Message.Type>;

const checkedText = (at: number | null) => {
  if (at === null) return "";

  const checked = ago(at, Date.now());

  return checked === "now" ? "Checked just now." : `Checked ${checked} ago.`;
};

const changesList = (h: H, title: string, changes: ReadonlyArray<UpdateChange>) =>
  h.details
    .key("changes")
    .class("update-changes")
    .children(
      h.summary.children(icon(h, "chevronRight", 14, 2), title),
      changeGroups(changes).map((group) =>
        h.section
          .key(group.heading)
          .class("update-group")
          .children(
            group.heading === "" ? null : h.h4.children(group.heading),
            h.ul.children(
              group.changes.map((change) =>
                h.li
                  .key(`${change.at}-${change.title}`)
                  .children(
                    h.span.class("update-title").children(change.title),
                    change.text === undefined ? null : h.p.children(change.text),
                  ),
              ),
            ),
          ),
      ),
    );

const button = (
  h: H,
  text: string,
  message: typeof Message.Type,
  options: { readonly primary?: boolean; readonly busy?: boolean } = {},
) =>
  h.button
    .class("button", options.primary === true && "button-primary")
    .attr("type", "button")
    .disabled(options.busy === true)
    .on("click", message)
    .children(text);

/** The steps so far. Only the last one can still go on. */
const stepList = (h: H, run: UpdateRun) =>
  h.ol.class("update-steps").children(
    run.steps.map((step, index) => {
      const going = run.state === "working" && index === run.steps.length - 1;
      const stopped = run.state === "failed" && index === run.steps.length - 1;

      return h.li
        .key(`${index}-${step}`)
        .class("update-step", going && "going")
        .children(going ? spinner(h, 15) : icon(h, stopped ? "failed" : "check", 15), step);
    }),
  );

const runView = (h: H, update: DeploymentUpdate, run: UpdateRun, busy: boolean) => {
  switch (run.state) {
    case "approve":
      return [
        settingsRow(
          h,
          {
            key: "approve",
            label: "Approve the update on Cloudflare",
            sub: `Compare the code there: ${run.code}. ${approveText(update)}`,
          },
          button(h, "Cancel", Message.ClickedCancel(), { busy }),
          h.a
            .class("button button-primary")
            .attr("href", run.url)
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children("Open Cloudflare", icon(h, "external", 14)),
        ),
      ];
    case "working":
      return [
        settingsRow(h, {
          key: "working",
          label: "Farstep is updating",
          sub: "It takes 3 to 15 minutes. You can close this page. Farstep can stop answering for a moment, and agents go on after it.",
        }),
        stepList(h, run),
      ];
    // Without a problem, the section shows what is next.
    case "done":
      return [
        settingsRow(
          h,
          { key: "done", label: "Farstep is updated", sub: run.problem },
          button(h, "Close", Message.ClickedCancel(), { busy }),
        ),
      ];
    case "failed":
      return [
        settingsRow(
          h,
          { key: "failed", label: "The update did not finish", sub: run.problem },
          button(h, "Close", Message.ClickedCancel(), { busy }),
          button(h, "Try again", Message.ClickedStart(), { primary: true, busy }),
        ),
        run.steps.length === 0 ? null : stepList(h, run),
        run.detail === null
          ? null
          : h.details
              .key("detail")
              .class("update-changes")
              .children(
                h.summary.children(icon(h, "chevronRight", 14, 2), "Details"),
                h.pre.class("update-log").children(run.detail),
              ),
      ];
  }
};

const SIGN_IN = "Stay signed in to Cloudflare";

/** Not while an update goes on: it uses the sign-in. */
const signInRow = (h: H, { run, signIn }: DeploymentUpdate) =>
  signIn === undefined || run?.state === "approve" || run?.state === "working"
    ? null
    : settingsRow(
        h,
        { key: "sign-in", label: SIGN_IN, sub: signInText[signIn] },
        toggle(h, SIGN_IN, signIn !== "each", Message.ToggledSignIn({ keep: signIn === "each" })),
      );

/** Settings > General > Updates. */
export const UpdateSection = Html.component({
  name: "UpdateSection",
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: Message,
  queries: { update: { query: GetUpdate, args: () => ({ refresh: false }) } },
})
  .make({
    init: () => ({ error: null }),
    update: {
      ClickedLook: ($) =>
        $.evolve({ error: null }).run(
          LookForUpdate.make({ refresh: true }).pipe(
            Command.match({
              onSuccess: () => Message.Answered({ error: null }),
              onFailure: () => Message.Answered({ error: "Could not look. Try again." }),
            }),
          ),
        ),
      ClickedStart: ($) =>
        $.evolve({ error: null }).run(
          StartUpdate.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Answered({ error: null }),
              onFailure: () => Message.Answered({ error: "Could not start. Try again." }),
            }),
          ),
        ),
      ClickedCancel: ($) =>
        $.evolve({ error: null }).run(
          CancelUpdate.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Answered({ error: null }),
              onFailure: () => Message.Answered({ error: "Farstep did not answer. Try again." }),
            }),
          ),
        ),
      ClickedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
      ToggledSignIn: ($, { keep }) =>
        $.evolve({ error: null }).run(
          KeepUpdateSignIn.make({ keep }).pipe(
            Command.match({
              onSuccess: () => Message.Answered({ error: null }),
              onFailure: () => Message.Answered({ error: "Could not save. Try again." }),
            }),
          ),
        ),
      Answered: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const update = AsyncResult.getOrElse(h.queries.update, () => null);

      // Not an admin, or a server from before this.
      if (update === null) return h.div.class("update-none");

      const busy = h.isRunning(StartUpdate) || h.isRunning(CancelUpdate);
      const looking = h.isRunning(LookForUpdate);

      const idle = () => {
        if (update.run?.state === "done" && Session.isOutdated.now)
          return [
            settingsRow(
              h,
              {
                key: "reload",
                label: "One more step",
                sub: "The deployment is updated. Reload this page to finish.",
              },
              button(h, "Reload", Message.ClickedReload(), { primary: true }),
            ),
          ];

        if (update.version === null)
          return [
            settingsRow(h, {
              key: "elsewhere",
              label: "Updated from where it was deployed",
              sub: "With GitHub Actions, sync your fork. From your own checkout, get the newest code and run the setup.",
            }),
          ];

        const newer = update.changes.length > 0;
        const { problem, recent = [] } = update;

        return [
          settingsRow(
            h,
            {
              key: "version",
              label: newer ? "A new version is out" : "Farstep is up to date",
              sub: [newer ? behindText(update) : "", problem ?? checkedText(update.checkedAt)]
                .filter((text) => text !== "")
                .join(" "),
            },
            newer
              ? button(h, busy ? "Starting" : "Update", Message.ClickedStart(), {
                  primary: true,
                  busy,
                })
              : button(h, looking ? "Checking" : "Check now", Message.ClickedLook(), {
                  busy: looking,
                }),
          ),
          newer
            ? changesList(h, "What is new", update.changes)
            : recent.length === 0
              ? null
              : changesList(h, "Recent changes", recent),
        ];
      };

      return settingsSection(
        h,
        "Updates",
        ...(update.run === null || (update.run.state === "done" && update.run.problem === null)
          ? idle()
          : runView(h, update, update.run, busy)),
        signInRow(h, update),
        model.error === null
          ? null
          : h.p.key("error").class("st-note bad").attr("role", "alert").children(model.error),
      );
    },
  })
  .pipe(
    Component.provide([
      GetUpdate.layer,
      LookForUpdate.layer,
      StartUpdate.layer,
      CancelUpdate.layer,
      KeepUpdateSignIn.layer,
    ]),
  );

const LineMessage = UiSchema.TaggedEnum({ GotNewVersion: {}, ClickedReload: {}, ClickedLink: {} });

const LineEvents = UiSchema.TaggedEnum({ Navigated: {} });

/** What an admin reads at the foot of the sidebar, or null for nothing. */
const lineText = (update: DeploymentUpdate | null) => {
  switch (update?.run?.state) {
    case "approve":
      return "Approve the update";
    case "working":
      return "Updating Farstep";
    case "failed":
      return "The update did not finish";
    case "done":
    case undefined:
      return update !== null && update.calm !== true && update.changes.length > 0
        ? "Update Farstep"
        : null;
  }
};

/** The foot of the sidebar: this page is older than the server, or the server can be updated. */
export const UpdateLine = Html.component({
  name: "UpdateLine",
  model: Schema.Struct({ outdated: Schema.Boolean }),
  message: LineMessage,
  events: LineEvents,
  queries: { update: { query: GetUpdate, args: () => ({ refresh: false }) } },
})
  .make({
    init: () => ({ outdated: Session.isOutdated.now }),
    update: {
      GotNewVersion: ($) => $.evolve({ outdated: true }),
      ClickedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
      ClickedLink: ($) => $.emit(LineEvents.Navigated()),
    },
    subscriptions: () => [
      Subscription.make(
        "new-version",
        Stream.fromEventListener(globalThis, Session.NEW_VERSION).pipe(
          Stream.as(LineMessage.GotNewVersion()),
        ),
      ),
    ],
    view: (h, model) => {
      const update = AsyncResult.getOrElse(h.queries.update, () => null);
      const text = lineText(update);

      if (model.outdated && update?.run?.state !== "working")
        return h.div.class("side-update").children(
          h.button
            .class("side-row")
            .attr("type", "button")
            .attr("title", "Farstep was updated. This page still shows the older version.")
            .on("click", LineMessage.ClickedReload())
            .children(
              h.span.class("side-icon").children(icon(h, "reload", 18)),
              h.span.class("side-label").children("Reload to finish the update"),
            ),
        );

      return text === null
        ? h.div
        : h.div.class("side-update").children(
            h.a
              .class("side-row")
              .attr("href", AppRoute.General.href())
              .on("click", LineMessage.ClickedLink())
              .children(
                h.span.class("side-icon").children(icon(h, "download", 18)),
                h.span.class("side-label").children(text),
              ),
          );
    },
  })
  .pipe(Component.provide([GetUpdate.layer]));
