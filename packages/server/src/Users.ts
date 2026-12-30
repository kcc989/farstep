import * as Cloudflare from "@alchemy.run/cloudflare";
import type { ProjectId } from "@farstep/contract/Ids";
import type { AuthSettings, Device, Member, OAuthProvider, Role } from "@farstep/contract/User";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as AccessSignIn from "./lib/AccessSignIn.ts";
import * as Auth from "./lib/Auth.ts";
import * as BackupParts from "./lib/BackupParts.ts";
import * as Crypto from "./lib/Crypto.ts";
import * as Keys from "./lib/Keys.ts";
import * as OutsideAgents from "./lib/OutsideAgents.ts";
import * as StorageCopy from "./lib/StorageCopy.ts";

/** A sign-in request forwarded from the Api (a Request does not cross a Durable Object call). */
export interface AuthRequest {
  readonly method: string;
  /** The path under /auth and the query, e.g. "/auth/sign-in/passkey?x=1". */
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body: string;
}

export interface AuthReply {
  readonly status: number;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body: string;
  /** Magic links to mail, for the Api (which holds the email binding). */
  readonly mail: ReadonlyArray<Auth.Mail>;
}

/** Where a request came from, as the Api saw it. */
export interface SiteInput {
  readonly site: Auth.Site;
  /** True when the origin came from the web Worker's header and must be on the list. */
  readonly forwarded: boolean;
  /** The web address set at deploy time (FARSTEP_DOMAIN), trusted without a visit by an admin. */
  readonly domain: string | null;
  /** The Api's own address, where no web app is. */
  readonly api: string;
  /** Magic links on (FARSTEP_EMAIL_FROM is set). */
  readonly email: boolean;
}

const providerKey = (provider: OAuthProvider) => `provider:${provider}`;

const PROVIDERS: ReadonlyArray<OAuthProvider> = ["github", "google"];

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

/**
 * The people of this deployment: better-auth's tables and this deployment's
 * members, device tokens, invites and sign-in settings, in this object's
 * SQLite. One instance, named "users".
 */
export default class Users extends Cloudflare.DurableObject<Users>()(
  "Users",
  Effect.gen(function* () {
    const dataKey = yield* Keys.dataKey;

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      const sql: Auth.SqlLike = state.raw.storage.sql;

      Auth.migrate(sql);

      const secret = Effect.suspend(() => Crypto.sha256Hex(`${Redacted.value(dataKey())}:auth`));

      const providers = Effect.gen(function* () {
        const out: Array<Auth.Provider> = [];

        for (const provider of PROVIDERS) {
          const raw = Auth.getSetting(sql, providerKey(provider));

          if (raw === null) continue;

          const [clientId = "", sealed = ""] = raw.split("\n");

          const clientSecret = yield* Crypto.decrypt(dataKey(), sealed).pipe(
            Effect.map(Redacted.value),
            Effect.orElseSucceed(() => ""),
          );

          if (clientId !== "" && clientSecret !== "")
            out.push({ provider, clientId, clientSecret });
        }

        return out;
      });

      /** The site, when sign-in may run there. A forwarded origin must be on the list. */
      const allowed = (input: SiteInput) =>
        !input.forwarded || Auth.isTrusted(sql, input.site.origin, input.domain);

      const authFor = (input: SiteInput, outbox: Array<Auth.Mail>) =>
        Effect.gen(function* () {
          return Auth.makeAuth(sql, {
            secret: yield* secret,
            site: input.site,
            providers: yield* providers,
            email: input.email,
            outbox,
          });
        });

      return {
        ...BackupParts.make(state),

        spaces: () =>
          Effect.sync(() =>
            Auth.members(sql).flatMap(({ id }) => {
              const space = Auth.spaceOf(sql, id);

              return space === null ? [] : [space];
            }),
          ),

        restoring: () => Effect.sync(() => Auth.isRestoring(sql)),

        setRestoring: (on: boolean) => Effect.sync(() => Auth.setRestoring(sql, on)),

        /** The end of a restore, all in one step: `parts` are the lines of the backup's people. */
        replacePeople: (parts: ReadonlyArray<string>, deviceId: string) =>
          Effect.sync(() =>
            state.raw.storage.transactionSync(() =>
              Auth.replacePeople(sql, deviceId, () => {
                for (const [index, part] of parts.entries())
                  StorageCopy.write(state.raw.storage, part, index === 0);
              }),
            ),
          ),

        claimed: () => Effect.sync(() => Auth.hasMembers(sql)),

        /**
         * The first person: the admin, in the deployment's existing space,
         * signed in by this device token. False once anyone is here.
         */
        claim: (tokenHash: string, origin: string | null) =>
          Effect.sync(() => {
            if (Auth.hasMembers(sql)) return false;

            const added = Auth.addMember(sql, { name: "", email: "", role: "admin" });

            if (!added.ok) return false;

            Auth.addDevice(sql, tokenHash, added.userId, "First device");

            if (origin !== null) Auth.allowOrigin(sql, origin);

            return true;
          }),

        resolve: (tokenHash: string) => Effect.sync(() => Auth.resolve(sql, tokenHash)),

        /** The web app's address, for a link to it. Null before an admin opened it. */
        webAddress: (domain: string | null, api: string) =>
          Effect.sync(() => Auth.otherAddresses(sql, domain, [api])[0] ?? null),

        allowOrigin: (origin: string) => Effect.sync(() => Auth.allowOrigin(sql, origin)),

        /** What the sign-in page offers. */
        config: (input: SiteInput, login: AccessSignIn.AccessLogin | null) =>
          Effect.gen(function* () {
            const list = yield* providers;

            return {
              claimed: Auth.hasMembers(sql),
              passkey: allowed(input),
              magicLink: input.email && allowed(input),
              providers: allowed(input) ? list.map((item) => item.provider) : [],
              addresses: Auth.otherAddresses(sql, input.domain, [input.site.origin, input.api]),
              carry: input.forwarded && allowed(input),
              access:
                login !== null && allowed(input) && AccessSignIn.personOf(sql, login) !== null,
            };
          }),

        handle: (request: AuthRequest, input: SiteInput) =>
          Effect.gen(function* () {
            if (!allowed(input))
              return {
                status: 403,
                headers: [["content-type", "text/plain"]],
                body: "Sign in from this deployment's usual address.\n",
                mail: [],
              } satisfies AuthReply;

            const outbox: Array<Auth.Mail> = [];
            const auth = yield* authFor(input, outbox);
            const url = `${input.site.origin}${input.site.prefix}${request.path}`;
            const hasBody = request.method !== "GET" && request.method !== "HEAD";

            const response = yield* promise(() =>
              auth.handler(
                new Request(url, {
                  method: request.method,
                  headers: new Headers(
                    request.headers.map(([key, value]): [string, string] => [key, value]),
                  ),
                  body: hasBody ? request.body : null,
                  redirect: "manual",
                }),
              ),
            );

            const headers: Array<readonly [string, string]> = [];

            for (const [key, value] of response.headers)
              if (key.toLowerCase() !== "set-cookie") headers.push([key, value]);

            for (const cookie of response.headers.getSetCookie())
              headers.push(["set-cookie", cookie]);

            return {
              status: response.status,
              headers,
              body: yield* promise(() => response.text()),
              mail: outbox,
            } satisfies AuthReply;
          }),

        /** Trade a finished sign-in (better-auth's cookie) for a device token. */
        exchange: (
          headers: ReadonlyArray<readonly [string, string]>,
          deviceName: string,
          input: SiteInput,
        ) =>
          Effect.gen(function* () {
            if (!allowed(input)) return null;

            const auth = yield* authFor(input, []);

            return yield* promise(() =>
              Auth.exchange(
                sql,
                auth,
                new Headers(headers.map(([key, value]): [string, string] => [key, value])),
                deviceName,
              ),
            );
          }),

        acceptInvite: (code: string, deviceName: string) =>
          promise(() => Auth.acceptInvite(sql, code, deviceName)),

        /** Sign in with a login of Cloudflare Access that the Api verified. */
        accessSignIn: (login: AccessSignIn.AccessLogin, deviceName: string, input: SiteInput) =>
          allowed(input)
            ? promise(() => AccessSignIn.signIn(sql, login, deviceName))
            : Effect.succeed(null),

        accessLinked: (userId: string) => Effect.sync(() => AccessSignIn.linked(sql, userId)),

        linkAccess: (userId: string, login: AccessSignIn.AccessLogin) =>
          Effect.sync(() => AccessSignIn.link(sql, userId, login)),

        accessOpen: (userId: string) => Effect.sync(() => AccessSignIn.isOpen(sql, userId)),

        adoptAccess: (userId: string, login: AccessSignIn.AccessLogin) =>
          Effect.sync(() => AccessSignIn.adopt(sql, userId, login)),

        unlinkAccess: (userId: string) => Effect.sync(() => AccessSignIn.unlink(sql, userId)),

        /* ---------- people (the Api checks roles) ---------- */

        member: (userId: string) => Effect.sync((): Member | null => Auth.member(sql, userId)),

        members: () => Effect.sync((): ReadonlyArray<Member> => Auth.members(sql)),

        spaceOf: (userId: string) => Effect.sync(() => Auth.spaceOf(sql, userId)),

        spaceOfEmail: (email: string) => Effect.sync(() => Auth.spaceOfEmail(sql, email)),

        invite: (email: string, name: string, role: Role) =>
          Effect.gen(function* () {
            const added = Auth.addMember(sql, { name, email, role });

            if (!added.ok) return { ok: false as const, reason: added.reason };

            const code = yield* promise(() => Auth.newInvite(sql, added.userId));
            const member = Auth.member(sql, added.userId);

            return member === null
              ? { ok: false as const, reason: "The invite was not saved." }
              : { ok: true as const, member, code };
          }),

        newInvite: (userId: string) =>
          Effect.gen(function* () {
            const member = Auth.member(sql, userId);

            if (member === null) return null;

            return { member, code: yield* promise(() => Auth.newInvite(sql, userId)) };
          }),

        /**
         * A short-lived code that signs this person in on another address of the
         * deployment. Null when that address is not trusted: the code is a sign-in.
         */
        carryCode: (userId: string, to: string, domain: string | null) =>
          Auth.isTrusted(sql, to, domain) && Auth.member(sql, userId) !== null
            ? promise(() => Auth.newInvite(sql, userId, Auth.CARRY_MS))
            : Effect.succeed(null),

        setRole: (userId: string, role: Role) => Effect.sync(() => Auth.setRole(sql, userId, role)),

        remove: (userId: string) => Effect.sync(() => Auth.removeMember(sql, userId)),

        removalProblem: (userId: string) => Effect.sync(() => Auth.removalProblem(sql, userId)),

        updateProfile: (userId: string, name: string, email: string) =>
          Effect.sync(() => Auth.updateProfile(sql, userId, { name, email })),

        devices: (userId: string, currentId: string) =>
          Effect.sync((): ReadonlyArray<Device> => [
            ...Auth.devices(sql, userId, currentId),
            ...OutsideAgents.list(sql, userId),
          ]),

        revokeDevice: (userId: string, id: string) =>
          Effect.sync(() => {
            OutsideAgents.remove(sql, userId, id);

            return Auth.revokeDevice(sql, userId, id);
          }),

        /** A new device token for a signed-in person (a CLI or app they connect by hand). */
        mintDevice: (userId: string, name: string) =>
          promise(() => Auth.mintDevice(sql, userId, name)),

        passkeys: (userId: string) => Effect.sync(() => Auth.passkeys(sql, userId)),

        deletePasskey: (userId: string, id: string) =>
          Effect.sync(() => Auth.deletePasskey(sql, userId, id)),

        /* ---------- outside agents (lib/OutsideAgents.ts) ---------- */

        registerAgent: (body: string) =>
          Effect.flatMap(secret, (key) => promise(() => OutsideAgents.register(key, body))),

        /** What an agent asks for in its authorize request. */
        agentAsks: (query: string, resource: string) =>
          Effect.flatMap(secret, (key) => promise(() => OutsideAgents.asked(key, query, resource))),

        /** The code for an agent that this person said yes to. The Api checked the projects. */
        approveAgent: (
          userId: string,
          ask: OutsideAgents.Asked,
          projectIds: ReadonlyArray<ProjectId>,
        ) => promise(() => OutsideAgents.approve(sql, userId, ask, projectIds)),

        agentToken: (body: string, resource: string) =>
          promise(() => OutsideAgents.token(sql, body, resource)),

        revokeAgentToken: (body: string) => promise(() => OutsideAgents.revoke(sql, body)),

        outsideAgent: (tokenHash: string) =>
          Effect.sync(() => OutsideAgents.resolve(sql, tokenHash)),

        setAgentProjects: (userId: string, id: string, projectIds: ReadonlyArray<ProjectId>) =>
          Effect.sync(() => OutsideAgents.setProjects(sql, userId, id, projectIds)),

        /* ---------- sign-in settings (admin) ---------- */

        settings: (base: string, emailFrom: string | null) =>
          Effect.sync(() => {
            const list = PROVIDERS.flatMap((provider) => {
              const raw = Auth.getSetting(sql, providerKey(provider));

              return raw === null
                ? []
                : [
                    {
                      provider,
                      clientId: raw.split("\n")[0] ?? "",
                      callbackUrl: `${base}/callback/${provider}`,
                    },
                  ];
            });

            return {
              providers: list,
              emailFrom,
              origins: Auth.origins(sql),
            } satisfies AuthSettings;
          }),

        saveProvider: (provider: OAuthProvider, clientId: string, clientSecret: string) =>
          Effect.gen(function* () {
            if (clientId.trim() === "") {
              Auth.putSetting(sql, providerKey(provider), null);

              return;
            }

            const previous = Auth.getSetting(sql, providerKey(provider));
            const keep = previous?.split("\n")[1] ?? "";

            const sealed =
              clientSecret.trim() === ""
                ? keep
                : yield* Crypto.encrypt(dataKey(), clientSecret.trim());

            Auth.putSetting(sql, providerKey(provider), `${clientId.trim()}\n${sealed}`);
          }),

        removeOrigin: (origin: string) => Effect.sync(() => Auth.removeOrigin(sql, origin)),
      };
    });
  }),
) {}
