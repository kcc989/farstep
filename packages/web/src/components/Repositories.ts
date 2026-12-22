import { Invalid } from "@farstep/contract/Errors";
import {
  defaultAppName,
  type GitHubLookup,
  type GitHubRepositories,
  type GitHubRepository,
  type GitHubStatus,
  slugIn,
} from "@farstep/contract/GitHub";
import { Repository } from "@farstep/contract/Project";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  FindGitHubRepo,
  GetGitHub,
  GetMe,
  ListGitHubBranches,
  ListGitHubRepos,
  StartGitHubApp,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";

/* ---------- Pick a repository from GitHub ---------- */

const PickerMessage = UiSchema.TaggedEnum({
  /** The GitHub status or the person loaded: without an App, an admin gets a link that makes it. */
  LoadedSetup: {},
  Started: { url: Schema.NullOr(Schema.String) },
  ChangedQuery: { value: Schema.String },
  Moved: { index: Schema.Number },
  Picked: { slug: Schema.String, branch: Schema.String },
  ClickedFind: { slug: Schema.String },
  ClickedClose: {},
});

type PickerMsg = typeof PickerMessage.Type;

const PickerEvents = UiSchema.TaggedEnum({
  Picked: { repository: Repository },
  Closed: {},
});

type H = Html.H<PickerMsg>;

/** More rows than this are not read by anyone: the person types instead. */
const SHOWN = 60;

const matching = (repositories: ReadonlyArray<GitHubRepository>, query: string) => {
  const words = (slugIn(query) ?? query).toLowerCase().split(/\s+/);

  return repositories.filter((repo) => {
    const text = `${repo.slug} ${repo.description ?? ""}`.toLowerCase();

    return words.every((word) => text.includes(word));
  });
};

const sameSlug = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const outside = (h: H, href: string, label: string, primary = false) =>
  h.a
    .class(primary ? "button button-primary" : "repo-link")
    .attr("href", href)
    .attr("target", "_blank")
    .attr("rel", "noreferrer")
    .children(label, icon(h, "external", primary ? 14 : 12));

const installUrl = (slug: string) =>
  `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;

/** What stands in place of the list until the App is made and installed. */
const connect = (
  h: H,
  status: GitHubStatus,
  admin: boolean,
  startUrl: string | null,
  failed: boolean,
) => {
  if (!admin)
    return h.div
      .class("repo-connect")
      .children(
        h.p.children(
          "GitHub is not connected yet. An admin connects it in Settings > Integrations.",
        ),
      );

  if (status.app !== null)
    return h.div
      .class("repo-connect")
      .children(
        h.p.children(
          "One step is left: install the App and choose the repositories agents may use. They show up here.",
        ),
        outside(h, installUrl(status.app.slug), "Choose repositories on GitHub", true),
      );

  return h.div
    .class("repo-connect")
    .children(
      h.p.children(
        failed
          ? "The connection to GitHub could not be started. Try it in Settings > Integrations."
          : "Connect GitHub to choose from your repositories. GitHub asks you to confirm an App, then which repositories it may use. They show up here.",
      ),
      h.div
        .class("repo-connect-row")
        .children(
          startUrl === null
            ? failed
              ? null
              : h.span
                  .class("button button-primary")
                  .attr("aria-disabled", "true")
                  .children(spinner(h, 14), "Connect GitHub")
            : outside(h, startUrl, "Connect GitHub", true),
          h.a
            .class("repo-link")
            .attr("href", AppRoute.Integrations.href())
            .children("Use an organization"),
        ),
    );
};

const repoRow = (
  h: H,
  repo: GitHubRepository,
  options: { readonly selected: boolean; readonly added: boolean; readonly note: string | null },
) => {
  const [owner = "", name = ""] = repo.slug.split("/");

  return h.button
    .key(repo.slug)
    .class("repo-row", options.selected && "selected")
    .attr("type", "button")
    .attr("role", "option")
    .attr("aria-selected", options.selected ? "true" : "false")
    .disabled(options.added)
    .on("click", PickerMessage.Picked({ slug: repo.slug, branch: repo.defaultBranch }))
    .children(
      h.span
        .class("repo-row-glyph")
        .attr("title", repo.private ? "Private" : "Public")
        .children(icon(h, repo.private ? "lock" : "book", 15)),
      h.span
        .class("repo-row-text")
        .children(
          h.span
            .class("repo-row-name")
            .children(h.span.class("repo-row-owner").children(`${owner}/`), name),
          options.note === null && repo.description === null
            ? null
            : h.span.class("repo-row-sub").children(options.note ?? repo.description ?? ""),
        ),
      h.span
        .class("repo-row-meta")
        .children(
          options.added ? "Added" : repo.pushedAt === null ? "" : ago(repo.pushedAt, Date.now()),
        ),
    );
};

/** What a lookup by name says when it has no repository to show. */
const notFound = (h: H, slug: string, status: GitHubStatus) => {
  const owner = slug.split("/")[0] ?? "";
  const install = status.installations.find((item) => sameSlug(item.account, owner));

  return h.div
    .class("repo-note")
    .attr("role", "status")
    .children(
      h.span.children(`Farstep cannot see ${slug} on GitHub. Check the name, or its access.`),
      install === undefined
        ? h.button
            .class("repo-link")
            .attr("type", "button")
            .on("click", PickerMessage.Picked({ slug, branch: "main" }))
            .children("Add it anyway")
        : outside(h, install.manageUrl, "Change access"),
    );
};

const NO_REPOS: GitHubRepositories = { repositories: [], truncated: [], failed: [] };

/** Search the repositories the GitHub App may use, or find one by name. */
export const RepoPicker = Html.component({
  name: "RepoPicker",
  props: Schema.Struct({
    /** Slugs the project already has. */
    taken: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    query: Schema.String,
    index: Schema.Number,
    /** The owner/name to look up on GitHub, once asked for. */
    find: Schema.NullOr(Schema.String),
    /** Making the App: "asked" while the link is on its way. */
    start: Schema.Literals(["none", "asked", "ready", "failed"]),
    startUrl: Schema.NullOr(Schema.String),
  }),
  message: PickerMessage,
  events: PickerEvents,
  queries: {
    github: {
      query: GetGitHub,
      args: () => ({}),
      onChange: () => PickerMessage.LoadedSetup(),
    },
    me: { query: GetMe, args: () => ({}), onChange: () => PickerMessage.LoadedSetup() },
    repos: {
      query: ListGitHubRepos,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.github, () => null)?.installations.length ? {} : undefined,
    },
    found: {
      query: FindGitHubRepo,
      args: ({ model }) => (model.find === null ? undefined : { slug: model.find }),
    },
  },
})
  .make({
    init: () => ({ query: "", index: 0, find: null, start: "none" as const, startUrl: null }),
    update: {
      LoadedSetup: ($) => {
        const status = AsyncResult.getOrElse($.queries.github, () => null);
        const me = AsyncResult.getOrElse($.queries.me, () => null);

        if ($.model.start !== "none" || status === null || status.app !== null) return $.model;

        if (me?.member.role !== "admin") return $.model;

        // The link is ready before the click, so the click opens GitHub.
        return $.evolve({ start: "asked" as const }).run(
          StartGitHubApp.make({ name: defaultAppName(), organization: null }).pipe(
            Command.match({
              onSuccess: ({ url }) => PickerMessage.Started({ url }),
              onFailure: () => PickerMessage.Started({ url: null }),
            }),
          ),
        );
      },
      Started: ($, { url }) =>
        $.evolve({ start: url === null ? ("failed" as const) : ("ready" as const), startUrl: url }),
      ChangedQuery: ($, { value }) => $.evolve({ query: value, index: 0, find: null }),
      Moved: ($, { index }) => $.evolve({ index }),
      ClickedFind: ($, { slug }) => $.evolve({ find: slug, index: 0 }),
      Picked: ($, { slug, branch }) =>
        $.evolve({ query: "", index: 0, find: null }).emit(
          PickerEvents.Picked({ repository: { slug, defaultBranch: branch } }),
        ),
      ClickedClose: ($) => $.emit(PickerEvents.Closed()),
    },
    view: (h, model) => {
      const status = AsyncResult.getOrElse(h.queries.github, () => null);
      const admin = AsyncResult.getOrElse(h.queries.me, () => null)?.member.role === "admin";
      const connected = (status?.installations.length ?? 0) > 0;
      const listed = AsyncResult.getOrElse(h.queries.repos, () => NO_REPOS);

      const loading =
        connected &&
        AsyncResult.match(h.queries.repos, {
          onInitial: () => true,
          onFailure: () => false,
          onSuccess: () => false,
        });

      const found: GitHubLookup | null =
        model.find === null ? null : AsyncResult.getOrElse(h.queries.found, () => null);

      const matches = matching(listed.repositories, model.query);

      const rows =
        found === null ||
        listed.repositories.some((repo) => sameSlug(repo.slug, found.repository.slug))
          ? matches.slice(0, SHOWN)
          : [found.repository];

      const typed = slugIn(model.query);

      /** A whole name that the list does not have: GitHub may know it. */
      const unknown =
        typed !== null &&
        model.find === null &&
        !loading &&
        !listed.repositories.some((repo) => sameSlug(repo.slug, typed))
          ? typed
          : null;

      const isTaken = (slug: string) => h.props.taken.some((item) => sameSlug(item, slug));
      const count = rows.length + (unknown === null ? 0 : 1);
      const index = Math.min(model.index, Math.max(0, count - 1));

      const choose = () => {
        const row = rows[index];

        if (row !== undefined)
          return isTaken(row.slug)
            ? undefined
            : PickerMessage.Picked({ slug: row.slug, branch: row.defaultBranch });

        return unknown === null ? undefined : PickerMessage.ClickedFind({ slug: unknown });
      };

      const lookup =
        model.find === null
          ? null
          : AsyncResult.match(h.queries.found, {
              onInitial: () => h.p.class("repo-note").children("Looking on GitHub"),
              onFailure: ({ cause }) => {
                const error = Cause.squash(cause);

                return h.p
                  .class("repo-note bad")
                  .attr("role", "alert")
                  .children(error instanceof Invalid ? error.message : "GitHub could not be read.");
              },
              onSuccess: ({ value }) =>
                value === null && status !== null ? notFound(h, model.find ?? "", status) : null,
            });

      const failedAccounts = listed.failed.join(", ");

      return h.div.class("repo-picker").children(
        h.div.class("repo-search").children(
          icon(h, "search", 15),
          h.input
            .onMount(FocusField())
            .attr(
              "placeholder",
              connected ? "Search repositories" : "owner/name of a public repository",
            )
            .attr("aria-label", "Search repositories, or paste a GitHub address")
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .attr("data-1p-ignore", "")
            .attr("data-lpignore", "true")
            .attr("role", "combobox")
            .attr("aria-expanded", "true")
            .value(model.query)
            .on("input", ({ value }) => PickerMessage.ChangedQuery({ value }))
            .on(
              "keydown",
              ({ key, composing }) => {
                if (composing) return undefined;

                if (key === "Escape") return PickerMessage.ClickedClose();

                if (key === "ArrowDown")
                  return PickerMessage.Moved({ index: Math.min(count - 1, index + 1) });

                if (key === "ArrowUp")
                  return PickerMessage.Moved({ index: Math.max(0, index - 1) });

                // Enter never submits the form around the picker.
                return key === "Enter" ? (choose() ?? PickerMessage.Moved({ index })) : undefined;
              },
              { preventDefault: true },
            ),
          h.button
            .class("icon-button")
            .attr("type", "button")
            .attr("aria-label", "Close the repository list")
            .on("click", PickerMessage.ClickedClose())
            .children(icon(h, "close", 14)),
        ),
        status === null
          ? h.p.class("repo-note").children(
              AsyncResult.match(h.queries.github, {
                onInitial: () => "Loading",
                onFailure: () => "The GitHub connection could not be read.",
                onSuccess: () => "",
              }),
            )
          : !connected && model.query === ""
            ? connect(h, status, admin, model.startUrl, model.start === "failed")
            : null,
        loading ? h.p.class("repo-note").children("Loading your repositories") : null,
        AsyncResult.match(h.queries.repos, {
          onInitial: () => null,
          onFailure: () =>
            h.p.class("repo-note bad").children("Your repositories could not be loaded."),
          onSuccess: () => null,
        }),
        count === 0
          ? null
          : h.div
              .class("repo-list")
              .attr("role", "listbox")
              .attr("aria-label", "Repositories")
              .children(
                rows.map((repo, at) =>
                  repoRow(h, repo, {
                    selected: at === index,
                    added: isTaken(repo.slug),
                    note:
                      found !== null &&
                      !found.connected &&
                      sameSlug(found.repository.slug, repo.slug)
                        ? "Agents can read it. To push, install the App on it."
                        : null,
                  }),
                ),
                unknown === null
                  ? null
                  : h.button
                      .key("find")
                      .class("repo-row", index === rows.length && "selected")
                      .attr("type", "button")
                      .attr("role", "option")
                      .attr("aria-selected", index === rows.length ? "true" : "false")
                      .on("click", PickerMessage.ClickedFind({ slug: unknown }))
                      .children(
                        h.span.class("repo-row-glyph").children(icon(h, "search", 15)),
                        h.span
                          .class("repo-row-text")
                          .children(
                            h.span.class("repo-row-name").children(`Find ${unknown} on GitHub`),
                          ),
                      ),
              ),
        lookup,
        connected && !loading && count === 0 && model.find === null
          ? h.p
              .class("repo-note")
              .children(
                model.query === ""
                  ? "The App may not use any repository yet."
                  : "Nothing matches. Type owner/name to look on all of GitHub.",
              )
          : null,
        listed.failed.length === 0
          ? null
          : h.p.class("repo-note").children(`GitHub did not answer for ${failedAccounts}.`),
        listed.truncated.length === 0
          ? null
          : h.p
              .class("repo-note")
              .children(
                `${listed.truncated.join(", ")} has more repositories. Type owner/name to find one.`,
              ),
        status !== null && connected
          ? h.div.class("repo-foot").children(
              h.span.children("Is one missing?"),
              status.installations.map((item) =>
                h.span
                  .key(String(item.id))
                  .children(outside(h, item.manageUrl, `Change access for ${item.account}`)),
              ),
            )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetGitHub.layer,
      GetMe.layer,
      ListGitHubRepos.layer,
      FindGitHubRepo.layer,
      StartGitHubApp.layer,
    ]),
  );

/* ---------- The branch work starts from ---------- */

const BranchMessage = UiSchema.TaggedEnum({ Changed: { value: Schema.String } });

const BranchEvents = UiSchema.TaggedEnum({ Picked: { branch: Schema.String } });

/** The base branch of a GitHub repository, chosen from the branches it has. */
export const BranchSelect = Html.component({
  name: "BranchSelect",
  props: Schema.Struct({ slug: Schema.String, branch: Schema.String }),
  model: Schema.Struct({}),
  message: BranchMessage,
  events: BranchEvents,
  queries: { branches: { query: ListGitHubBranches, args: ({ props }) => ({ slug: props.slug }) } },
})
  .make({
    init: () => ({}),
    update: { Changed: ($, { value }) => $.emit(BranchEvents.Picked({ branch: value })) },
    view: (h) => {
      const { branch, slug } = h.props;
      const read = AsyncResult.getOrElse(h.queries.branches, (): ReadonlyArray<string> => []);

      // GitHub lists at most 300 here, and the chosen one is always a choice.
      const names = read.includes(branch) ? read : [branch, ...read];

      return h.select
        .class("branch-select")
        .attr("aria-label", `Base branch of ${slug}`)
        .attr("title", "Threads branch from here")
        .on("change", ({ value }) => BranchMessage.Changed({ value }))
        .children(
          names.map((name) =>
            h.option
              .key(name)
              .attr("value", name)
              .selected(name === branch)
              .children(name),
          ),
        );
    },
  })
  .pipe(Component.provide([ListGitHubBranches.layer]));
