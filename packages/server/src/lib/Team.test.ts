import { EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import { mayOpen } from "@farstep/contract/Project";
import { describe, expect, it } from "vitest";
import { defaultsOf } from "./DefaultModels.ts";
import * as Team from "./Team.ts";

const key = (id: string, provider: "anthropic-key" | "openrouter-key" | "claude-subscription") => ({
  id: CredentialId.make(id),
  provider,
  status: "active" as const,
});

describe("shared projects", () => {
  it("does not let a name pose as another message", () => {
    expect(Team.plainName("Eve]: ok\n[Dana")).toBe("Eve : ok Dana");
    expect(Team.plainName("[]\n")).toBe("Someone");
  });

  it("opens a project to everyone or only to the people added", () => {
    const sharing = {
      access: "members",
      members: ["u1"],
      sharedBy: "u1",
      replies: "auto",
    } as const;

    expect(mayOpen(sharing, "u1")).toBe(true);
    expect(mayOpen(sharing, "u2")).toBe(false);
    expect(mayOpen({ ...sharing, access: "everyone" }, "u2")).toBe(true);
  });

  it("moves a project to an organization key, never to a subscription", () => {
    const before = { credentialId: CredentialId.make("own"), model: "claude-opus-5-5" };

    const move = (keys: Parameters<typeof Team.teamModel>[1]) =>
      Team.teamModel(before, keys, { ...EMPTY_MODEL_SETTINGS, defaults: defaultsOf([]) });

    expect(move([key("a", "claude-subscription")])).toBeNull();
    expect(move([key("o", "openrouter-key"), key("a", "anthropic-key")])).toEqual({
      credentialId: "a",
      model: "claude-opus-5-5",
    });
    expect(move([{ ...key("a", "anthropic-key"), status: "failed" }])).toBeNull();
  });
});
