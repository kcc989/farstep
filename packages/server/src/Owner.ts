import * as Cloudflare from "@alchemy.run/cloudflare";
import { Controls, type ControlsPatch, patchControls } from "@farstep/contract/Controls";
import {
  EMPTY_MODEL_SETTINGS,
  ModelSettings,
  Provider,
  ProviderModels,
} from "@farstep/contract/Credential";
import { ProjectCustomization } from "@farstep/contract/Customization";
import {
  commitAuthor,
  DEFAULT_PREFERENCES,
  fromStored,
  Preferences,
  StoredPreferences,
} from "@farstep/contract/Preferences";
import { Environment } from "@farstep/contract/Environment";
import { headersOf } from "@farstep/contract/Secrets";
import { GitHubAppInfo, GitHubInstallation, type GitHubStatus } from "@farstep/contract/GitHub";
import { GitHostInfo } from "@farstep/contract/GitHosts";
import { LinearWorkspace } from "@farstep/contract/Linear";
import {
  CredentialId,
  EnvironmentId,
  type McpConnectionId,
  ProjectId,
  ThreadId,
} from "@farstep/contract/Ids";
import type { OpenFolder } from "@farstep/contract/Folder";
import { MemoryFile, PendingMemory } from "@farstep/contract/Project";
import type { TeamSpend } from "@farstep/contract/Usage";
import { type Author, Notification, ThreadShare } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as BackupParts from "./lib/BackupParts.ts";
import * as DefaultModels from "./lib/DefaultModels.ts";
import * as InboxStore from "./lib/InboxStore.ts";
import * as Keys from "./lib/Keys.ts";
import * as EarlyAllow from "./lib/EarlyAllow.ts";
import * as Kv from "./lib/Kv.ts";
import * as McpConnections from "./lib/McpConnections.ts";
import type { OwnClient } from "./lib/McpAuth.ts";
import * as PushStore from "./lib/PushStore.ts";
import * as Pages from "./lib/Pages.ts";
import * as Team from "./lib/Team.ts";
import { CostRecord, DeployRecord } from "./lib/Vault.ts";

/** A project as the owner's list holds it. */
export const ProjectRef = Schema.Struct({
  id: ProjectId,
  name: Schema.String,
  createdAt: Schema.Number,
});

export type ProjectRef = typeof ProjectRef.Type;

const Ids = Schema.Array(Schema.String);

/** The model ids a provider offered at `checkedAt`; none when they could not be read. */
const DefaultList = Schema.Struct({ models: Ids, checkedAt: Schema.Number });

/** Sealed (AES-GCM) secret values of one environment, by secret name. */
const SealedValues = Schema.Record(Schema.String, Schema.String);

/** The GitHub App with its keys sealed (AES-GCM, by the Api's data key). */
export const GitHubAppRecord = Schema.Struct({
  info: GitHubAppInfo,
  pem: Schema.String,
  webhookSecret: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.String,
  /** The Api origin the App's URLs on GitHub name (the origin when it was made). */
  apiUrl: Schema.optional(Schema.String),
});

export type GitHubAppRecord = typeof GitHubAppRecord.Type;

const GitHubInstallations = Schema.Struct({
  list: Schema.Array(GitHubInstallation),
  checkedAt: Schema.Number,
});

/** A started manifest flow: single use, 15 minutes. */
const GitHubStart = Schema.Struct({
  at: Schema.Number,
  name: Schema.String,
  organization: Schema.NullOr(Schema.String),
  /** The Api's public origin, for the manifest's URLs. */
  apiUrl: Schema.String,
  /** The web app's origin, for the App's homepage on GitHub; empty when unknown. */
  homepage: Schema.optional(Schema.String),
});

export type GitHubStart = typeof GitHubStart.Type;

const GITHUB_START_MS = 15 * 60 * 1000;

/** The Linear OAuth app the owner made; secrets sealed by the data key. Empty webhook secret: no webhooks. */
export const LinearAppRecord = Schema.Struct({
  clientId: Schema.String,
  clientSecret: Schema.String,
  webhookSecret: Schema.String,
  /** The web app's origin, for links from Linear to threads; empty when unknown. */
  webUrl: Schema.optional(Schema.String),
  /** The webhook URL shown when the app was saved (the one pasted in Linear). */
  webhookUrl: Schema.optional(Schema.String),
});

export type LinearAppRecord = typeof LinearAppRecord.Type;

/** The app's sign-in to one workspace; tokens sealed. */
export const LinearAuthRecord = Schema.Struct({
  workspace: LinearWorkspace,
  accessToken: Schema.String,
  refreshToken: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.Number),
});

export type LinearAuthRecord = typeof LinearAuthRecord.Type;

/** A connected Git host; the token sealed by the data key. */
export const GitHostRecord = Schema.Struct({ ...GitHostInfo.fields, token: Schema.String });

export type GitHostRecord = typeof GitHostRecord.Type;

/** Which thread works on a Linear agent session. */
export const LinearSessionLink = Schema.Struct({
  projectId: Schema.String,
  threadId: Schema.String,
});

export type LinearSessionLink = typeof LinearSessionLink.Type;

/** What one person's work in shared projects cost in one month. */
const PersonSpend = Schema.Struct({
  userId: Schema.NullOr(Schema.String),
  name: Schema.String,
  costUsd: Schema.Number,
});

const RefusalList = Schema.Array(Pages.Refusal);

/** A thread that works in a folder on this person's Mac. */
const FolderRecord = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  folderId: Schema.String,
});

/** A call of a folder tool waits no longer than this for the Mac. */
const FOLDER_CALL_MS = 30_000;

const KEEP_NOTIFICATIONS = 200;

/**
 * The owner: the claimed owner token (hash only), the project list,
 * credential IDs, environments, general memory and notifications.
 * One instance, named "owner".
 */
export default class Owner extends Cloudflare.DurableObject<Owner>()(
  "Owner",
  Effect.gen(function* () {
    const dataKey = yield* Keys.dataKey;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const mcp = yield* McpConnections.make({ kv, dataKey });
      const state = kv.state;
      const notifications = yield* PubSub.unbounded<Notification>();
      /** When each thread last called a folder tool. A restart forgets it, and the call then fails. */
      const folderCalls = new Map<ThreadId, number>();
      const { push, ...pushDevices } = PushStore.make(kv, dataKey);

      const refusals = kv
        .get(RefusalList, "web:refusals")
        .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<Pages.Refusal> => [])));

      const ids = (key: string) =>
        kv.get(Ids, key).pipe(Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])));

      const addId = (key: string, id: string) =>
        ids(key).pipe(
          Effect.flatMap((list) => kv.put(Ids, key, list.includes(id) ? list : [...list, id])),
        );

      const gitHosts = kv
        .get(Schema.Array(GitHostRecord), "git-hosts")
        .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<GitHostRecord> => [])));

      /** Sealed values take the place of the stored ones by key. One that no secret names goes. */
      const keepEnvironment = (
        environment: Environment,
        sealed: Readonly<Record<string, string>>,
      ) =>
        Effect.gen(function* () {
          const at = `envsecret:${environment.id}`;

          const stored = yield* kv
            .get(SealedValues, at)
            .pipe(Effect.map(Option.getOrElse(() => ({}))));

          const keys = new Set(environment.secrets.flatMap(headersOf).map(({ key }) => key));

          yield* kv.put(Environment, `env:${environment.id}`, environment);
          yield* kv.put(
            SealedValues,
            at,
            Object.fromEntries(
              Object.entries({ ...stored, ...sealed }).filter(([key]) => keys.has(key)),
            ),
          );
        });

      const removeId = (key: string, id: string) =>
        ids(key).pipe(
          Effect.flatMap((list) =>
            kv.put(
              Ids,
              key,
              list.filter((item) => item !== id),
            ),
          ),
        );

      const preferences = kv
        .get(StoredPreferences, "preferences")
        .pipe(Effect.map(Option.match({ onNone: () => DEFAULT_PREFERENCES, onSome: fromStored })));

      const teamSpend = Effect.gen(function* () {
        const month = Team.monthOf(Date.now());
        const people = (yield* kv.list(PersonSpend, `spend:${month}:`)).map(([, row]) => row);

        const spend: TeamSpend = {
          month,
          totalUsd: people.reduce((sum, person) => sum + person.costUsd, 0),
          limitUsd: Option.getOrNull(yield* kv.get(Schema.Number, "spend-limit")),
          people: people.toSorted((a, b) => b.costUsd - a.costUsd),
        };

        return spend;
      });

      return {
        ...BackupParts.make(kv.state),

        /* ---------- this person's MCP connections: tokens live here and only here ---------- */

        mcpConnections: () => mcp.list,

        adoptMcp: (handover: McpConnections.Handover) => mcp.adopt(handover),

        addMcp: (name: string, url: string, token: string, own: OwnClient | null) =>
          mcp.add(name, url, token, own),

        removeMcp: (id: McpConnectionId) => mcp.remove(id),

        checkMcp: (id: McpConnectionId) => mcp.check(id),

        startMcpSignIn: (
          space: string,
          id: McpConnectionId,
          redirectUri: string,
          documentUrl: string,
        ) => mcp.startSignIn(space, id, redirectUri, documentUrl),

        followMcpSignIn: (id: McpConnectionId, attempt: string, cancel: boolean) =>
          mcp.followSignIn(id, attempt, cancel),

        finishMcpSignIn: (nonce: string, answer: Parameters<typeof mcp.finishSignIn>[1]) =>
          mcp.finishSignIn(nonce, answer),

        /** For a project that lets the request through. */
        mcpTarget: (id: string) => mcp.target(id),

        mcpAbout: (connectionIds: ReadonlyArray<string>) => mcp.about(connectionIds),

        mcpRejected: (id: string, sent: Parameters<typeof mcp.rejected>[1]) =>
          mcp.rejected(id, sent),

        mcpWantsMore: (id: string, scopes: ReadonlyArray<string>) => mcp.wantsMore(id, scopes),

        /* ---------- what shared projects cost (the organization's space only) ---------- */

        teamSpend: () => teamSpend,

        /** Add a cost to a person's month; no author for work that started by itself. */
        addTeamSpend: (author: Author | null, costUsd: number) =>
          Effect.gen(function* () {
            const before = yield* teamSpend;
            const key = `spend:${before.month}:${author?.userId ?? "-"}`;
            const row = Option.getOrNull(yield* kv.get(PersonSpend, key));

            yield* kv.put(PersonSpend, key, {
              userId: author?.userId ?? null,
              name: author?.name ?? "Farstep, on its own",
              costUsd: (row?.costUsd ?? 0) + costUsd,
            });

            const totalUsd = before.totalUsd + costUsd;

            return {
              mark: Team.crossed(before.totalUsd, totalUsd, before.limitUsd),
              over: before.limitUsd !== null && totalUsd >= before.limitUsd,
            };
          }),

        setTeamLimit: (limitUsd: number | null) =>
          (limitUsd === null
            ? kv.remove("spend-limit")
            : kv.put(Schema.Number, "spend-limit", limitUsd)
          ).pipe(Effect.andThen(teamSpend)),

        /** The read-only link of a thread, by the link's token. */
        shareByToken: (token: string) =>
          kv.get(ThreadShare, `share:${token}`).pipe(Effect.map(Option.getOrNull)),

        /** The read-only link of a thread, by thread. */
        shareOf: (threadId: ThreadId) =>
          Effect.gen(function* () {
            const token = yield* state.storage
              .get<string>(`shareOf:${threadId}`)
              .pipe(Effect.orDie);

            if (token === undefined) return null;

            return yield* kv.get(ThreadShare, `share:${token}`).pipe(Effect.map(Option.getOrNull));
          }),

        saveShare: (share: ThreadShare) =>
          Effect.gen(function* () {
            yield* kv.put(ThreadShare, `share:${share.token}`, share);
            yield* state.storage.put(`shareOf:${share.threadId}`, share.token).pipe(Effect.orDie);

            return share;
          }),

        removeShare: (threadId: ThreadId) =>
          Effect.gen(function* () {
            const token = yield* state.storage
              .get<string>(`shareOf:${threadId}`)
              .pipe(Effect.orDie);

            if (token === undefined) return;

            yield* state.storage
              .delete([`share:${token}`, `shareOf:${threadId}`])
              .pipe(Effect.orDie);
          }),

        preferences: () => preferences,

        /** An older app does not know every key: what it leaves out stays. */
        savePreferences: (value: Preferences) =>
          Effect.flatMap(preferences, (before) =>
            kv.put(Preferences, "preferences", { ...before, ...value }),
          ),

        /** The zone of the device the person used last. */
        noteTimeZone: (timeZone: string) => kv.put(Schema.String, "device-zone", timeZone),

        /** Sites that turned the page reader away (Pages.ts), for the agents of all projects. */
        refusals: () => refusals,

        noteRefusal: (url: string, robots: boolean) =>
          Effect.flatMap(refusals, (all) =>
            kv.put(RefusalList, "web:refusals", Pages.withRefusal(all, url, robots, Date.now())),
          ),

        /** What agents need to know of the person they work for, next to the preferences. */
        person: () =>
          Effect.gen(function* () {
            const saved = yield* preferences;
            const device = yield* kv.get(Schema.String, "device-zone");

            return {
              timeZone: saved.timeZone?.trim() || Option.getOrNull(device),
              commit: commitAuthor(saved),
            };
          }),

        modelSettings: () =>
          kv
            .get(ModelSettings, "model-settings")
            .pipe(Effect.map(Option.getOrElse(() => EMPTY_MODEL_SETTINGS))),

        // A client older than an optional field saves without it: keep the one already saved.
        saveModelSettings: (value: ModelSettings) =>
          kv.get(ModelSettings, "model-settings").pipe(
            Effect.flatMap((before) => {
              const { defaults: _, ...changes } = value;
              const saved = Option.getOrElse(before, () => EMPTY_MODEL_SETTINGS);

              return kv.put(ModelSettings, "model-settings", {
                ...changes,
                favorites: value.favorites ?? saved.favorites,
                claudeChats: value.claudeChats ?? saved.claudeChats,
                fallbacks: value.fallbacks ?? saved.fallbacks,
              });
            }),
          ),

        /* ---------- GitHub App ---------- */

        githubApp: () => kv.get(GitHubAppRecord, "github:app").pipe(Effect.map(Option.getOrNull)),

        saveGithubApp: (record: GitHubAppRecord) =>
          Effect.gen(function* () {
            yield* kv.put(GitHubAppRecord, "github:app", record);
            yield* kv.remove("github:installations");
          }),

        /** The App's webhook now names this Api origin. */
        moveGithubApp: (apiUrl: string) =>
          Effect.gen(function* () {
            const record = yield* kv.get(GitHubAppRecord, "github:app");

            if (Option.isSome(record))
              yield* kv.put(GitHubAppRecord, "github:app", { ...record.value, apiUrl });
          }),

        forgetGithubApp: () =>
          Effect.gen(function* () {
            yield* kv.remove("github:app");
            yield* kv.remove("github:installations");
            yield* kv.remove("github:event");
          }),

        githubInstallations: () =>
          kv
            .get(GitHubInstallations, "github:installations")
            .pipe(
              Effect.map(Option.map((value) => value.list)),
              Effect.map(Option.getOrElse(() => [])),
            ),

        saveGithubInstallations: (list: ReadonlyArray<GitHubInstallation>) =>
          kv.put(GitHubInstallations, "github:installations", { list, checkedAt: Date.now() }),

        noteGithubEvent: () => kv.put(Schema.Number, "github:event", Date.now()),

        /** The status, with this Api's origin now (apiUrl) to compare with the App's. */
        githubStatus: (apiUrl: string) =>
          Effect.gen(function* () {
            const app = yield* kv.get(GitHubAppRecord, "github:app");
            const installs = yield* kv.get(GitHubInstallations, "github:installations");
            const event = yield* kv.get(Schema.Number, "github:event");

            const status: GitHubStatus = {
              app: Option.match(app, { onNone: () => null, onSome: (record) => record.info }),
              installations: Option.match(installs, {
                onNone: () => [],
                onSome: (value) => value.list,
              }),
              checkedAt: Option.match(installs, {
                onNone: () => null,
                onSome: (value) => value.checkedAt,
              }),
              lastEventAt: Option.getOrNull(event),
              apiUrl,
              appApiUrl: Option.match(app, {
                onNone: () => null,
                onSome: (record) => record.apiUrl ?? null,
              }),
            };

            return status;
          }),

        /** A state value for the manifest flow. */
        startGithub: (start: Omit<GitHubStart, "at">) =>
          Effect.gen(function* () {
            const nonce = crypto.randomUUID().replaceAll("-", "");

            yield* kv.put(GitHubStart, `github:start:${nonce}`, { ...start, at: Date.now() });

            return nonce;
          }),

        /** The start for a state this deployment handed out in the last 15 minutes, or null. Used once either way. */
        takeGithubStart: (nonce: string) =>
          Effect.gen(function* () {
            const key = `github:start:${nonce}`;
            const start = yield* kv.get(GitHubStart, key);

            yield* kv.remove(key);

            return Option.match(start, {
              onNone: () => null,
              onSome: (value) => (Date.now() - value.at < GITHUB_START_MS ? value : null),
            });
          }),

        /** The open start for a state, or null. The start page reads it without using it up. */
        githubStart: (nonce: string) =>
          kv
            .get(GitHubStart, `github:start:${nonce}`)
            .pipe(
              Effect.map(Option.filter((value) => Date.now() - value.at < GITHUB_START_MS)),
              Effect.map(Option.getOrNull),
            ),

        /* ---------- Git hosts beside github.com ---------- */

        gitHosts: () => gitHosts,

        saveGitHost: (record: GitHostRecord) =>
          gitHosts.pipe(
            Effect.flatMap((all) =>
              kv.put(Schema.Array(GitHostRecord), "git-hosts", [
                ...all.filter((host) => host.address !== record.address),
                record,
              ]),
            ),
          ),

        forgetGitHost: (address: string) =>
          gitHosts.pipe(
            Effect.flatMap((all) =>
              kv.put(
                Schema.Array(GitHostRecord),
                "git-hosts",
                all.filter((host) => host.address !== address),
              ),
            ),
          ),

        /* ---------- Cloudflare: tokens from before the Vault Worker ---------- */

        cloudflare: () => kv.get(DeployRecord, "cloudflare").pipe(Effect.map(Option.getOrNull)),

        forgetCloudflare: () => kv.remove("cloudflare"),

        cloudflareCost: () =>
          kv.get(CostRecord, "cloudflare-cost").pipe(Effect.map(Option.getOrNull)),

        forgetCloudflareCost: () => kv.remove("cloudflare-cost"),

        /* ---------- deploys from GitHub ---------- */

        /** The projects that deploy a GitHub repository after each merge. */
        githubDeploys: (slug: string) => ids(`github:deploys:${slug.toLowerCase()}`),

        /** Keep which GitHub repositories a project deploys after each merge. */
        noteGithubDeploys: (
          projectId: string,
          before: ReadonlyArray<string>,
          after: ReadonlyArray<string>,
        ) =>
          Effect.gen(function* () {
            for (const slug of before)
              yield* removeId(`github:deploys:${slug.toLowerCase()}`, projectId);

            for (const slug of after)
              yield* addId(`github:deploys:${slug.toLowerCase()}`, projectId);
          }),

        /** The projects that use a GitHub repository: they hear of its issues and changes. */
        githubProjects: (slug: string) => ids(`github:projects:${slug.toLowerCase()}`),

        noteGithubProjects: (
          projectId: string,
          before: ReadonlyArray<string>,
          after: ReadonlyArray<string>,
        ) =>
          Effect.gen(function* () {
            for (const slug of before)
              yield* removeId(`github:projects:${slug.toLowerCase()}`, projectId);

            for (const slug of after)
              yield* addId(`github:projects:${slug.toLowerCase()}`, projectId);
          }),

        /* ---------- Linear ---------- */

        linearApp: () => kv.get(LinearAppRecord, "linear:app").pipe(Effect.map(Option.getOrNull)),

        /** A new app signs the old workspace out: its tokens belong to the old app. */
        saveLinearApp: (record: LinearAppRecord) =>
          Effect.gen(function* () {
            const previous = yield* kv.get(LinearAppRecord, "linear:app");

            if (Option.isSome(previous) && previous.value.clientId !== record.clientId)
              yield* kv.remove("linear:auth");

            yield* kv.put(LinearAppRecord, "linear:app", record);
          }),

        /** The owner changed the app's URLs in Linear to this webhook URL (and its callback URL). */
        moveLinearApp: (webhookUrl: string) =>
          Effect.gen(function* () {
            const record = yield* kv.get(LinearAppRecord, "linear:app");

            if (Option.isSome(record))
              yield* kv.put(LinearAppRecord, "linear:app", { ...record.value, webhookUrl });
          }),

        linearAuth: () =>
          kv.get(LinearAuthRecord, "linear:auth").pipe(Effect.map(Option.getOrNull)),

        saveLinearAuth: (record: LinearAuthRecord) =>
          kv.put(LinearAuthRecord, "linear:auth", record),

        /** Keep the workspace, change the tokens: after a refresh. */
        saveLinearTokens: (tokens: Omit<LinearAuthRecord, "workspace">) =>
          Effect.gen(function* () {
            const current = yield* kv.get(LinearAuthRecord, "linear:auth");

            if (Option.isNone(current)) return;

            yield* kv.put(LinearAuthRecord, "linear:auth", { ...current.value, ...tokens });
          }),

        signOutLinear: () => kv.remove("linear:auth"),

        forgetLinear: () =>
          Effect.gen(function* () {
            yield* kv.remove("linear:app");
            yield* kv.remove("linear:auth");
            yield* kv.remove("linear:event");
          }),

        linearProject: () =>
          kv.get(Schema.String, "linear:project").pipe(Effect.map(Option.getOrNull)),

        setLinearProject: (projectId: string | null) =>
          projectId === null
            ? kv.remove("linear:project")
            : kv.put(Schema.String, "linear:project", projectId),

        noteLinearEvent: () => kv.put(Schema.Number, "linear:event", Date.now()),

        /** True at most once in `everyMs`: the turn to look for chats that missed a title. */
        titleSweepDue: (everyMs: number) =>
          Effect.gen(function* () {
            const last = yield* kv.get(Schema.Number, "titles:sweep");
            const now = Date.now();

            if (Option.isSome(last) && now - last.value < everyMs) return false;

            yield* kv.put(Schema.Number, "titles:sweep", now);

            return true;
          }),

        linearEventAt: () =>
          kv.get(Schema.Number, "linear:event").pipe(Effect.map(Option.getOrNull)),

        /** A state value for the sign-in; single use, 15 minutes. */
        startLinear: () =>
          Effect.gen(function* () {
            const nonce = crypto.randomUUID().replaceAll("-", "");

            yield* kv.put(Schema.Number, `linear:start:${nonce}`, Date.now());

            return nonce;
          }),

        takeLinearStart: (nonce: string) =>
          Effect.gen(function* () {
            const key = `linear:start:${nonce}`;
            const at = yield* kv.get(Schema.Number, key);

            yield* kv.remove(key);

            return Option.match(at, {
              onNone: () => false,
              onSome: (value) => Date.now() - value < GITHUB_START_MS,
            });
          }),

        linkLinearSession: (sessionId: string, link: LinearSessionLink) =>
          kv.put(LinearSessionLink, `linear:session:${sessionId}`, link),

        linearSession: (sessionId: string) =>
          kv
            .get(LinearSessionLink, `linear:session:${sessionId}`)
            .pipe(Effect.map(Option.getOrNull)),

        /** The last model list read for a provider; kept until the owner refreshes it. */
        providerModels: (provider: Provider) =>
          kv.get(ProviderModels, `provider-models:${provider}`).pipe(Effect.map(Option.getOrNull)),

        saveProviderModels: (provider: Provider, value: ProviderModels) =>
          kv.put(ProviderModels, `provider-models:${provider}`, value),

        /** The lists that the default models are chosen from. They are read again on their own. */
        defaultLists: () =>
          Effect.forEach(Provider.literals, (provider) =>
            kv.get(DefaultList, `default-list:${provider}`).pipe(
              Effect.map((list) => ({
                provider,
                models: Option.isNone(list) ? [] : list.value.models,
              })),
            ),
          ),

        saveDefaultList: (provider: Provider, models: ReadonlyArray<string>) =>
          kv.put(DefaultList, `default-list:${provider}`, { models, checkedAt: Date.now() }),

        /** Which of these lists to read now. Each counts as read, so only one caller gets it. */
        takeDueLists: (providers: ReadonlyArray<Provider>) =>
          Effect.filter(providers, (provider) =>
            Effect.gen(function* () {
              const key = `default-list:${provider}`;
              const list = yield* kv.get(DefaultList, key);

              if (Option.isSome(list) && !DefaultModels.isDue(provider, list.value.checkedAt))
                return false;

              yield* kv.put(DefaultList, key, {
                models: Option.isNone(list) ? [] : list.value.models,
                checkedAt: Date.now(),
              });

              return true;
            }),
          ),

        /** The general `.claude/` folder as parsed by its storage scope; kept here for prompts. */
        generalCustomization: () =>
          kv
            .get(ProjectCustomization, "general-customization")
            .pipe(Effect.map(Option.getOrElse((): ProjectCustomization | null => null))),

        setGeneralCustomization: (value: ProjectCustomization) =>
          kv.put(ProjectCustomization, "general-customization", value),

        /** First use claims the deployment. Later calls only verify. */
        claim: (tokenHash: string) =>
          Effect.gen(function* () {
            const current = yield* state.storage.get<string>("owner").pipe(Effect.orDie);

            if (current === undefined) {
              yield* state.storage.put("owner", tokenHash).pipe(Effect.orDie);

              return true;
            }

            return current === tokenHash;
          }),

        claimed: () =>
          state.storage.get<string>("owner").pipe(
            Effect.map((value) => value !== undefined),
            Effect.orDie,
          ),

        verify: (tokenHash: string) =>
          state.storage.get<string>("owner").pipe(
            Effect.map((value) => value !== undefined && value === tokenHash),
            Effect.orDie,
          ),

        projects: () =>
          kv
            .list(ProjectRef, "project:")
            .pipe(
              Effect.map((rows) =>
                rows.map(([, project]) => project).toSorted((a, b) => b.createdAt - a.createdAt),
              ),
            ),

        addProject: (project: ProjectRef) => kv.put(ProjectRef, `project:${project.id}`, project),

        /** Drop a project from the list; the Linear default goes with it. */
        removeProject: (id: ProjectId) =>
          Effect.gen(function* () {
            yield* kv.remove(`project:${id}`);

            const linear = yield* kv.get(Schema.String, "linear:project");

            if (Option.isSome(linear) && linear.value === id) yield* kv.remove("linear:project");

            // Deleted, or shared now: nobody else may work on this person's Mac.
            for (const [key, folder] of yield* kv.list(FolderRecord, "folder:"))
              if (folder.projectId === id) yield* kv.remove(key);
          }),

        /* ---------- folders on this person's Macs (lib/FolderMcp.ts) ---------- */

        openFolder: (threadId: ThreadId, projectId: ProjectId, folderId: string) =>
          kv.put(FolderRecord, `folder:${threadId}`, { threadId, projectId, folderId }),

        closeFolder: (threadId: ThreadId) => kv.remove(`folder:${threadId}`),

        /** A call waits for the Mac. False: the folder was taken away. */
        callFolder: (threadId: ThreadId) =>
          Effect.gen(function* () {
            const known = Option.isSome(yield* kv.get(FolderRecord, `folder:${threadId}`));

            if (known) folderCalls.set(threadId, Date.now());

            return known;
          }),

        folders: () =>
          kv.list(FolderRecord, "folder:").pipe(
            Effect.map((rows) =>
              rows.map(([, { folderId, threadId }]): OpenFolder => ({
                threadId,
                folderId,
                waiting: (folderCalls.get(threadId) ?? 0) > Date.now() - FOLDER_CALL_MS,
              })),
            ),
          ),

        renameProject: (id: ProjectId, name: string) =>
          kv.get(ProjectRef, `project:${id}`).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (project) => kv.put(ProjectRef, `project:${id}`, { ...project, name }),
              }),
            ),
          ),

        credentialIds: () => ids("credentials"),
        addCredential: (id: CredentialId) => addId("credentials", id),
        removeCredential: (id: CredentialId) => removeId("credentials", id),

        /** The id kept for the next new sign-in of a provider, whose workspace is warmed ahead. */
        warmId: (provider: string) =>
          state.storage.get<string>(`warm:${provider}`).pipe(Effect.orDie),
        setWarmId: (provider: string, id: CredentialId) =>
          state.storage.put(`warm:${provider}`, id).pipe(Effect.orDie),
        clearWarmId: (provider: string) =>
          state.storage.delete(`warm:${provider}`).pipe(Effect.asVoid, Effect.orDie),

        environments: () =>
          kv
            .list(Environment, "env:")
            .pipe(Effect.map((rows) => rows.map(([, environment]) => environment))),

        environment: (id: EnvironmentId) =>
          kv.get(Environment, `env:${id}`).pipe(Effect.map(Option.getOrNull)),

        /**
         * Save `next` in the place of `before`. False: `before` is not what is stored any more.
         * `sealed` is as in `saveEnvironment`.
         */
        replaceEnvironment: (
          before: Environment | null,
          next: Environment,
          sealed: Readonly<Record<string, string>> = {},
        ) =>
          Effect.gen(function* () {
            if (before !== null) {
              const now = yield* kv.get(Environment, `env:${before.id}`);

              if (JSON.stringify(Option.getOrNull(now)) !== JSON.stringify(before)) return false;
            }

            yield* keepEnvironment(next, sealed);

            return true;
          }),

        /** Save an environment. Sealed values replace the stored ones by name; others are kept. */
        saveEnvironment: (environment: Environment, sealed: Readonly<Record<string, string>>) =>
          keepEnvironment(environment, sealed).pipe(Effect.as(environment)),

        /** The Settings layer of agent controls: defaults for every project and chat. */
        controls: () =>
          kv.get(Controls, "controls").pipe(Effect.map(Option.getOrElse((): Controls => ({})))),

        setControls: (patch: ControlsPatch) =>
          Effect.gen(function* () {
            const current = yield* kv
              .get(Controls, "controls")
              .pipe(Effect.map(Option.getOrElse((): Controls => ({}))));

            yield* EarlyAllow.open(kv, current);

            const next = patchControls(current, patch);

            yield* kv.put(Controls, "controls", next);

            return next;
          }),

        /** Tools on Allow in Settings since before auto mode checked calls. */
        earlyAllow: () =>
          kv.get(Controls, "controls").pipe(
            Effect.map(Option.getOrElse((): Controls => ({}))),
            Effect.flatMap((current) => EarlyAllow.open(kv, current)),
          ),

        closeEarlyAllow: () => EarlyAllow.close(kv),

        /** Sealed secret values for the egress handler, which holds the data key. */
        sealedSecrets: (id: EnvironmentId) =>
          kv.get(SealedValues, `envsecret:${id}`).pipe(Effect.map(Option.getOrElse(() => ({})))),

        /** General memory stored here before it moved to git: the seed of the new repository. */
        legacyMemory: () =>
          kv.list(MemoryFile, "mem:").pipe(Effect.map((rows) => rows.map(([, file]) => file))),

        /** Worker changes to general memory that wait for the owner. */
        pendingMemory: () =>
          kv
            .list(PendingMemory, "pendingmem:")
            .pipe(Effect.map((rows) => rows.map(([, change]) => change))),

        addPendingMemory: (change: PendingMemory) =>
          kv.put(
            PendingMemory,
            `pendingmem:${String(change.at).padStart(15, "0")}:${change.id}`,
            change,
          ),

        /** Remove one pending change: it is saved, or the owner refused it. */
        dropPendingMemory: (id: string) =>
          Effect.gen(function* () {
            const rows = yield* kv.list(PendingMemory, "pendingmem:");
            const row = rows.find(([, change]) => change.id === id);

            if (row !== undefined) yield* kv.remove(row[0]);
          }),

        notify: (notification: Notification) =>
          Effect.gen(function* () {
            yield* kv.put(
              Notification,
              `note:${String(notification.at).padStart(15, "0")}:${notification.id}`,
              notification,
            );

            const rows = yield* kv.list(Notification, "note:");

            for (const [key] of rows.slice(0, Math.max(0, rows.length - KEEP_NOTIFICATIONS))) {
              yield* kv.remove(key);
            }

            yield* PubSub.publish(notifications, notification);

            // A push service can be slow, and the thread does not wait for it.
            yield* state.waitUntil(push(notification));
          }),

        ...pushDevices,

        ...InboxStore.make(kv),

        recentNotifications: () =>
          kv
            .list(Notification, "note:")
            .pipe(Effect.map((rows) => rows.map(([, note]) => note).slice(-50))),

        watchNotifications: () => Stream.fromPubSub(notifications),

        /** Whether general memory learns from what this person writes. On until they turn it off. */
        learning: () =>
          kv.get(Schema.Boolean, "learning").pipe(Effect.map(Option.getOrElse(() => true))),

        setLearning: (on: boolean) => kv.put(Schema.Boolean, "learning", on),
      };
    });
  }),
) {}
