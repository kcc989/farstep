import { describe, expect, it } from "vitest";
import { parseEnv } from "./Environment.ts";
import { DEFAULT_POLICY, hostAllowed } from "./Network.ts";

describe("environment variables", () => {
  it("reads .env lines, quotes and comments", () => {
    const parsed = parseEnv(
      [
        "# comment",
        "NODE_ENV=development",
        "export LOG_LEVEL=debug # trailing",
        'GREETING="hello # world"',
        "MULTI='a",
        "b'",
        'ESCAPED="x\\ny"',
      ].join("\n"),
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.vars).toEqual([
      { name: "NODE_ENV", value: "development" },
      { name: "LOG_LEVEL", value: "debug" },
      { name: "GREETING", value: "hello # world" },
      { name: "MULTI", value: "a\nb" },
      { name: "ESCAPED", value: "x\ny" },
    ]);
  });

  it("refuses bad lines and names Farstep sets", () => {
    expect(parseEnv("not a pair\nPATH=/x\nOPEN='never").errors).toHaveLength(3);
  });
});

describe("network access", () => {
  const vendor = ["api.anthropic.com"];

  it("None keeps GitHub, the vendor and secret hosts only", () => {
    const none = { ...DEFAULT_POLICY, network: "none" as const, allowedHosts: ["example.com"] };
    const secret = { name: "K", host: "api.example.net", header: "a", template: "{secret}" };

    expect(hostAllowed(none, "github.com", [])).toBe(true);
    expect(hostAllowed(none, "api.anthropic.com", vendor)).toBe(true);
    expect(hostAllowed({ ...none, secrets: [secret] }, "api.example.net", [])).toBe(true);
    expect(hostAllowed(none, "registry.npmjs.org", [])).toBe(false);
    expect(hostAllowed(none, "example.com", [])).toBe(false);
  });

  it("Limited adds package managers when on, and listed hosts", () => {
    const limited = { ...DEFAULT_POLICY, allowedHosts: ["*.example.com"] };

    expect(hostAllowed(limited, "registry.npmjs.org", [])).toBe(true);
    expect(hostAllowed(limited, "a.example.com", [])).toBe(true);
    expect(hostAllowed(limited, "example.org", [])).toBe(false);
    expect(hostAllowed({ ...limited, packageManagers: false }, "registry.npmjs.org", [])).toBe(
      false,
    );
  });

  it("Full allows any host", () => {
    expect(hostAllowed({ ...DEFAULT_POLICY, network: "full" }, "example.org", [])).toBe(true);
  });
});
