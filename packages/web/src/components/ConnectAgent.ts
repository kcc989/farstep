import { ProjectId } from "@farstep/contract/Ids";
import { ConsentAnswer } from "@farstep/contract/OutsideAgent";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
import { AnswerConsent, AskConsent, ConsentReply } from "../client/OutsideAgents.ts";
import { ListProjects } from "../client/Rpc.ts";
import { mark } from "../ui/Icons.ts";
import type { Children } from "../ui/Settings.ts";
import { flipped, givable, projectSwitches } from "./OutsideAgents.ts";

const Message = UiSchema.TaggedEnum({
  Asked: { reply: ConsentReply },
  Flipped: { id: ProjectId },
  ClickedConnect: {},
  ClickedNo: {},
  Answered: { reply: ConsentReply, yes: Schema.Boolean },
});

/**
 * An agent outside Farstep asks to work with projects (docs/outside-agents.md). The person picks
 * them. The agent wrote its name itself, so the page also says where the answer goes.
 */
export const ConnectAgentPage = Html.component({
  name: "ConnectAgent",
  props: Schema.Struct({}),
  model: Schema.Struct({
    asks: Schema.NullOr(ConsentAnswer),
    picked: Schema.Array(ProjectId),
    error: Schema.NullOr(Schema.String),
    done: Schema.NullOr(Schema.Literals(["yes", "no"])),
  }),
  message: Message,
  queries: { projects: { query: ListProjects, args: () => ({}) } },
})
  .make({
    init: ($) =>
      $.set({ asks: null, picked: [], error: null, done: null }).run(
        AskConsent.make().pipe(Command.map((reply) => Message.Asked({ reply }))),
      ),
    update: {
      Asked: ($, { reply }) =>
        reply.ok ? $.evolve({ asks: reply.answer }) : $.evolve({ error: reply.why }),
      Flipped: ($, { id }) => $.evolve({ picked: (ids) => flipped(ids, id), error: null }),
      ClickedConnect: ($) =>
        $.evolve({ error: null }).run(
          AnswerConsent.make({ projectIds: $.model.picked }).pipe(
            Command.map((reply) => Message.Answered({ reply, yes: true })),
          ),
        ),
      ClickedNo: ($) =>
        $.evolve({ error: null }).run(
          AnswerConsent.make({ projectIds: null }).pipe(
            Command.map((reply) => Message.Answered({ reply, yes: false })),
          ),
        ),
      Answered: ($, { reply, yes }) =>
        reply.ok ? $.evolve({ done: yes ? "yes" : "no" }) : $.evolve({ error: reply.why }),
    },
    view: (h, model) => {
      const { asks, done, error, picked } = model;
      const projects = givable(AsyncResult.getOrElse(h.queries.projects, () => []));
      const busy = h.isRunning(AnswerConsent);

      const card = (title: string, ...children: Children<typeof Message.Type, never>) =>
        h.div
          .class("gate")
          .children(
            h.div
              .class("gate-card form signin-card")
              .children(
                h.span.class("signin-mark").attr("aria-hidden", "true").children(mark(h, 44)),
                h.h1.children(title),
                ...children,
              ),
          );

      if (done !== null)
        return card(
          done === "yes" ? `${asks?.name ?? "The agent"} is connected` : "Not connected",
          h.p
            .class("muted signin-center")
            .children("You can close this page and go back to the agent."),
        );

      if (asks === null)
        return error === null
          ? card("Connecting an agent")
          : card(
              "This agent cannot connect",
              h.p.class("muted signin-center").attr("role", "alert").children(error),
              h.a
                .class("link-button signin-token-toggle")
                .attr("href", "/")
                .children("Open Farstep"),
            );

      return card(
        `Let ${asks.name} use your projects?`,
        h.p
          .class("muted")
          .children(
            "In the projects that you pick, it can read all threads, start threads and write to them. The threads run on your models. It cannot approve or merge for you.",
          ),
        projects.length === 0
          ? h.p
              .class("muted")
              .children(
                isLoading(h.queries.projects)
                  ? "Loading your projects"
                  : "You have no project yet. Make one first.",
              )
          : projectSwitches(h, projects, picked, (id) => Message.Flipped({ id })),
        h.p
          .class("signin-notice")
          .children(
            `${asks.host === null ? "The access goes to an app on this device." : `The access goes to ${asks.host}.`} Connect only if you started this yourself. The agent chose the name that you see.`,
          ),
        error === null ? null : h.p.class("bad").attr("role", "alert").children(error),
        h.button
          .class("button button-primary signin-wide")
          .attr("type", "button")
          .disabled(busy || picked.length === 0)
          .on("click", Message.ClickedConnect())
          .children(picked.length < 2 ? "Connect" : `Connect to ${picked.length} projects`),
        h.button
          .class("link-button signin-token-toggle")
          .attr("type", "button")
          .disabled(busy)
          .on("click", Message.ClickedNo())
          .children("Do not connect"),
      );
    },
  })
  .pipe(Component.provide([ListProjects.layer, AskConsent.layer, AnswerConsent.layer]));
