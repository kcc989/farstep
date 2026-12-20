import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { verify } from "./McpEvents.ts";

const secretBytes = new Uint8Array(32).fill(7);
const secret = `whsec_${btoa(String.fromCharCode(...secretBytes))}`;

const sign = async (id: string, timestamp: string, body: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );

  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
};

const check = (timestamp: string, value: string, text: string) =>
  Effect.runPromise(verify(secret, { id: "msg_1", timestamp, signature: value }, text));

describe("MCP event webhooks", () => {
  it("accepts a fresh Standard Webhooks signature and refuses others", async () => {
    const now = String(Math.floor(Date.now() / 1000));
    const body = '{"eventId":"e1"}';
    const signature = await sign("msg_1", now, body);

    expect(await check(now, `v1,bad ${signature}`, body)).toBe(true);
    expect(await check(now, signature, '{"eventId":"e2"}')).toBe(false);
    expect(await check(String(Number(now) - 600), signature, body)).toBe(false);
  });
});
