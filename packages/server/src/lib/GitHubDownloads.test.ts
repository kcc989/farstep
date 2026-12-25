import { GITHUB } from "@farstep/contract/Project";
import { expect, it } from "vitest";
import { isDownload, open } from "./GitHubDownloads.ts";

const asks = (path: string, method = "GET", host = "api.github.com") =>
  isDownload(GITHUB, method, new URL(`https://${host}${path}`));

it("knows a request for a log or an artifact, and no other", () => {
  for (const path of ["jobs/1/logs", "runs/1/logs", "runs/1/attempts/2/logs", "artifacts/1/zip"])
    expect(asks(`/repos/acme/app/actions/${path}`)).toBe(true);

  expect(asks("/repos/acme/app/actions/runs/1/logs", "DELETE")).toBe(false);
  expect(asks("/repos/acme/app/actions/runs/1")).toBe(false);
  expect(asks("/repos/acme/app/zipball/main")).toBe(false);
  expect(asks("/repos/acme/app/actions/jobs/1/logs", "GET", "github.com")).toBe(false);
});

it("opens GitHub's link with nothing of the workspace's request", async () => {
  const sent: Array<Request> = [];

  const get = (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));

    return Promise.resolve(new Response("the log"));
  };

  const link = "https://productionresultssa7.blob.core.windows.net/log?sig=x";
  const answer = new Response(null, { status: 302, headers: { location: link } });

  expect(await (await open(answer, get)).text()).toBe("the log");
  expect(sent.map(({ url }) => url)).toEqual([link]);
  expect([...(sent[0]?.headers.keys() ?? [])]).toEqual(["user-agent"]);

  const missing = new Response("Not Found", { status: 404 });
  const plain = new Response(null, { status: 302, headers: { location: "http://a.example/" } });

  expect(await open(missing, get)).toBe(missing);
  expect(await open(plain, get)).toBe(plain);
  expect(sent).toHaveLength(1);
});
