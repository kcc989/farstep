import * as Schema from "effect/Schema";

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  what: Schema.String,
  id: Schema.String,
}) {}

export class Invalid extends Schema.TaggedError<Invalid>()("Invalid", {
  message: Schema.String,
}) {}

export class CredentialFailed extends Schema.TaggedError<CredentialFailed>()("CredentialFailed", {
  credentialId: Schema.String,
  reason: Schema.String,
  reauthUrl: Schema.String,
}) {}

export const ApiError = Schema.Union([NotFound, Invalid, CredentialFailed]);

export type ApiError = typeof ApiError.Type;
