import { expect, test } from "vitest";
import { claimedAt } from "./claimed.ts";

const get = async (url: string) => {
  if (url.startsWith("https://down")) throw new Error("no certificate");

  if (url.startsWith("https://access")) return new Response("<html>Sign in</html>");

  return Response.json({ claimed: url === "https://owned/api/claimed", needsCode: true });
};

test("the first address that answers decides, and no answer is not a guess", async () => {
  expect(await claimedAt(["https://down", "https://owned"], get)).toBe(true);
  expect(await claimedAt(["https://new"], get)).toBe(false);
  expect(await claimedAt(["https://down", "https://access"], get)).toBe(null);
});
