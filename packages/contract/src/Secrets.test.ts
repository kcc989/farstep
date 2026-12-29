import { expect, it } from "vitest";
import type { NetworkSecret } from "./Environment.ts";
import { goesTo, keptParts, needsValue } from "./Secrets.ts";

const STORED: NetworkSecret = {
  name: "ACME_KEY",
  host: "api.example.com",
  header: "authorization",
  template: "Bearer {secret}",
  otherHosts: ["*.example.org"],
  paths: ["/api/v1"],
  moreHeaders: [{ header: "X-App", template: "{secret}", key: "ACME_KEY/2" }],
};

const isSent = (address: string) => goesTo(STORED, new URL(address));

it("gives a key only to its websites and paths", () => {
  const right = [
    "https://api.example.com/api/v1",
    "https://api.example.com/api/v1/users?all=1",
    "https://eu.example.org/api/v1/",
  ];

  const wrong = [
    "https://api.example.com/",
    "https://api.example.com/api/v10",
    "https://api.example.com/api/v1/../admin",
    "https://api.example.com/api/v1/..%2Fadmin",
    "https://api.example.com/api/v1/%252e%252e/admin",
    "https://example.org/api/v1",
    "https://api.example.com.evil.test/api/v1",
    "https://evil-example.org/api/v1",
  ];

  expect([...right, ...wrong].filter(isSent)).toEqual(right);
});

it("asks for a stored key again before it goes to a new website", () => {
  expect(needsValue({ ...STORED, paths: [] }, STORED)).toEqual([]);
  expect(needsValue({ ...STORED, otherHosts: [] }, STORED)).toEqual([]);
  expect(needsValue({ ...STORED, otherHosts: ["evil.test"] }, STORED)).toEqual([
    "ACME_KEY",
    "ACME_KEY/2",
  ]);
  expect(needsValue({ ...STORED, host: "evil.test" }, STORED)).toContain("ACME_KEY");
});

it("keeps the limits of a key that an older app saves without them", () => {
  const { moreHeaders: _headers, otherHosts: _hosts, paths: _paths, ...older } = STORED;

  expect(keptParts(older, STORED)).toEqual(STORED);
});
