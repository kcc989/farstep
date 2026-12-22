import { describe, expect, it } from "vitest";
import { tokenRequest } from "./cloudflare-tokens.ts";

const ACCOUNT = "a".repeat(32);

describe("the tokens the installer makes", () => {
  it("lets the usage token read usage, and nothing else", () => {
    expect(tokenRequest("usage", "farstep", ACCOUNT)).toEqual({
      name: "farstep usage",
      policies: [
        {
          effect: "allow",
          permission_groups: [{ id: "b89a480218d04ceb98b4fe57ca29dc1f" }],
          resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: "*" },
        },
      ],
    });
  });

  it("keeps the deploy token inside the one account, its zones too", () => {
    const { policies } = tokenRequest("deploys", "farstep", ACCOUNT);

    expect(policies.map((policy) => policy.permission_groups.length)).toEqual([6, 2]);

    for (const { resources } of policies)
      expect(Object.keys(resources)).toEqual([`com.cloudflare.api.account.${ACCOUNT}`]);
  });
});
