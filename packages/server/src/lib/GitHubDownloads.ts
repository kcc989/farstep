import type { GitServer } from "@farstep/contract/Project";
import * as MergeGuard from "./MergeGuard.ts";

/**
 * GitHub keeps the logs and artifacts of Actions in rented storage, and answers a request for one
 * with a link that works for a minute. The storage has many addresses, on a domain where anyone
 * can rent one, so a workspace must not reach it. The proxy opens the link and gives back what is
 * there. The address comes from GitHub, and nothing that the workspace sent goes with it.
 */

const DOWNLOAD =
  /^\/repos\/[^/]+\/[^/]+\/actions\/(?:jobs\/\d+\/logs|runs\/\d+(?:\/attempts\/\d+)?\/logs|artifacts\/\d+\/zip)$/;

/** Whether this request is for a log or an artifact. */
export const isDownload = (server: GitServer, method: string, url: URL) =>
  server.kind === "github" &&
  method === "GET" &&
  DOWNLOAD.test(MergeGuard.apiPath(server, url) ?? "");

/** What is behind GitHub's link. An answer without a link is given back as it is. */
export const open = async (
  answer: Response,
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> => {
  const link = answer.headers.get("location");

  if (answer.status !== 302 || link === null || !link.startsWith("https://")) return answer;

  return get(link, { headers: { "user-agent": "farstep" } });
};
