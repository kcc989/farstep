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
});

it("takes a model only on a credential of the space, or on the one that was there", () => {
  expect(allOwned([onSub, null, undefined], [sub.id], [])).toBe(true);
  expect(allOwned([onSub, onKey], [sub.id], [])).toBe(false);
  expect(allOwned([onKey], [sub.id], [onSub, null, undefined])).toBe(false);
  expect(allOwned([onKey], [sub.id], [onKey])).toBe(true);
});
