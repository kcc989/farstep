import { ProjectId } from "@farstep/contract/Ids";
import { ConsentAnswer, type ConsentBody, OUTSIDE_PATHS } from "@farstep/contract/OutsideAgent";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import * as Session from "./Session.ts";

/** What the server says of an outside agent that asks for access, or why it asks in vain. */
export const ConsentReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), answer: ConsentAnswer }),
  Schema.Struct({ ok: Schema.Literal(false), why: Schema.String }),
]);

type ConsentReply = typeof ConsentReply.Type;

const refused = (why: string): ConsentReply => ({ ok: false, why });

const post = (body: ConsentBody) =>
  Effect.tryPromise(() =>
    Session.accessAwareFetch(`${Session.apiUrl()}${OUTSIDE_PATHS.consent}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...Session.apiHeaders() },
      body: JSON.stringify(body),
    }).then(async (response) => ({ ok: response.ok, text: await response.text() })),
  ).pipe(
    Effect.flatMap(({ ok, text }) =>
      ok
        ? Schema.decodeUnknownEffect(Schema.fromJsonString(ConsentAnswer))(text).pipe(
            Effect.map((answer): ConsentReply => ({ ok: true, answer })),
          )
        : Effect.succeed(refused(text.trim())),
    ),
    Effect.orElseSucceed(() => refused("Can't reach the server. Try again.")),
  );

/** Another site must not show the page in a frame, where a press can be meant for something else. */
const framed = () => globalThis.top !== globalThis.self;

/** Who asks. */
export class AskConsent extends Command.Service<AskConsent>()("farstep/AskConsent", {
  success: ConsentReply,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      framed()
        ? Effect.succeed(refused("Open this page in a window of its own."))
        : post({ query: globalThis.location.search }),
    ),
  );
}

/** Sends the person's answer, and takes the browser back to the agent. Null: they said no. */
export class AnswerConsent extends Command.Service<AnswerConsent>()("farstep/AnswerConsent", {
  args: { projectIds: Schema.NullOr(Schema.Array(ProjectId)) },
  success: ConsentReply,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectIds }) =>
      post({ query: globalThis.location.search, projectIds }).pipe(
        Effect.tap((reply) =>
          Effect.sync(() => {
            if (reply.ok && reply.answer.next !== null)
              globalThis.location.assign(reply.answer.next);
          }),
        ),
      ),
    ),
  );
}
