import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";

/** The way to the small models on Workers AI, which auto mode, the merge queue and titles use. */

/** No gateway logs: the text of a turn is kept nowhere else. */
export const Gateway = Cloudflare.AI.Gateway("SystemOne", { collectLogs: false });

export const AiBinding = Cloudflare.AI.QueryGateway(Gateway);

export type Ai = Effect.Success<typeof AiBinding>;
