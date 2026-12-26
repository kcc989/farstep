import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Notification } from "@farstep/contract/Thread";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import { expect, it } from "vitest";

import * as WebPush from "./WebPush.ts";

const bytes = (text: string) => new Uint8Array(Result.getOrThrow(Base64Url.decode(text)));

const note: Notification = {
  id: "ntf_1",
  kind: "WaitingOnYou",
  projectId: ProjectId.make("proj_1"),
  threadId: ThreadId.make("thr_1"),
  title: "Export",
  body: "Which format?",
  at: 1,
};

it("encrypts as the example of RFC 8291 does", async () => {
  const publicRaw = bytes(
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  );

  const privateKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
      x: Base64Url.encode(publicRaw.slice(1, 33)),
      y: Base64Url.encode(publicRaw.slice(33)),
    },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );

  const body = await WebPush.encryptFor(
    {
      endpoint: "https://fcm.googleapis.com/fcm/send/a",
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
    "When I grow up, I want to be a watermelon",
    { salt: bytes("DGv6ra1nlYgDCS1FRnbzlw"), privateKey, publicRaw },
  );

  expect(Base64Url.encode(body)).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

it("signs for the push service that gets the request", async () => {
  const key = await WebPush.newPushKey();
  const header = await WebPush.authorizationFor(key, "https://web.push.apple.com/abc", 1_000_000);

  const [, head = "", claims = "", signature = ""] =
    /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=/.exec(header) ?? [];

  expect(JSON.parse(new TextDecoder().decode(bytes(claims)))).toEqual({
    aud: "https://web.push.apple.com",
    exp: 1000 + 12 * 60 * 60,
    sub: "https://farstep.dev",
  });

  const ec = { name: "ECDSA", namedCurve: "P-256" };

  const verifier = await crypto.subtle.importKey("raw", bytes(key.publicKey), ec, false, [
    "verify",
  ]);

  expect(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifier,
      bytes(signature),
      new TextEncoder().encode(`${head}.${claims}`),
    ),
  ).toBe(true);
});

it("calls only the push services of browser makers", () => {
  const good = [
    "https://fcm.googleapis.com/fcm/send/a",
    "https://updates.push.services.mozilla.com/wpush/v2/a",
    "https://web.push.apple.com/a",
    "https://wns2-par02p.notify.windows.com/w/?token=a",
  ];

  const bad = [
    "http://fcm.googleapis.com/a",
    "https://fcm.googleapis.com:8443/a",
    "https://fcm.googleapis.com.evil.example/a",
    "https://evilpush.apple.com/a",
    "https://169.254.169.254/a",
    "no address",
  ];

  expect([...good, ...bad].filter(WebPush.isPushService)).toEqual(good);
});

it("keeps a long text under the limit of a push", () => {
  const text = WebPush.pushText({ ...note, title: "é".repeat(5000), body: "語".repeat(5000) });

  expect(new TextEncoder().encode(text).length).toBeLessThan(3900);
});
