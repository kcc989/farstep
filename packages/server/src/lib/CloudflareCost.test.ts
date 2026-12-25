import { describe, expect, it } from "vitest";
import { isResource } from "./CloudflareCost.ts";

const at = { prefix: "farstep", stage: "prod" };

describe("isResource", () => {
  it("tells this deployment from other stages, copies and apps", () => {
    expect(isResource(at, "api", "farstep-api-prod-pses7r5ialkftzbu")).toBe(true);
    expect(isResource(at, "api", "farstep-api-diag-pses7r5ialkftzbu")).toBe(false);
    expect(isResource(at, "api", "farstep-two-api-prod-pses7r5ialkftzbu")).toBe(false);
    expect(isResource(at, "api", "farstep-core-staging")).toBe(false);
  });
});
