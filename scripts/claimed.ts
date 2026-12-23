/**
 * Does a deployment have an owner already? `setup` asks this after a deploy, so an
 * update does not print a claim link that no longer works.
 */
import { Option, Schema } from "effect";

const Answer = Schema.Struct({ claimed: Schema.Boolean });

/**
 * Asks each web address in turn until one answers. Null: none did, for example because
 * Cloudflare Access is in front or a new domain has no certificate yet.
 */
export const claimedAt = async (
  webUrls: ReadonlyArray<string>,
  get: (url: string) => Promise<Response> = (url) =>
    fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) }),
): Promise<boolean | null> => {
  for (const webUrl of webUrls) {
    try {
      const response = await get(`${webUrl}/api/claimed`);

      if (!response.ok) continue;

      const answer = Schema.decodeUnknownOption(Answer)(await response.json());

      if (Option.isSome(answer)) return answer.value.claimed;
    } catch {
      // Not reachable, or not JSON: try the next address.
    }
  }

  return null;
};
