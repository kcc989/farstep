/** The issues of the repository, for the plays and the fixes. */
import * as Schema from "effect/Schema";
import { Issue, LABEL } from "./faults.ts";

export const env = (name: string) => process.env[name] ?? "";

export const github = async (
  path: string,
  method = "GET",
  body?: Readonly<Record<string, Schema.Json>>,
) => {
  const token = env("GITHUB_TOKEN");

  const response = await fetch(`https://api.github.com/repos/${env("GITHUB_REPOSITORY")}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "farstep-play",
      ...(token === "" ? undefined : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? undefined : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);

  return response;
};

/** The issues that hold scenarios, open and closed. */
export const issuesOf = async (): Promise<ReadonlyArray<Issue>> => {
  if (env("GITHUB_REPOSITORY") === "") return [];

  const response = await github(`/issues?labels=${LABEL}&state=all&per_page=100`);

  return Schema.decodeUnknownSync(Schema.Array(Issue))(await response.json());
};
