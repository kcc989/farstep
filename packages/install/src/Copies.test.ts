import { expect, it } from "vitest";
import { atLeast, childEnv } from "./Copies.ts";

it("lets only a copy's own settings choose what an update or a removal acts on", () => {
  const shell = {
    HOME: "/home/a",
    CLOUDFLARE_API_TOKEN: "other-account",
    CLOUDFLARE_ACCOUNT_ID: "other",
    FARSTEP_NAME: "Production",
  };

  const saved = new Map([
    ["CLOUDFLARE_ACCOUNT_ID", "mine"],
    ["CLOUDFLARE_API_TOKEN", ""],
  ]);

  expect(childEnv(shell, saved, "test")).toEqual({
    HOME: "/home/a",
    CLOUDFLARE_ACCOUNT_ID: "mine",
    CLOUDFLARE_API_TOKEN: "",
    FARSTEP_NAME: "test",
  });
});

it("compares versions by number", () => {
  expect(atLeast("1.4.10", "1.4.4")).toBe(true);
  expect(atLeast("1.3.9", "1.4.4")).toBe(false);
});
