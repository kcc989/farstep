import type { Invalid } from "@farstep/contract/Errors";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ShownTag } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";

/*
 * What stands in place of something that did not load, or that is gone: what happened, and a way on
 * ("Errors and empty states" in DESIGN.md).
 */

/** Asks again for all that is on show: one lost connection often takes several parts of a screen. */
class ReadAgain extends Command.Service<ReadAgain>()("farstep/ReadAgain", {
  args: {},
  success: Schema.Void,
  invalidates: () => [ShownTag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

const Reload = Command.make("farstep/ReloadPage", {}, () =>
  Effect.sync(() => globalThis.location.reload()),
);

const Message = UiSchema.TaggedEnum({ ClickedAgain: {} });

/** The button alone, for a row that says itself what failed. The query needs `ShownTag`. */
export const TryAgain = Html.component({
  name: "TryAgain",
  props: Schema.Struct({
    /** Load the page again, for what no query can ask for again. */
    reload: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({}),
  message: Message,
})
  .make({
    init: () => ({}),
    update: {
      ClickedAgain: ($) =>
        $.run(
          $.props.reload === true
            ? Reload.make().pipe(Command.asNoop)
            : ReadAgain.make({}).pipe(Command.afterRefetch("15 seconds"), Command.asNoop),
        ),
    },
    view: (h) => {
      const trying = h.isRunning(ReadAgain);

      return h.button
        .class("button button-small")
        .attr("type", "button")
        .disabled(trying)
        .on("click", Message.ClickedAgain())
        .children(trying ? "Trying" : "Try again");
    },
  })
  .pipe(Component.provide([ReadAgain.layer]));

interface Way {
  readonly label: string;
  readonly href: string;
}

interface Failed {
  /** What happened, with no full stop: "The inbox did not load". */
  readonly title: string;
  readonly hint: string;
  /** The error as the machine said it. */
  readonly detail?: string | undefined;
  /** Where to go in place of another try, because it is gone. */
  readonly way?: Way;
  readonly again?: "reload";
}

/** Something that is gone always has a way on. */
type Gone = Failed & { readonly way: Way };

export const CHECK_CONNECTION = "Check your connection, then try again.";

const isInvalid = (error: unknown): error is Invalid => Predicate.isTagged(error, "Invalid");

/**
 * What the screen has, when only a later read of it failed: one lost read must not take away what a
 * person looks at. Something that is gone since then says so.
 */
export const lastGood = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): AsyncResult.AsyncResult<A, E> =>
  AsyncResult.isFailure(result) &&
  Option.isSome(result.previousSuccess) &&
  !Predicate.isTagged(Cause.squash(result.cause), "NotFound")
    ? result.previousSuccess.value
    : result;

/** What to say for a query that failed. `gone` is for an answer that there is no such thing. */
export const failureOf = (
  { cause }: Pick<AsyncResult.Failure<unknown, unknown>, "cause">,
  title: string,
  gone?: Failed,
): Failed => {
  const error = Cause.squash(cause);

  if (gone !== undefined && Predicate.isTagged(error, "NotFound")) return gone;

  // The server says in words what is wrong.
  if (isInvalid(error)) return { title, hint: error.message };

  return {
    title,
    hint: CHECK_CONNECTION,
    detail: error instanceof Error && error.message !== "" ? error.message : undefined,
  };
};

/** The box: what failed, what to do, and the button. */
export const failedBox = <Msg>(h: Html.H<Msg>, { again, detail, hint, title, way }: Failed) =>
  h.div
    .class("fault load-failed")
    .attr("role", "alert")
    .children(
      icon(h, "info", 16, 2),
      h.div
        .class("fault-body")
        .children(
          h.div.class("fault-title").children(title),
          h.div.class("fault-hint").children(hint),
          detail === undefined
            ? null
            : h.details
                .class("fault-detail")
                .children(
                  h.summary.children("Details", icon(h, "chevronRight", 12, 2.4)),
                  h.pre.class("code").children(detail),
                ),
        ),
      way === undefined
        ? TryAgain(h, { key: "try-again", props: { reload: again === "reload" } })
        : h.a.class("button button-small").attr("href", way.href).children(way.label),
    );

/** The box of a query that failed. */
export const loadFailed = <Msg>(
  h: Html.H<Msg>,
  failure: Pick<AsyncResult.Failure<unknown, unknown>, "cause">,
  title: string,
  gone?: Failed,
) => failedBox(h, failureOf(failure, title, gone));

const WHY_GONE = "Someone deleted it, or you have no access to it.";

const toProject = (projectId: string) => ({
  label: "Open the project",
  href: AppRoute.Project.href({ params: { projectId } }),
});

export const PROJECT_GONE: Gone = {
  title: "This project is gone",
  hint: WHY_GONE,
  way: { label: "All projects", href: AppRoute.Projects.href() },
};

export const CHAT_GONE: Gone = {
  title: "This chat is gone",
  hint: WHY_GONE,
  way: { label: "New chat", href: AppRoute.Home.href() },
};

export const threadGone = (projectId: string): Gone => ({
  title: "This thread is gone",
  hint: WHY_GONE,
  way: toProject(projectId),
});

export const artifactGone = (projectId: string): Gone => ({
  title: "This artifact is gone",
  hint: WHY_GONE,
  way: toProject(projectId),
});

/** In place of a whole project, chat or thread, under a bar with the way back on a phone. */
export const failedScreen = <Msg>(h: Html.H<Msg>, failed: Failed, back: Way) =>
  h.section.class("thread").children(
    h.header.class("thread-head").children(
      h.a
        .class("icon-button thread-back")
        .attr("href", back.href)
        .attr("aria-label", back.label)
        .children(icon(h, "back", 18)),
    ),
    h.div.class("failed-screen").children(failedBox(h, failed)),
  );
