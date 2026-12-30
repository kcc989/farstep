import { SharedEntry, SharedThread } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Query, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { ShownTag } from "../client/Rpc.ts";
import { accessHeaders, apiUrl } from "../client/Session.ts";
import { icon } from "../ui/Icons.ts";
import { said } from "./SentComments.ts";
import { pictureLinks } from "./Picture.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/**
 * A shared thread, read with no owner token. Null when the link is off or never existed.
 * This page never claims or signs in: a visitor is not the owner.
 */
export class GetSharedThread extends Query.Service<GetSharedThread>()("farstep/GetSharedThread", {
  args: { token: Schema.String },
  success: Schema.NullOr(SharedThread),
  staleTime: "1 minute",
  tags: [ShownTag],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ token }) =>
      Effect.tryPromise(() =>
        fetch(`${apiUrl()}/shared/${encodeURIComponent(token)}`, { headers: accessHeaders() }),
      ).pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.tryPromise(() => response.json()).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(SharedThread)),
              )
            : Effect.succeed(null),
        ),
        Effect.orElseSucceed(() => null),
      ),
    ),
  );
}

const SharedMessage = UiSchema.TaggedEnum({ Ignored: {} });

type H = Html.H<typeof SharedMessage.Type>;

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

/** Consecutive tool calls fold into one quiet line, as in the app. */
const linesOf = (h: H, entries: ReadonlyArray<SharedEntry>) => {
  const out: Array<View.Content<typeof SharedMessage.Type, never>> = [];
  let tools: Array<string> = [];

  const flush = (key: string) => {
    if (tools.length === 0) return;

    const names = [...new Set(tools)];

    out.push(
      h.div
        .key(`tools-${key}`)
        .class("shared-tools")
        .children(
          `Used ${tools.length === 1 ? "1 tool" : `${tools.length} tools`}: ${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""}`,
        ),
    );
    tools = [];
  };

  for (const entry of entries) {
    if (SharedEntry.guards.Tool(entry)) {
      tools.push(entry.name);
      continue;
    }

    flush(entry.id);

    out.push(
      SharedEntry.match(entry, {
        User: (value) =>
          h.div
            .key(value.id)
            .class("block block-user")
            .children(said(h, value.id, value, null)),
        Assistant: (value) =>
          h.div
            .key(value.id)
            .class("block block-agent")
            .children(
              Markdown.view(
                h,
                MarkdownParser.parseMarkdownLenient(value.text, { islands: {} }).document,
                { views: pictureLinks() },
              ).class("prose"),
            ),
        Tool: (value) => h.div.key(value.id),
        Artifact: (value) =>
          h.div
            .key(value.id)
            .class("shared-tools")
            .children(icon(h, "artifact", 14), `Artifact: ${value.title}`),
        Notice: (value) => h.div.key(value.id).class("notice").children(value.text),
      }),
    );
  }

  flush("end");

  return out;
};

/** The read-only page a shared link opens. */
export const SharedPage = Html.component({
  name: "SharedPage",
  props: Schema.Struct({ token: Schema.String }),
  model: Schema.Struct({}),
  message: SharedMessage,
  queries: {
    thread: { query: GetSharedThread, args: ({ props }) => ({ token: props.token }) },
  },
})
  .make({
    init: () => ({}),
    update: { Ignored: ($) => $.model },
    head: ({ queries }) =>
      AsyncResult.match(queries.thread, {
        onInitial: () => [],
        onFailure: () => [],
        onSuccess: ({ value }) => [Head.title(value?.title ?? "This link is off")],
      }),
    view: (h) =>
      h.main.class("shared").children(
        AsyncResult.match(lastGood(h.queries.thread), {
          onInitial: () => h.div.class("page-loading").children("Loading"),
          onFailure: (failure) =>
            h.div
              .class("failed-screen")
              .children(loadFailed(h, failure, "This shared thread did not load")),
          onSuccess: ({ value }) =>
            value === null
              ? h.div
                  .class("shared-missing")
                  .children(
                    h.h1.class("page-title").children("This link is off"),
                    h.p.class("muted").children("The owner turned it off, or it never existed."),
                  )
              : h.article
                  .class("shared-thread")
                  .children(
                    h.header
                      .class("shared-head")
                      .children(
                        h.h1.class("shared-title").children(value.title),
                        h.span
                          .class("shared-sub")
                          .children(`Shared ${day(value.sharedAt)} · read only`),
                      ),
                    h.div.class("transcript").children(linesOf(h, value.entries)),
                    h.footer.class("shared-foot").children("Made with Farstep"),
                  ),
        }),
      ),
  })
  .pipe(Component.provide([GetSharedThread.layer]));
