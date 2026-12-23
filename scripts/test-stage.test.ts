import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { TestConfig, expiryOf, isTestStage, newStage, stagesIn } from "./test-stage.ts";

const NOW = Date.UTC(2026, 11, 23, 15);

describe("test stages", () => {
  it("carry the time at which they may be removed", () => {
    const stage = newStage(2, NOW);

    expect(isTestStage(stage)).toBe(true);
    expect(expiryOf(stage)?.getTime()).toBe(NOW + 2 * 3_600_000);
  });

  it("never match what is not a test deployment", () => {
    for (const stage of ["prod", "", "diag", "dev_casey", "test", "test-prod", "test-abcde-12345"])
      expect(isTestStage(stage)).toBe(false);
  });

  it("are found from the names of their resources only", () => {
    const stage = newStage(2, NOW);

    const names = [
      `farstep-api-${stage}-pses7r5ialkftzbu`,
      `farstep-memory-${stage}`,
      "farstep-api-prod-pses7r5ialkftzbu",
      "farstep-memory",
      `other-api-${stage}-pses7r5ialkftzbu`,
      "farstep-test-api-prod-ovlv7cd72trv4tcr",
    ];

    expect(stagesIn("farstep", names)).toEqual([stage]);
  });
});

const decode = Schema.decodeUnknownSync(TestConfig, { onExcessProperty: "error" });

describe("TestConfig", () => {
  it("has a default for everything", () => {
    const config = decode({});

    expect(config.keep).toBe(false);
    expect(config.checks.map(({ name }) => name)).toContain("smoke");
  });

  it("refuses settings that reach production", () => {
    expect(() => decode({ settings: { FARSTEP_DOMAIN: "example.com" } })).toThrow("FARSTEP_DOMAIN");
    expect(() => decode({ settings: { FARSTEP_ACCESS: "on" } })).toThrow("FARSTEP_ACCESS");
  });
});
