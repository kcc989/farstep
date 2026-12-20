import * as Schema from "effect/Schema";

/** Secret material stored (encrypted) in a Credential DO. */
export const StoredSecret = Schema.TaggedUnion({
  ApiKey: { key: Schema.String },
  OAuth: {
    access: Schema.String,
    refresh: Schema.String,
    expires: Schema.Number,
    accountId: Schema.NullOr(Schema.String),
  },
  ClaudeToken: { token: Schema.String, expiresAt: Schema.Number },
  /** The agy credential cache, as a base64 tar of ~/.gemini. */
  AgyCache: { tarBase64: Schema.String },
});

export type StoredSecret = typeof StoredSecret.Type;

/** What a thread gets from a Credential DO for one session. Never a refresh token. */
export const AccessGrant = Schema.TaggedUnion({
  ApiKey: { key: Schema.String },
  Bearer: { token: Schema.String, expires: Schema.Number, accountId: Schema.NullOr(Schema.String) },
  ClaudeToken: { token: Schema.String },
  AgyCache: { tarBase64: Schema.String },
});

export type AccessGrant = typeof AccessGrant.Type;
