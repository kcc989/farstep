import { CredentialId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";
import { allOwned, route } from "./ModelRoute.ts";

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

  it("runs chats on the subscription when the owner says so, or when the key lacks the model", () => {
    expect(route(onKey, [sub, key], "chat", "subscription")).toEqual(onSub);
    expect(route(onSub, [sub, key], "chat", "subscription")).toEqual(onSub);

    const unknown = { credentialId: key.id, model: "claude-not-in-the-catalog" };

    expect(route(unknown, [sub, key], "chat")).toEqual({ ...unknown, credentialId: sub.id });
    expect(route(unknown, [key], "chat")).toEqual(unknown);
  });
});

it("takes a model only on a credential of the space, or on the one that was there", () => {
  expect(allOwned([onSub, null, undefined], [sub.id], [])).toBe(true);
  expect(allOwned([onSub, onKey], [sub.id], [])).toBe(false);
  expect(allOwned([onKey], [sub.id], [onSub, null, undefined])).toBe(false);
  expect(allOwned([onKey], [sub.id], [onKey])).toBe(true);
});
