import { CredentialId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";
import { route } from "./ModelRoute.ts";

const sub = { id: CredentialId.make("sub"), provider: "claude-subscription" } as const;
const key = { id: CredentialId.make("key"), provider: "anthropic-key" } as const;
const gpt = { id: CredentialId.make("gpt"), provider: "codex-subscription" } as const;

const onSub = { credentialId: sub.id, model: "claude-opus-5-5" };
const onKey = { credentialId: key.id, model: "claude-opus-5-5" };

describe("routing between the Anthropic key and the Claude subscription", () => {
  it("sends chats to the key and code to the subscription", () => {
    expect(route(onSub, [sub, key, gpt], "chat")).toEqual(onKey);
    expect(route(onSub, [sub, key, gpt], "code")).toEqual(onSub);
    expect(route(onKey, [sub, key, gpt], "code")).toEqual(onSub);
    expect(route(onKey, [sub, key, gpt], "chat")).toEqual(onKey);
  });

  it("changes nothing with one of the two, or for another provider", () => {
    expect(route(onSub, [sub, gpt], "chat")).toEqual(onSub);
    expect(route(onKey, [key], "code")).toEqual(onKey);
    expect(route({ credentialId: gpt.id, model: "gpt-5-codex" }, [sub, key, gpt], "chat")).toEqual({
      credentialId: gpt.id,
      model: "gpt-5-codex",
    });
    expect(route(null, [sub, key], "chat")).toBeNull();
  });
});
