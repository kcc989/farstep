import { describe, expect, it } from "vitest";
import { parseEnv } from "./Environment.ts";
import { DEFAULT_POLICY, type NetworkPolicy, requestAllowed, worthAsking } from "./Network.ts";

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

const sends = (policy: NetworkPolicy, host: string, extra: ReadonlyArray<string> = []) =>
  requestAllowed(policy, "POST", new URL(`https://${host}/`), extra);

const reads = (policy: NetworkPolicy, host: string) =>
  requestAllowed(policy, "GET", new URL(`https://${host}/`), []);

describe("network access", () => {
  const vendor = ["api.anthropic.com"];

  it("None keeps GitHub, the vendor and secret hosts only", () => {
    const none = { ...DEFAULT_POLICY, network: "none" as const, allowedHosts: ["example.com"] };
    const secret = { name: "K", host: "api.example.net", header: "a", template: "{secret}" };

    expect(sends(none, "github.com")).toBe(true);
    expect(sends(none, "api.anthropic.com", vendor)).toBe(true);
    expect(sends({ ...none, secrets: [secret] }, "api.example.net")).toBe(true);
    expect(reads(none, "registry.npmjs.org")).toBe(false);
    expect(reads(none, "example.com")).toBe(false);
  });

  it("Limited opens listed hosts, and package hosts for downloads", () => {
    const limited = { ...DEFAULT_POLICY, allowedHosts: ["*.example.com"] };

    expect(sends(limited, "a.example.com")).toBe(true);
    expect(reads(limited, "example.org")).toBe(false);
    expect(reads(limited, "someone.s3.amazonaws.com")).toBe(false);
    expect(reads(limited, "registry.npmjs.org")).toBe(true);
    expect(sends(limited, "registry.npmjs.org")).toBe(false);
    expect(sends({ ...limited, allowedHosts: ["registry.npmjs.org"] }, "registry.npmjs.org")).toBe(
      true,
    );
    expect(reads({ ...limited, packageManagers: false }, "registry.npmjs.org")).toBe(false);

    // A clone and `npm install` send a request to read.
    for (const url of [
      "https://gitlab.com/group/project.git/git-upload-pack",
      "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
    ])
      expect(requestAllowed(limited, "POST", new URL(url), [])).toBe(true);

    expect(
      requestAllowed(limited, "POST", new URL("https://gitlab.com/a/b.git/git-receive-pack"), []),
    ).toBe(false);
  });

  it("Full allows any host", () => {
    expect(sends({ ...DEFAULT_POLICY, network: "full" }, "example.org")).toBe(true);
  });

  it("asks about hosts that an agent wants, not about reports and parts of a page", () => {
    expect(worthAsking("api.example.org", null)).toBe(true);
    expect(worthAsking("example.org", "document")).toBe(true);
    expect(worthAsking("ads.example.org", "script")).toBe(false);
    expect(worthAsking("o1.ingest.sentry.io", null)).toBe(false);
    expect(worthAsking("10.0.0.1", null)).toBe(false);
  });
});
