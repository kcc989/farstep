import { createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { appJwt, classify, signatureValid } from "./GitHubApp.ts";

const at = (method: string, url: string, query: string | null = null) =>
  classify(method, new URL(url), query);

describe("classify", () => {
  it("finds the owner and whether a request writes", () => {
    expect(at("GET", "https://api.github.com/repos/acme/app/issues")).toEqual({
      owner: "acme",
      write: false,
    });
    expect(at("POST", "https://api.github.com/repos/acme/app/issues/1/comments")?.write).toBe(true);
    expect(at("POST", "https://github.com/acme/app.git/git-receive-pack")).toEqual({
      owner: "acme",
      write: true,
    });
    expect(at("POST", "https://github.com/acme/app.git/git-upload-pack")?.write).toBe(false);
    expect(at("POST", "https://api.github.com/graphql", "query { viewer { login } }")?.write).toBe(
      false,
    );
    expect(at("POST", "https://api.github.com/graphql", "mutation { x }")?.write).toBe(true);
    expect(at("GET", "https://example.com/acme")).toBeNull();
  });
});

describe("App auth", () => {
  it("signs an RS256 JWT with GitHub's PKCS#1 key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const jwt = await Effect.runPromise(appJwt(privateKey, 42, 1_800_000_000_000));
    const [head = "", claims = "", signature = ""] = jwt.split(".");

    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ iss: "42" });
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        createPublicKey(privateKey),
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });

  it("checks webhook signatures", async () => {
    const body = '{"action":"created"}';
    const good = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;

    expect(await Effect.runPromise(signatureValid("s3cret", body, good))).toBe(true);
    expect(await Effect.runPromise(signatureValid("other", body, good))).toBe(false);
    expect(await Effect.runPromise(signatureValid("s3cret", body, null))).toBe(false);
  });
});
