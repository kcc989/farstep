import { ALL_SCOPE_IDS } from "@alchemy.run/cloudflare/Auth/OAuthScopes";
import { expect, it } from "vitest";
import SCOPES from "../packages/server/src/lib/cloudflare-scopes.json" with { type: "json" };
import { repositoryOf } from "./source.ts";

it("knows a repository on GitHub by its address", () => {
  expect(repositoryOf("https://github.com/someone/farstep.git\n")).toBe("someone/farstep");
  expect(repositoryOf("git@github.com:someone/my.farstep")).toBe("someone/my.farstep");
  expect(repositoryOf("https://github.com.example.org/someone/farstep")).toBeUndefined();
});

it("asks Cloudflare only for permissions that it has", () => {
  const known = new Set<string>(ALL_SCOPE_IDS);

  expect(
    Object.values(SCOPES).flatMap((list) => list.filter((scope) => !known.has(scope))),
  ).toEqual([]);
});
