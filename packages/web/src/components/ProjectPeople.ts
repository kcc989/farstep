import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import { type Project, ProjectSharing, SharedReplies } from "@farstep/contract/Project";
import type { Person } from "@farstep/contract/User";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
import {
  GetMe,
  GetProject,
  ListPeople,
  ListTeamCredentials,
  SetProjectSharing,
  ShareProject,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName, spinner } from "../ui/Icons.ts";
import { loadFailed, PROJECT_GONE, lastGood } from "./LoadFailed.ts";

const Navigation = Router.navigable(AppRoute);

const Access = ProjectSharing.fields.access;

type Access = typeof Access.Type;

/** A choice between everyone and picked people, as two cards. */
export const accessChoices = <Msg>(
  h: Html.H<Msg>,
  current: Access | null,
  pick: (access: Access) => Msg,
  disabled = false,
) => {
  const choices: ReadonlyArray<{
    readonly access: Access;
    readonly glyph: IconName;
    readonly title: string;
    readonly text: string;
  }> = [
    {
      access: "everyone",
      glyph: "globe",
      title: "Everyone here",
      text: "All people on this Farstep, now and later.",
    },
    {
      access: "members",
      glyph: "people",
      title: "Picked people",
      text: "Only the people you add. Others do not see it.",
    },
  ];

  return h.div
    .class("np-choices")
    .attr("role", "group")
    .attr("aria-label", "Who can use it")
    .children(
      choices.map(({ access, glyph, title, text }) =>
        h.button
          .key(access)
          .class("np-choice", current === access && "selected")
          .attr("type", "button")
          .attr("aria-pressed", current === access ? "true" : "false")
          .disabled(disabled)
          .on("click", pick(access))
          .children(
            icon(h, glyph, 17),
            h.span
              .class("np-choice-text")
              .children(
                h.span.class("np-choice-title").children(title),
                h.span.class("np-choice-sub").children(text),
              ),
          ),
      ),
    );
};

/** One person, with what can be done about them at the right. */
export const personRow = <Msg, R>(
  h: Html.H<Msg>,
  person: Person,
  note: string,
  action: View.Content<Msg, R> | null,
) =>
  h.div
    .key(person.id)
    .class("setting-row person-row")
    .children(
      h.span.class("avatar").children((person.name.trim()[0] ?? "·").toUpperCase()),
      h.div
        .class("person-text")
        .children(
          h.span
            .class("setting-row-label")
            .children(
              person.name,
              note === "" ? null : h.span.class("muted").children(` (${note})`),
            ),
          h.span
            .class("setting-row-meta")
            .children(
              person.email.endsWith("@users.farstep.invalid") ? "No email yet" : person.email,
            ),
        ),
      action,
    );

/** Said before a share: what an organization key is, when there is none. */
export const noTeamKey = <Msg>(h: Html.H<Msg>, admin: boolean) =>
  h.div
    .class("notice-card")
    .children(
      h.p.children(
        "Shared projects run on a key of your organization, and there is no working key yet.",
      ),
      admin
        ? h.div.children(
            h.a
              .class("button button-small")
              .attr("href", AppRoute.Team.href())
              .children("Add an organization key"),
          )
        : h.p.children("Ask an admin to add one in Settings > Team."),
    );

const Message = UiSchema.TaggedEnum({
  PickedAccess: { access: Access },
  ClickedAdd: { id: Schema.String },
  ClickedRemove: { id: Schema.String },
  ToggledConnections: { on: Schema.Boolean },
  ClickedShare: {},
  Shared: { error: Schema.NullOr(Schema.String) },
  ChangedAccess: { access: Access },
  PickedReplies: { replies: SharedReplies },
  AddedPerson: { id: Schema.String },
  RemovedPerson: { id: Schema.String },
  ClickedLeave: {},
  CancelledLeave: {},
  ConfirmedLeave: {},
  Left: {},
  Saved: { error: Schema.NullOr(Schema.String) },
  Navigated: {},
});

const reasonOf = (error: Error) =>
  error instanceof Invalid ? error.message : "That did not work. Try again.";

const save = (change: Parameters<typeof SetProjectSharing.make>[0]) =>
  SetProjectSharing.make(change).pipe(
    Command.match({
      onSuccess: () => Message.Saved({ error: null }),
      onFailure: (error) => Message.Saved({ error: reasonOf(error) }),
    }),
  );

const repliesLabel: Record<SharedReplies, string> = {
  auto: "When a message is for it",
  mention: "Only on @Farstep",
};

/** Project settings > People: share a project, and who is in a shared one. */
export const ProjectPeoplePage = Html.component({
  name: "ProjectPeoplePage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    /** The share form, before the project is shared. */
    access: Access,
    picked: Schema.Array(Schema.String),
    keepConnections: Schema.Boolean,
    leaving: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    people: { query: ListPeople, args: () => ({}) },
    keys: { query: ListTeamCredentials, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      access: "members" as const,
      picked: [],
      keepConnections: false,
      leaving: false,
      error: null,
    }),
    update: {
      PickedAccess: ($, { access }) => $.evolve({ access, error: null }),
      ClickedAdd: ($, { id }) =>
        $.evolve({ picked: (picked) => [...picked.filter((item) => item !== id), id] }),
      ClickedRemove: ($, { id }) =>
        $.evolve({ picked: (picked) => picked.filter((item) => item !== id) }),
      ToggledConnections: ($, { on }) => $.evolve({ keepConnections: on }),
      ClickedShare: ($) =>
        $.evolve({ error: null }).run(
          ShareProject.make({
            projectId: ProjectId.make($.props.projectId),
            access: $.model.access,
            members: $.model.access === "everyone" ? [] : $.model.picked,
            keepConnections: $.model.keepConnections,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Shared({ error: null }),
              onFailure: (error) => Message.Shared({ error: reasonOf(error) }),
            }),
          ),
        ),
      Shared: ($, { error }) => $.evolve({ error }),
      ChangedAccess: ($, { access }) =>
        $.evolve({ error: null }).run(
          save({ projectId: ProjectId.make($.props.projectId), access }),
        ),
      PickedReplies: ($, { replies }) =>
        $.evolve({ error: null }).run(
          save({ projectId: ProjectId.make($.props.projectId), replies }),
        ),
      AddedPerson: ($, { id }) => {
        const sharing = AsyncResult.getOrElse($.queries.project, () => null)?.sharing;

        return sharing === undefined
          ? $.model
          : $.evolve({ error: null }).run(
              save({
                projectId: ProjectId.make($.props.projectId),
                members: [...sharing.members, id],
              }),
            );
      },
      RemovedPerson: ($, { id }) => {
        const sharing = AsyncResult.getOrElse($.queries.project, () => null)?.sharing;

        return sharing === undefined
          ? $.model
          : $.evolve({ error: null }).run(
              save({
                projectId: ProjectId.make($.props.projectId),
                members: sharing.members.filter((item) => item !== id),
              }),
            );
      },
      ClickedLeave: ($) => $.evolve({ leaving: true, error: null }),
      CancelledLeave: ($) => $.evolve({ leaving: false }),
      ConfirmedLeave: ($) => {
        const sharing = AsyncResult.getOrElse($.queries.project, () => null)?.sharing;
        const me = AsyncResult.getOrElse($.queries.me, () => null)?.member.id;

        return sharing === undefined || me === undefined
          ? $.model
          : $.evolve({ leaving: false }).run(
              SetProjectSharing.make({
                projectId: ProjectId.make($.props.projectId),
                members: sharing.members.filter((item) => item !== me),
              }).pipe(
                Command.match({
                  onSuccess: () => Message.Left(),
                  onFailure: (error) => Message.Saved({ error: reasonOf(error) }),
                }),
              ),
            );
      },
      // The project is closed to them now.
      Left: ($) => $.run(Navigation.Home.replace({}).pipe(Command.map(() => Message.Navigated()))),
      Saved: ($, { error }) => $.evolve({ error }),
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      const people: ReadonlyArray<Person> = AsyncResult.getOrElse(h.queries.people, () => []);
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
      const admin = me?.role === "admin";
      const saving = h.isRunning(SetProjectSharing);

      const hasKey = AsyncResult.match(h.queries.keys, {
        onInitial: () => true,
        onFailure: () => true,
        onSuccess: ({ value }) => value.some((key) => key.status !== "failed"),
      });

      const page = (
        sub: string,
        ...content: ReadonlyArray<View.Content<typeof Message.Type, never> | null>
      ) =>
        h.section
          .class("page settings-page")
          .children(
            h.div
              .class("page-head")
              .children(
                h.div
                  .class("page-head-text")
                  .children(
                    h.h1.class("page-title").children("People"),
                    h.p.class("page-sub").children(sub),
                  ),
              ),
            ...content,
            model.error === null
              ? null
              : h.p.class("bad").attr("role", "alert").children(model.error),
          );

      const adder = (
        title: string,
        others: ReadonlyArray<Person>,
        add: (id: string) => typeof Message.Type,
      ) =>
        h.div
          .class("setting")
          .children(
            h.h2.class("setting-title").children(title),
            others.length === 0
              ? h.div
                  .class("setting-list")
                  .children(
                    h.p
                      .class("setting-sub")
                      .children(
                        admin
                          ? "There is nobody else to add. Invite people in Settings > Team."
                          : "There is nobody else to add. Ask an admin to invite people in Settings > Team.",
                      ),
                    admin
                      ? h.div.children(
                          h.a
                            .class("button button-small")
                            .attr("href", AppRoute.Team.href())
                            .children("Invite people"),
                        )
                      : null,
                  )
              : h.div
                  .class("setting-list")
                  .children(
                    others.map((person) =>
                      personRow(
                        h,
                        person,
                        "",
                        h.button
                          .class("button button-small")
                          .attr("type", "button")
                          .attr("aria-label", `Add ${person.name}`)
                          .disabled(saving)
                          .on("click", add(person.id))
                          .children("Add"),
                      ),
                    ),
                  ),
          );

      const shareForm = (project: Project) => {
        const what = project.kind === "conversation" ? "chat" : "project";
        const picked = people.filter((person) => model.picked.includes(person.id));

        const others = people.filter(
          (person) => person.id !== me?.id && !model.picked.includes(person.id),
        );

        const connections = project.mcp.length;
        const busy = h.isRunning(ShareProject);

        return page(
          `Only you can open this ${what}. Share it, and everyone in it can write to the same threads.`,
          hasKey ? null : noTeamKey(h, admin),
          h.div.class("setting").children(
            h.h2.class("setting-title").children("Who can use it"),
            accessChoices(h, model.access, (access) => Message.PickedAccess({ access })),
            model.access === "everyone"
              ? null
              : h.div.class("setting-list").children(
                  picked.map((person) =>
                    personRow(
                      h,
                      person,
                      "",
                      h.button
                        .class("button button-quiet button-small")
                        .attr("type", "button")
                        .attr("aria-label", `Do not add ${person.name}`)
                        .on("click", Message.ClickedRemove({ id: person.id }))
                        .children("Remove"),
                    ),
                  ),
                ),
          ),
          model.access === "everyone"
            ? null
            : adder("Add people", others, (id) => Message.ClickedAdd({ id })),
          connections === 0
            ? null
            : h.label.class("check-row").children(
                h.input
                  .attr("type", "checkbox")
                  .prop("checked", model.keepConnections)
                  .on("change", ({ checked }) => Message.ToggledConnections({ on: checked })),
                h.span.children(
                  `Keep its ${connections === 1 ? "MCP connection" : `${connections} MCP connections`}. Everyone in the ${what} then uses your sign-in there.`,
                ),
              ),
          h.div
            .class("notice-card")
            .children(
              h.p.children(`Before you share this ${what}:`),
              h.ul
                .class("share-notes")
                .children(
                  h.li.children(
                    `The people in it can read all of it: every thread so far, its files and its memory.`,
                  ),
                  h.li.children("It cannot become private again."),
                  h.li.children(
                    "It runs on your organization's keys. Your own sign-ins, general memory, skills and preferences stay out of it.",
                  ),
                  h.li.children(
                    "Environment variables, network secrets and workspace files that are not saved to a repository stay behind.",
                  ),
                ),
            ),
          h.div.children(
            h.button
              .class("button button-primary")
              .attr("type", "button")
              .disabled(busy || !hasKey || (model.access === "members" && picked.length === 0))
              .on("click", Message.ClickedShare())
              .children(busy ? spinner(h, 14) : null, busy ? "Sharing" : `Share ${what}`),
          ),
        );
      };

      const manage = (project: Project, sharing: ProjectSharing) => {
        const what = project.kind === "conversation" ? "chat" : "project";
        const mayClose = admin || me?.id === sharing.sharedBy;
        const members = people.filter((person) => sharing.members.includes(person.id));
        const others = people.filter((person) => !sharing.members.includes(person.id));

        const action = (person: Person) => {
          if (person.id === sharing.sharedBy) return null;

          if (person.id === me?.id)
            return model.leaving
              ? h.div
                  .class("button-row")
                  .children(
                    h.button
                      .class("button button-danger button-small")
                      .attr("type", "button")
                      .on("click", Message.ConfirmedLeave())
                      .children("Leave"),
                    h.button
                      .class("button button-small")
                      .attr("type", "button")
                      .on("click", Message.CancelledLeave())
                      .children("Stay"),
                  )
              : h.button
                  .class("button button-quiet button-small")
                  .attr("type", "button")
                  .on("click", Message.ClickedLeave())
                  .children("Leave");

          return mayClose
            ? h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .attr("aria-label", `Remove ${person.name}`)
                .disabled(saving)
                .on("click", Message.RemovedPerson({ id: person.id }))
                .children("Remove")
            : null;
        };

        const noteOf = (person: Person) =>
          [person.id === me?.id ? "you" : "", person.id === sharing.sharedBy ? "shared it" : ""]
            .filter((note) => note !== "")
            .join(", ");

        return page(
          `Everyone in this ${what} can write to every thread, stop the agent and change the settings.`,
          h.div.class("setting").children(
            h.h2.class("setting-title").children("Who can use it"),
            accessChoices(
              h,
              sharing.access,
              (access) => Message.ChangedAccess({ access }),
              !mayClose || saving,
            ),
            mayClose
              ? null
              : h.p
                  .class("setting-sub")
                  .children("Only the person who shared it or an admin can change this."),
            sharing.access === "everyone"
              ? null
              : h.div
                  .class("setting-list")
                  .children(
                    members.map((person) => personRow(h, person, noteOf(person), action(person))),
                  ),
          ),
          sharing.access === "everyone"
            ? null
            : adder("Add people", others, (id) => Message.AddedPerson({ id })),
          h.div.class("setting").children(
            h.div.children(
              h.h2.class("setting-title").children("When Farstep answers in the main chat"),
              h.p
                .class("setting-sub")
                .children(
                  "Farstep reads each message, also the ones it does not answer. In other threads it always answers.",
                ),
            ),
            h.div
              .class("segmented")
              .attr("role", "radiogroup")
              .attr("aria-label", "When Farstep answers")
              .children(
                SharedReplies.literals.map((replies) =>
                  h.button
                    .key(replies)
                    .attr("type", "button")
                    .class("segment", sharing.replies === replies && "selected")
                    .attr("role", "radio")
                    .attr("aria-checked", sharing.replies === replies ? "true" : "false")
                    .disabled(saving)
                    .on("click", Message.PickedReplies({ replies }))
                    .children(repliesLabel[replies]),
                ),
              ),
          ),
        );
      };

      const loading = h.section
        .class("page settings-page")
        .children(h.p.class("page-loading").children("Loading people"));

      if (isLoading(h.queries.project, h.queries.people, h.queries.me)) return loading;

      return AsyncResult.match(lastGood(h.queries.project), {
        onInitial: () => loading,
        onFailure: (failure) =>
          h.section
            .class("page settings-page")
            .children(loadFailed(h, failure, "This project did not load", PROJECT_GONE)),
        onSuccess: ({ value }) =>
          value.sharing === undefined ? shareForm(value) : manage(value, value.sharing),
      });
    },
  })
  .pipe(
    Component.provide([
      GetProject.layer,
      ListPeople.layer,
      ListTeamCredentials.layer,
      GetMe.layer,
      ShareProject.layer,
      SetProjectSharing.layer,
    ]),
  );
