import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * The workspace image. A Durable Object (Thread or Credential) owns one
 * container of it at a time. The image holds git, toolchains and the
 * unmodified vendor CLIs, and no secret.
 */
export class Workspace extends Cloudflare.Container<Workspace>()("Workspace", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/../workspace`,
}) {}
