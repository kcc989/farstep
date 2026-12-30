import type { GitHubAppInfo, GitHubInstallation, GitHubRepository } from "@farstep/contract/GitHub";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Call } from "./GitHubWork.ts";
import { mutationsOf } from "./GraphQl.ts";
import { pushedRepo } from "./MergeGuard.ts";

/**
 * The GitHub App side of the GitHub integration: the manifest that makes the App,
 * the code exchange, App JWTs, installation tokens, webhook signatures, and which
 * GitHub requests write. Plain fetch and WebCrypto: it runs in the Api Worker.
 */

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  message: Schema.String,
  /** GitHub's HTTP status, when it answered. */
  status: Schema.optionalKey(Schema.Number),
}) {}

const API = "https://api.github.com";
const USER_AGENT = "farstep";

/** Paths under the Api that GitHub reaches. Access lets /github/* through. */
export const PATHS = {
  /** GET: the page that posts the manifest to GitHub. */
  start: "/github/new",
  /** GET: GitHub's redirect after the App is made (manifest redirect_url). */
  created: "/github/created",
  /** GET: GitHub's redirect after an install (setup_url). */
  installed: "/github/installed",
  /** POST: webhook deliveries. */
  webhook: "/github/webhook",
} as const;

/** Hosts where an installation token works, and how each takes it. */
const TOKEN_HOSTS = new Map<string, "basic" | "bearer">([
  ["github.com", "basic"],
  ["api.github.com", "bearer"],
  ["uploads.github.com", "bearer"],
]);

export const isTokenHost = (host: string) => TOKEN_HOSTS.has(host);

/** The Authorization header value for a token on a host. */
export const authorization = (host: string, token: string) =>
  TOKEN_HOSTS.get(host) === "basic"
    ? `Basic ${Base64.encode(new TextEncoder().encode(`x-access-token:${token}`))}`
    : `Bearer ${token}`;

/**
 * What agents need: code, pull requests, issues and comments to write; checks to read,
 * and Actions to write, which runs failed jobs again. workflows lets an agent change files under .github/workflows.
 */
export const PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  workflows: "write",
  checks: "read",
  actions: "write",
  statuses: "read",
  metadata: "read",
} as const;

/** What happens to issues and changes, and comments that start work; installs arrive anyway. */
export const EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
] as const;

export type Manifest = ReturnType<typeof manifest>;

export const manifest = (options: {
  readonly name: string;
  readonly apiUrl: string;
  readonly homepage: string;
}) => ({
  name: options.name.trim(),
  url: options.homepage,
  description: "Lets Farstep agents clone, push, open pull requests and work on issues.",
  public: false,
  redirect_url: `${options.apiUrl}${PATHS.created}`,
  setup_url: `${options.apiUrl}${PATHS.installed}`,
  setup_on_update: true,
  hook_attributes: { url: `${options.apiUrl}${PATHS.webhook}`, active: true },
  default_permissions: PERMISSIONS,
  default_events: EVENTS,
});

/** Where the manifest is posted: the owner's account, or an organization they admin. */
export const newAppUrl = (organization: string | null, state: string) =>
  organization === null
    ? `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`
    : `https://github.com/organizations/${encodeURIComponent(organization)}/settings/apps/new?state=${encodeURIComponent(state)}`;

const escapeAttr = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** A page that posts the manifest to GitHub as soon as it loads (GitHub takes a form post only). */
export const manifestPage = (action: string, body: Manifest) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Create the GitHub App</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;line-height:1.5"><form id="f" method="post" action="${escapeAttr(action)}"><input type="hidden" name="manifest" value="${escapeAttr(JSON.stringify(body))}"><p>Sending you to GitHub to create the App.</p><button type="submit">Continue to GitHub</button></form><script>document.getElementById("f").submit()</script>`;

const githubFetch = (path: string, init: RequestInit & { readonly bearer?: string }) =>
  Effect.tryPromise({
    try: async () => {
      const headers = new Headers(init.headers);

      headers.set("accept", "application/vnd.github+json");
      headers.set("user-agent", USER_AGENT);
      headers.set("x-github-api-version", "2022-11-28");

      if (init.bearer !== undefined) headers.set("authorization", `Bearer ${init.bearer}`);

      const response = await fetch(`${API}${path}`, { ...init, headers });
      const text = await response.text();

      return { status: response.status, text };
    },
    catch: (cause) => new GitHubError({ message: `GitHub: ${String(cause)}` }),
  }).pipe(
    Effect.flatMap(({ status, text }) =>
      status >= 200 && status < 300
        ? Effect.succeed(text)
        : Effect.fail(
            new GitHubError({ message: `GitHub ${status}: ${text.slice(0, 300)}`, status }),
          ),
    ),
  );

/** Requests with a token of the App, for the Api's own work. The answer comes back whatever its status. */
export const callWith =
  (token: string): Call =>
  (method, path, body) =>
    Effect.tryPromise(async () => {
      const response = await fetch(`${API}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": USER_AGENT,
          "x-github-api-version": "2022-11-28",
        },
        ...(body !== null && { body: JSON.stringify(body) }),
      });

      return { status: response.status, text: await response.text() };
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({ status: 502, text: `The request failed: ${String(error)}` }),
      ),
    );

const decodeJson = <S extends Schema.Top>(schema: S) =>
  Effect.flatMap((text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new GitHubError({ message: "GitHub sent an answer we cannot read." })),
    ),
  );

const Conversion = Schema.Struct({
  id: Schema.Number,
  slug: Schema.String,
  name: Schema.String,
  html_url: Schema.String,
  owner: Schema.Struct({ login: Schema.String }),
  pem: Schema.String,
  webhook_secret: Schema.NullOr(Schema.String),
  client_id: Schema.String,
  client_secret: Schema.String,
});

export interface CreatedApp {
  readonly info: GitHubAppInfo;
  readonly pem: string;
  readonly webhookSecret: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

/** Trade the manifest flow's one-time code for the new App and its keys. */
export const convert = (code: string) =>
  githubFetch(`/app-manifests/${encodeURIComponent(code)}/conversions`, { method: "POST" }).pipe(
    decodeJson(Conversion),
    Effect.map((app): CreatedApp => ({
      info: {
        appId: app.id,
        slug: app.slug,
        name: app.name,
        htmlUrl: app.html_url,
        owner: app.owner.login,
        createdAt: Date.now(),
      },
      pem: app.pem,
      webhookSecret: app.webhook_secret ?? "",
      clientId: app.client_id,
      clientSecret: app.client_secret,
    })),
  );

/* ---------- App JWT ---------- */

const derLength = (length: number): Array<number> => {
  if (length < 0x80) return [length];

  const bytes: Array<number> = [];

  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);

  return [0x80 | bytes.length, ...bytes];
};

const der = (tag: number, body: Uint8Array): Uint8Array =>
  Uint8Array.from([tag, ...derLength(body.length), ...body]);

/** rsaEncryption AlgorithmIdentifier: SEQUENCE { OID 1.2.840.113549.1.1.1, NULL }. */
const RSA_ALGORITHM = Uint8Array.from([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

/** GitHub hands out PKCS#1 keys; WebCrypto imports PKCS#8 only. Wrap one in the other. */
export const pkcs1ToPkcs8 = (pkcs1: Uint8Array): Uint8Array<ArrayBuffer> => {
  const body = Uint8Array.from([0x02, 0x01, 0x00, ...RSA_ALGORITHM, ...der(0x04, pkcs1)]);

  return Uint8Array.from(der(0x30, body));
};

/** The DER bytes of a PEM key, as PKCS#8. */
export const pkcs8Of = (pem: string): Uint8Array<ArrayBuffer> | null => {
  const pkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const body = pem.replaceAll(/-----[^-]+-----/g, "").replaceAll(/\s+/g, "");
  const bytes = Result.getOrNull(Base64.decode(body));

  if (bytes === null || bytes.length === 0) return null;

  return pkcs1 ? pkcs1ToPkcs8(bytes) : Uint8Array.from(bytes);
};

const base64Url = (bytes: Uint8Array) =>
  Base64.encode(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const jsonPart = (value: Readonly<Record<string, string | number>>) =>
  base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** An App JWT, good for 9 minutes (GitHub allows 10), dated 60 s back for clock drift. */
export const appJwt = (pem: string, appId: number, now = Date.now()) =>
  Effect.gen(function* () {
    const pkcs8 = pkcs8Of(pem);

    if (pkcs8 === null) return yield* new GitHubError({ message: "The App's key is not valid." });

    const key = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey(
          "pkcs8",
          pkcs8,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["sign"],
        ),
      catch: () => new GitHubError({ message: "The App's key is not valid." }),
    });

    const seconds = Math.floor(now / 1000);
    const head = jsonPart({ alg: "RS256", typ: "JWT" });
    const claims = jsonPart({ iat: seconds - 60, exp: seconds + 9 * 60, iss: String(appId) });
    const input = `${head}.${claims}`;

    const signature = yield* Effect.promise(() =>
      crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input)),
    );

    return `${input}.${base64Url(new Uint8Array(signature))}`;
  });

/* ---------- installations and tokens ---------- */

const Installation = Schema.Struct({
  id: Schema.Number,
  account: Schema.Struct({ login: Schema.String, type: Schema.String }),
  repository_selection: Schema.String,
  suspended_at: Schema.NullOr(Schema.String),
});

const manageUrl = (installation: typeof Installation.Type) =>
  installation.account.type === "Organization"
    ? `https://github.com/organizations/${installation.account.login}/settings/installations/${installation.id}`
    : `https://github.com/settings/installations/${installation.id}`;

export const listInstallations = (jwt: string) =>
  githubFetch("/app/installations?per_page=100", { method: "GET", bearer: jwt }).pipe(
    decodeJson(Schema.Array(Installation)),
    Effect.map((list) =>
      list.map((item): GitHubInstallation => ({
        id: item.id,
        account: item.account.login,
        accountType: item.account.type === "Organization" ? "Organization" : "User",
        repositorySelection: item.repository_selection === "all" ? "all" : "selected",
        manageUrl: manageUrl(item),
        suspended: item.suspended_at !== null,
      })),
    ),
  );

/**
 * Point the App's webhook at an Api origin (after the deployment moved to a new
 * domain). GitHub has no API for the App's callback and setup URLs; those only
 * matter while making and installing the App.
 */
export const setWebhookUrl = (jwt: string, apiUrl: string) =>
  githubFetch("/app/hook/config", {
    method: "PATCH",
    bearer: jwt,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${apiUrl}${PATHS.webhook}`, content_type: "json" }),
  }).pipe(Effect.asVoid);

const AccessToken = Schema.Struct({ token: Schema.String, expires_at: Schema.String });

export interface InstallationToken {
  readonly token: string;
  /** Unix ms. GitHub gives an hour. */
  readonly expiresAt: number;
}

/** What a token is limited to. Without it, a token has all that the installation has. */
interface TokenLimits {
  readonly repositories?: ReadonlyArray<string>;
  readonly repository_ids?: ReadonlyArray<number>;
  readonly permissions: Readonly<Record<string, string>>;
}

export const installationToken = (jwt: string, installationId: number, limits?: TokenLimits) =>
  githubFetch(`/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    bearer: jwt,
    headers: limits === undefined ? {} : { "content-type": "application/json" },
    body: limits === undefined ? null : JSON.stringify(limits),
  }).pipe(
    decodeJson(AccessToken),
    Effect.map((value): InstallationToken => ({
      token: value.token,
      expiresAt: Date.parse(value.expires_at),
    })),
  );

/* ---------- repositories ---------- */

const RepositoryAnswer = Schema.Struct({
  full_name: Schema.String,
  default_branch: Schema.String,
  private: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  pushed_at: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
});

const repositoryOf = (item: typeof RepositoryAnswer.Type): GitHubRepository => ({
  slug: item.full_name,
  defaultBranch: item.default_branch,
  private: item.private,
  description: item.description,
  pushedAt: item.pushed_at === null ? null : Date.parse(item.pushed_at),
});

const PAGE = 100;

/** 1000 repositories an account; past that, the owner looks one up by name. */
const REPOSITORY_PAGES = 10;

const RepositoryPage = Schema.Struct({
  total_count: Schema.Number,
  repositories: Schema.Array(RepositoryAnswer),
});

/** The repositories an installation may use, without archived ones (nobody can push to those). */
export const listRepositories = (token: string) =>
  Effect.gen(function* () {
    const read = (page: number) =>
      githubFetch(`/installation/repositories?per_page=${PAGE}&page=${page}`, {
        method: "GET",
        bearer: token,
      }).pipe(decodeJson(RepositoryPage));

    const first = yield* read(1);
    const pages = Math.ceil(first.total_count / PAGE);

    const rest = yield* Effect.forEach(
      Array.from({ length: Math.max(0, Math.min(pages, REPOSITORY_PAGES) - 1) }, (_, at) => at + 2),
      read,
      { concurrency: 5 },
    );

    return {
      repositories: [first, ...rest]
        .flatMap((page) => page.repositories)
        .flatMap((item) => (item.archived ? [] : [repositoryOf(item)])),
      truncated: pages > REPOSITORY_PAGES,
    };
  });

/** GitHub answers 404 for what is not there and for what the token may not see. */
const orMissing = (error: GitHubError) =>
  error.status === 404 ? Effect.succeed(null) : Effect.fail(error);

/** owner/name as a path: each part is encoded, so a slug cannot name another endpoint. */
const repoPath = (slug: string) => `/repos/${slug.split("/").map(encodeURIComponent).join("/")}`;

/** Without a token, GitHub answers for public repositories only. */
const reader = (token: string | null) =>
  token === null ? { method: "GET" } : { method: "GET", bearer: token };

export const findRepository = (token: string | null, slug: string) =>
  githubFetch(repoPath(slug), reader(token)).pipe(
    decodeJson(RepositoryAnswer),
    Effect.map(repositoryOf),
    Effect.catch(orMissing),
  );

/** Whether the App is installed on a repository, so agents may push to it. */
export const reaches = (jwt: string, slug: string) =>
  githubFetch(`${repoPath(slug)}/installation`, { method: "GET", bearer: jwt }).pipe(
    Effect.catch(orMissing),
    Effect.map((answer) => answer !== null),
  );

const Permissions = Schema.Struct({
  permissions: Schema.Record(Schema.String, Schema.String),
});

const RepositoryId = Schema.Struct({ id: Schema.Number });

/** The ids of the repositories that this installation reaches. Old names of renamed ones work. */
const idsReached = (jwt: string, installationId: number, slugs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { token } = yield* installationToken(jwt, installationId);

    const found = yield* Effect.forEach(
      slugs,
      (slug) =>
        Effect.gen(function* () {
          const at = yield* githubFetch(`${repoPath(slug)}/installation`, {
            method: "GET",
            bearer: jwt,
          }).pipe(decodeJson(RepositoryId), Effect.catch(orMissing));

          if (at?.id !== installationId) return [];

          const { id } = yield* githubFetch(repoPath(slug), reader(token)).pipe(
            decodeJson(RepositoryId),
          );

          return [id];
        }),
      { concurrency: 4 },
    );

    return found.flat();
  });

/**
 * A token for a project's threads: it reaches only these repositories, all of one owner. It can
 * change workflow files only with `workflows`, because a pushed workflow runs with the
 * repository's secrets before anyone merges it. Null when the App reaches none of them.
 */
export const projectToken = (
  jwt: string,
  installationId: number,
  slugs: ReadonlyArray<string>,
  workflows: boolean,
) =>
  Effect.gen(function* () {
    const granted = yield* githubFetch(`/app/installations/${installationId}`, {
      method: "GET",
      bearer: jwt,
    }).pipe(decodeJson(Permissions));

    const permissions = Object.fromEntries(
      Object.entries(granted.permissions).filter(([name]) => workflows || name !== "workflows"),
    );

    // GitHub takes the names without the owner, and refuses all when it does not know one.
    return yield* installationToken(jwt, installationId, {
      repositories: slugs.map((slug) => slug.split("/")[1] ?? ""),
      permissions,
    }).pipe(
      Effect.catch((error) =>
        error.status !== 422
          ? Effect.fail(error)
          : Effect.flatMap(idsReached(jwt, installationId, slugs), (ids) =>
              ids.length === 0
                ? Effect.succeed(null)
                : installationToken(jwt, installationId, { repository_ids: ids, permissions }),
            ),
      ),
    );
  });

/** The installation for a repository owner, matched without case. */
export const installationFor = (
  installations: ReadonlyArray<GitHubInstallation>,
  owner: string | null,
): GitHubInstallation | null => {
  const usable = installations.filter((item) => !item.suspended);
  const wanted = owner?.toLowerCase() ?? null;

  if (wanted !== null) {
    const match = usable.find((item) => item.account.toLowerCase() === wanted);

    if (match !== undefined) return match;
  }

  return null;
};

/* ---------- webhooks ---------- */

/** Check `x-hub-signature-256` (sha256=<hex HMAC of the body>) in constant time. */
export const signatureValid = (secret: string, body: string, header: string | null) =>
  Effect.gen(function* () {
    if (secret === "" || header === null || !header.startsWith("sha256=")) return false;

    const given = Result.getOrNull(Hex.decode(header.slice("sha256=".length)));

    if (given === null) return false;

    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"],
      ),
    );

    return yield* Effect.promise(() =>
      crypto.subtle.verify("HMAC", key, Uint8Array.from(given), new TextEncoder().encode(body)),
    );
  });

/** Events that change which accounts or repositories the App can reach. */
export const INSTALL_EVENTS: ReadonlyArray<string> = ["installation", "installation_repositories"];

/* ---------- which requests write ---------- */

export interface GitHubRequest {
  /** The repository owner the request names, when the path names one. */
  readonly owner: string | null;
  readonly write: boolean;
}

/** Whether a GraphQL request changes something. One that cannot be read may. */
export const mutates = (query: string | null) => query === null || mutationsOf(query)?.length !== 0;

/**
 * The owner and whether a request to a token host changes something. Git pushes
 * (receive-pack) and REST calls other than GET and HEAD write. A GraphQL call
 * writes when its query is a mutation; `graphqlQuery` is the body's query.
 */
export const classify = (
  method: string,
  url: URL,
  graphqlQuery: string | null,
): GitHubRequest | null => {
  if (!isTokenHost(url.hostname)) return null;

  const parts = url.pathname.split("/").filter((part) => part !== "");

  if (url.hostname === "github.com") {
    const write =
      pushedRepo("POST", url) !== null || url.searchParams.get("service") === "git-receive-pack";

    return { owner: parts[0] ?? null, write };
  }

  const owner = parts[0] === "repos" ? (parts[1] ?? null) : null;

  if (parts[0] === "graphql" && method === "POST") return { owner, write: mutates(graphqlQuery) };

  return { owner, write: method !== "GET" && method !== "HEAD" };
};

/* ---------- merges ---------- */

/** A pull request that was merged. */
export interface Merge {
  readonly slug: string;
  /** The branch it was merged into. */
  readonly branch: string;
}

const MergeEvent = Schema.Struct({
  action: Schema.Literal("closed"),
  pull_request: Schema.Struct({
    merged: Schema.Literal(true),
    base: Schema.Struct({ ref: Schema.String }),
  }),
  repository: Schema.Struct({ full_name: Schema.String }),
});

/** What happened to a pull request that has, or gets, a preview. */
export interface PullEvent {
  readonly slug: string;
  readonly branch: string;
  readonly sha: string;
  readonly open: boolean;
  /** When it happened, on GitHub's clock: deliveries can come in another order. */
  readonly at: number;
}

const PullEventBody = Schema.Struct({
  action: Schema.Literals(["opened", "reopened", "synchronize", "closed"]),
  pull_request: Schema.Struct({
    head: Schema.Struct({
      ref: Schema.String,
      sha: Schema.String,
      repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
    }),
    updated_at: Schema.optionalKey(Schema.String),
  }),
  repository: Schema.Struct({ full_name: Schema.String }),
});

/**
 * New commits of a pull request, or its end. Null for anything else, and for one from
 * another repository: anyone can open that, and its code must not run with the project's keys.
 */
export const pullEventOf = (event: string, body: string): PullEvent | null => {
  if (event !== "pull_request") return null;

  const found = Option.getOrNull(
    Schema.decodeUnknownOption(Schema.fromJsonString(PullEventBody))(body),
  );

  const slug = found?.repository.full_name ?? "";

  if (found === null || found.pull_request.head.repo?.full_name !== slug) return null;

  const { ref, sha } = found.pull_request.head;

  const at = Date.parse(found.pull_request.updated_at ?? "");

  return {
    slug,
    branch: ref,
    sha,
    open: found.action !== "closed",
    at: Number.isNaN(at) ? Date.now() : at,
  };
};

/** The merge a webhook delivery tells of, or null. */
export const mergeOf = (event: string, body: string): Merge | null =>
  event === "pull_request"
    ? Schema.decodeUnknownOption(Schema.fromJsonString(MergeEvent))(body).pipe(
        Option.map((value) => ({
          slug: value.repository.full_name,
          branch: value.pull_request.base.ref,
        })),
        Option.getOrNull,
      )
    : null;
