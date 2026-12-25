import { ALL_SCOPE_IDS } from "@alchemy.run/cloudflare/Auth/OAuthScopes";
import { expect, it } from "vitest";
import SCOPES from "../packages/server/src/lib/cloudflare-scopes.json" with { type: "json" };

it("asks Cloudflare only for permissions that it has", () => {
  const known = new Set<string>(ALL_SCOPE_IDS);

  expect(
    Object.values(SCOPES).flatMap((list) => list.filter((scope) => !known.has(scope))),
  ).toEqual([]);
});
