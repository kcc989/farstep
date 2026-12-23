import { Invalid } from "@farstep/contract/Errors";
import {
  defaultAppName,
  type GitHubLookup,
  type GitHubRepositories,
  type GitHubRepository,
  type GitHubStatus,
} from "@farstep/contract/GitHub";
import { type Named, repositoriesIn } from "@farstep/contract/GitHosts";
import { GITHUB, GitServer, Repository } from "@farstep/contract/Project";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  FindGitHostRepo,
  FindGitHubRepo,
  GetGitHub,
  GetMe,
  ListGitHostRepos,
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
  Picked: { repository: Repository },
  ClickedFind: { server: GitServer, slug: Schema.String },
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

/** A repository and the Git host it is on. */
interface Row {
  readonly server: GitServer;
  readonly repo: GitHubRepository;
}

const isGitHub = (server: GitServer) => server.address === GITHUB.address;

/** What people call the host. */
const hostLabel = (server: GitServer) => (isGitHub(server) ? "GitHub" : server.address);

const matching = (rows: ReadonlyArray<Row>, query: string, named: Named | undefined) => {
  const words = (named?.slug ?? query).toLowerCase().split(/\s+/);

  return rows.filter(({ server, repo }) => {
    const text = `${repo.slug} ${repo.description ?? ""} ${hostLabel(server)}`.toLowerCase();

    return words.every((word) => text.includes(word));
  });
};

const sameSlug = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isRow = (row: Row, { server, slug }: Named) =>
  row.server.address === server.address && sameSlug(row.repo.slug, slug);

/** What the project keeps. github.com is the host that is not written down. */
const pickedOf = (server: GitServer, slug: string, defaultBranch: string) =>
  PickerMessage.Picked({
    repository: isGitHub(server) ? { slug, defaultBranch } : { slug, defaultBranch, server },
  });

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
        h.p.children("GitHub is not connected yet. An admin connects it in Settings > Tools."),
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
          ? "The connection to GitHub could not be started. Try it in Settings > Tools."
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
            .attr("href", AppRoute.Tools.href())
            .children("Use an organization"),
        ),
    );
};

const repoRow = (
  h: H,
  { server, repo }: Row,
  options: { readonly selected: boolean; readonly added: boolean; readonly note: string | null },
) => {
  const cut = repo.slug.lastIndexOf("/") + 1;

  const about = [isGitHub(server) ? null : server.address, options.note ?? repo.description]
    .filter((part) => part !== null && part !== "")
    .join(" · ");

  return h.button
    .key(`${server.address}/${repo.slug}`)
    .class("repo-row", options.selected && "selected")
    .attr("type", "button")
    .attr("role", "option")
    .attr("aria-selected", options.selected ? "true" : "false")
    .disabled(options.added)
    .on("click", pickedOf(server, repo.slug, repo.defaultBranch))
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
            .children(
              h.span.class("repo-row-owner").children(repo.slug.slice(0, cut)),
              repo.slug.slice(cut),
            ),
          about === "" ? null : h.span.class("repo-row-sub").children(about),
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
            .on("click", pickedOf(GITHUB, slug, "main"))
            .children("Add it anyway")
        : outside(h, install.manageUrl, "Change access"),
    );
};

/** What stands below the list while a repository is looked up by name, and after. */
const lookupNote = <A, E>(
  h: H,
  host: string,
  result: AsyncResult.AsyncResult<A | null, E>,
  missing: View.Input<PickerMsg>,
) =>
  AsyncResult.match(result, {
    onInitial: () => h.p.class("repo-note").children(`Looking on ${host}`),
    onFailure: ({ cause }) => {
      const error = Cause.squash(cause);

      return h.p
        .class("repo-note bad")
        .attr("role", "alert")
        .children(error instanceof Invalid ? error.message : `${host} could not be read.`);
    },
    onSuccess: ({ value }) => (value === null ? missing : null),
  });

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
    /** The repository to look up on its host, once asked for. */
    find: Schema.NullOr(Schema.Struct({ server: GitServer, slug: Schema.String })),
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
      args: ({ model }) =>
        model.find === null || !isGitHub(model.find.server) ? undefined : { slug: model.find.slug },
    },
    hosted: { query: ListGitHostRepos, args: () => ({}) },
    foundOnHost: {
      query: FindGitHostRepo,
      args: ({ model }) =>
        model.find === null || isGitHub(model.find.server)
          ? undefined
          : { address: model.find.server.address, slug: model.find.slug },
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
      ClickedFind: ($, { server, slug }) => $.evolve({ find: { server, slug }, index: 0 }),
      Picked: ($, { repository }) =>
        $.evolve({ query: "", index: 0, find: null }).emit(PickerEvents.Picked({ repository })),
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

      const hosted = AsyncResult.getOrElse(h.queries.hosted, () => []);

      const all: ReadonlyArray<Row> = [
        ...listed.repositories.map((repo) => ({ server: GITHUB, repo })),
        ...hosted.flatMap(({ server, repositories }) =>
          repositories.map((repo) => ({ server, repo })),
        ),
      ];

      const onGitHub: GitHubLookup | null =
        model.find === null || !isGitHub(model.find.server)
          ? null
          : AsyncResult.getOrElse(h.queries.found, () => null);

      const onHost =
        model.find === null || isGitHub(model.find.server)
          ? null
          : AsyncResult.getOrElse(h.queries.foundOnHost, () => null);

      const found: Row | null =
        onGitHub !== null
          ? { server: GITHUB, repo: onGitHub.repository }
          : onHost !== null && model.find !== null
            ? { server: model.find.server, repo: onHost }
            : null;

      const named = repositoriesIn(
        model.query,
        hosted.map(({ server }) => server),
      );

      const isListed = (row: Row) =>
        all.some((other) => isRow(other, { server: row.server, slug: row.repo.slug }));

      const rows =
        found === null || isListed(found)
          ? matching(all, model.query, named[0]).slice(0, SHOWN)
          : [found];

      /** Whole names that the lists do not have: their hosts may know them. */
      const unknown =
        model.find === null && !loading
          ? named.filter((item) => !all.some((row) => isRow(row, item)))
          : [];

      const isTaken = (slug: string) => h.props.taken.some((item) => sameSlug(item, slug));
      const count = rows.length + unknown.length;
      const index = Math.min(model.index, Math.max(0, count - 1));

      const choose = () => {
        const row = rows[index];

        if (row !== undefined)
          return isTaken(row.repo.slug)
            ? undefined
            : pickedOf(row.server, row.repo.slug, row.repo.defaultBranch);

        const item = unknown[index - rows.length];

        return item === undefined ? undefined : PickerMessage.ClickedFind(item);
      };

      const lookup =
        model.find === null
          ? null
          : isGitHub(model.find.server)
            ? lookupNote(
                h,
                "GitHub",
                h.queries.found,
                status === null ? null : notFound(h, model.find.slug, status),
              )
            : lookupNote(
                h,
                model.find.server.address,
                h.queries.foundOnHost,
                h.p
                  .class("repo-note")
                  .attr("role", "status")
                  .children(
                    `The token for ${model.find.server.address} cannot see ${model.find.slug}. Check the name, or what the token may read.`,
                  ),
              );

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
            .attr("aria-label", "Search repositories, or paste the address of one")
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
                rows.map((row, at) =>
                  repoRow(h, row, {
                    selected: at === index,
                    added: isTaken(row.repo.slug),
                    note:
                      onGitHub !== null &&
                      !onGitHub.connected &&
                      isRow(row, { server: GITHUB, slug: onGitHub.repository.slug })
                        ? "Agents can read it. To push, install the App on it."
                        : null,
                  }),
                ),
                unknown.map((item, at) =>
                  h.button
                    .key(`find ${item.server.address}`)
                    .class("repo-row", index === rows.length + at && "selected")
                    .attr("type", "button")
                    .attr("role", "option")
                    .attr("aria-selected", index === rows.length + at ? "true" : "false")
                    .on("click", PickerMessage.ClickedFind(item))
                    .children(
                      h.span.class("repo-row-glyph").children(icon(h, "search", 15)),
                      h.span
                        .class("repo-row-text")
                        .children(
                          h.span
                            .class("repo-row-name")
                            .children(`Find ${item.slug} on ${hostLabel(item.server)}`),
                        ),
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
                  : "Nothing matches. Type owner/name to find one by name.",
              )
          : null,
        listed.failed.length === 0
          ? null
          : h.p.class("repo-note").children(`GitHub did not answer for ${failedAccounts}.`),
        hosted
          .filter(({ problem }) => problem !== null)
          .map(({ server, problem }) =>
            h.p
              .key(server.address)
              .class("repo-note")
              .children(problem ?? ""),
          ),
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
      ListGitHostRepos.layer,
      FindGitHostRepo.layer,
      StartGitHubApp.layer,
    ]),
  );
