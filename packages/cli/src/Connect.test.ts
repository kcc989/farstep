import { expect, test } from "vitest";
import { scan } from "./Connect.ts";

test("scan reads the link, then the whole token, from terminal output", () => {
  const start =
    "\u001B[1mBrowser\u001B[1Cdidn't open? https://claude.com/cai/oauth/authorize?code=true\r\n";

  expect(scan(start)).toEqual({
    url: "https://claude.com/cai/oauth/authorize?code=true",
    token: null,
    failed: null,
  });

  expect(
    scan(
      "\u001B]8;;https://claude.ai/oauth/authorize?a=1&b=2\u0007https://claude.ai/oa\u001B]8;;\u0007",
    ).url,
  ).toBe("https://claude.ai/oauth/authorize?a=1&b=2");

  // A token still being printed is not taken.
  expect(scan(`${start}sk-ant-oat01-abcdefghijklmnopqrstuvwx`).token).toBeNull();
  expect(scan(`${start}sk-ant-oat01-abcdefghijklmnopqrstuvwx\r\n`).token).toBe(
    "sk-ant-oat01-abcdefghijklmnopqrstuvwx",
  );
});
