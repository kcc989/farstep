import * as Schema from "effect/Schema";
import { ProjectId } from "./Ids.ts";

/**
 * People on one deployment. Each person has a space of their own (projects,
 * chats, memory, model sign-ins). An admin also invites people and sets up
 * what the whole deployment shares: sign-in methods, GitHub and Linear.
 */
export const Role = Schema.Literals(["admin", "member"]);

export type Role = typeof Role.Type;

export const Member = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  role: Role,
  createdAt: Schema.Number,
  /** False until the person opens their invite or signs in once. */
  joined: Schema.Boolean,
  /** Passkeys on the account. */
  passkeys: Schema.Number,
  /** Sign-in providers linked to the account ("github", "google"). */
  providers: Schema.Array(Schema.String),
});

export type Member = typeof Member.Type;

/** A person as the others on this Farstep see them. */
export const Person = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
});

export type Person = typeof Person.Type;

/** The person this device is signed in as. */
export const Me = Schema.Struct({
  member: Member,
  /** The id of the device token this request used. */
  deviceId: Schema.String,
  /** Where an outside agent connects (OutsideAgent.ts). Missing from an older server. */
  agentAddress: Schema.optionalKey(Schema.String),
});

export type Me = typeof Me.Type;

/** A device (browser, app, CLI) signed in as one person. */
export const Device = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  createdAt: Schema.Number,
  lastUsedAt: Schema.Number,
  current: Schema.Boolean,
  /** Not a device but an outside agent, which reaches only these projects (OutsideAgent.ts). */
  agent: Schema.optionalKey(Schema.Struct({ projectIds: Schema.Array(ProjectId) })),
});

export type Device = typeof Device.Type;

export const Passkey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  createdAt: Schema.Number,
});

export type Passkey = typeof Passkey.Type;

export const OAuthProvider = Schema.Literals(["github", "google"]);

export type OAuthProvider = typeof OAuthProvider.Type;

/** One OAuth provider as the admin sees it. The secret never leaves the server. */
export const OAuthProviderSettings = Schema.Struct({
  provider: OAuthProvider,
  clientId: Schema.String,
  /** The redirect URL to paste in the provider's app settings. */
  callbackUrl: Schema.String,
});

export type OAuthProviderSettings = typeof OAuthProviderSettings.Type;

export const AuthSettings = Schema.Struct({
  providers: Schema.Array(OAuthProviderSettings),
  /** The sender for magic links (FARSTEP_EMAIL_FROM); null turns magic links off. */
  emailFrom: Schema.NullOr(Schema.String),
  /** Addresses that may open the sign-in pages (web app origins). */
  origins: Schema.Array(Schema.String),
});

export type AuthSettings = typeof AuthSettings.Type;

/** What the sign-in page offers, before anyone signs in (GET /auth-config). */
export const AuthConfig = Schema.Struct({
  claimed: Schema.Boolean,
  needsCode: Schema.Boolean,
  passkey: Schema.Boolean,
  magicLink: Schema.Boolean,
  providers: Schema.Array(OAuthProvider),
  /** The deployment's other web addresses, where this browser may be signed in already. */
  addresses: Schema.optional(Schema.Array(Schema.String)),
  /** This address may take over a sign-in from another one (POST /sign-in-code there). */
  carry: Schema.optional(Schema.Boolean),
  /** The Cloudflare Access login of this browser signs a person in (POST /access-exchange). */
  access: Schema.optional(Schema.Boolean),
});

export type AuthConfig = typeof AuthConfig.Type;

/** The Cloudflare Access login as a way to sign in, for the person signed in (/access-login). */
export const AccessLogin = Schema.Struct({
  /** The Access login of this browser; null when Access is not in front of the deployment. */
  current: Schema.NullOr(Schema.String),
  /** The Access login that signs this person in; null when it is off. */
  linked: Schema.NullOr(Schema.String),
});

export type AccessLogin = typeof AccessLogin.Type;

/** A new invite: the link path is shown once (`#invite=<code>`). */
export const Invite = Schema.Struct({
  member: Member,
  code: Schema.String,
  emailed: Schema.Boolean,
});

export type Invite = typeof Invite.Type;

/** The header the web Worker sets with the address the browser opened. */
export const WEB_ORIGIN_HEADER = "x-farstep-origin";

/** Where better-auth answers, under the Api (the browser sees it under /api). */
export const AUTH_PATH = "/auth";
