#!/usr/bin/env bun
/**
 * The Farstep CLI: a second client on the same RPC contract as the web app.
 * It holds no state of its own; every command reads or changes server state.
 *
 *   FARSTEP_API=https://… FARSTEP_TOKEN=… farstep projects
 *   farstep threads <projectId>
 *   farstep send <threadId> <text…>
 *   farstep watch <threadId>
 *   farstep land <threadId>
 *   farstep new-project <name> [owner/repo]
 *   farstep credentials
 *   farstep connect <claude|chatgpt|antigravity> [credentialId]
 *                                               sign in with the provider's CLI in this machine's browser
 */
import { Api, threadsIn } from "@farstep/contract/Api";
import { AuthStep } from "@farstep/contract/Credential";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { agyFolder, claudeToken, codexAuthFile } from "./Connect.ts";

/** `FARSTEP_<name>`, else empty. */
const env = (name: string): string => process.env[`FARSTEP_${name}`] ?? "";

const apiUrl = env("API").replace(/\/$/, "");
const token = env("TOKEN");
const accessId = env("ACCESS_CLIENT_ID");
const accessSecret = env("ACCESS_CLIENT_SECRET");

/** Adds a Cloudflare Access service token when the server is behind Access. */
const withAccess = (request: HttpClientRequest.HttpClientRequest) =>
  accessId === "" || accessSecret === ""
    ? request
    : request.pipe(
        HttpClientRequest.setHeader("cf-access-client-id", accessId),
        HttpClientRequest.setHeader("cf-access-client-secret", accessSecret),
      );

const protocol = RpcClient.layerProtocolHttp({
  url: `${apiUrl}/rpc`,
  transformClient: HttpClient.mapRequest((request) =>
    withAccess(HttpClientRequest.setHeader(request, "authorization", `Bearer ${token}`)),
  ),
}).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer]));

const line = (text: string) => Effect.sync(() => console.log(text));

const entryLine = (entry: Entry) =>
  Entry.match(entry, {
    User: ({ text }) => `> ${text}`,
    Assistant: ({ text }) => text,
    Thinking: () => "(thinking)",
    ToolCall: ({ name, input }) => `  ${name} ${input.slice(0, 100)}`,
    ToolResult: ({ isError, output }) => (isError ? `  error: ${output.slice(0, 200)}` : ""),
    Routed: ({ action, title, threadId }) => `-> ${action} ${title} (${threadId})`,
    Report: ({ report }) =>
      `[report ${report.missing === true ? "missing" : report.outcome}] ${report.summary}${report.prUrl === null ? "" : ` ${report.prUrl}`}`,
    StateChanged: ({ state }) => `[${state}]`,
    Artifact: ({ title, artifactId, version }) => `[artifact] ${title} (${artifactId} v${version})`,
    Notice: ({ text }) => `! ${text}`,
    Message: ({ direction, title, text }) =>
      `${direction === "in" ? "<- from" : "-> to"} ${title}: ${text}`,
    McpInput: ({ server, tool, requests, inputId }) =>
      `? ${server} needs input for ${tool} (${inputId}): ${requests.map((item) => item.url ?? item.message).join(" | ")}`,
    McpInputDone: ({ action }) => `  input ${action}`,
    Approval: ({ tool, input, approvalId }) =>
      `? approve ${tool} (${approvalId}): ${input.slice(0, 200)} (answer in the web app)`,
    ApprovalDone: ({ decision }) => `  approval ${decision}`,
    McpApp: ({ server, tool }) => `  [${server} app for ${tool}: open the web app to use it]`,
  });

const program = Effect.gen(function* () {
  const client = yield* RpcClient.make(Api);
  const [command = "help", ...args] = process.argv.slice(2);

  if (apiUrl === "" || token === "") return yield* line("Set FARSTEP_API and FARSTEP_TOKEN.");

  switch (command) {
    case "projects": {
      for (const project of yield* client.ListProjects())
        yield* line(`${project.id}  ${project.name}`);

      return;
    }

    case "threads": {
      const threads = threadsIn(
        yield* client.ListThreads({ projectId: ProjectId.make(args[0] ?? "") }),
      );

      for (const thread of threads)
        yield* line(`${thread.id}  ${thread.state.padEnd(14)} ${thread.title}`);

      return;
    }

    case "send": {
      yield* client.SendMessage({
        threadId: ThreadId.make(args[0] ?? ""),
        text: args.slice(1).join(" "),
        requestId: crypto.randomUUID(),
      });

      return yield* line("sent");
    }

    case "land": {
      yield* client.LandThread({ threadId: ThreadId.make(args[0] ?? "") });

      return yield* line("landing");
    }

    case "watch": {
      let newest = 0;

      return yield* client.WatchThread({ threadId: ThreadId.make(args[0] ?? "") }).pipe(
        Stream.runForEach((event) =>
          ThreadEvent.match(event, {
            Appended: ({ entry }) => {
              // An entry comes again when someone reacts to it.
              if (Number(entry.id) <= newest) return Effect.void;

              newest = Number(entry.id);

              const text = entryLine(entry);

              return text === "" ? Effect.void : line(text);
            },
            Delta: () => Effect.void,
            Beat: () => Effect.void,
            Rewound: ({ from }) => line(`[rewound from entry ${from}]`),
            Summary: ({ thread }) => line(`[${thread.state}] ${thread.title}`),
          }),
        ),
      );
    }

    case "new-project": {
      const [name = "", repo] = args;

      const found = repo === undefined ? null : yield* client.FindGitHubRepo({ slug: repo });

      if (repo !== undefined && found === null)
        return yield* line(
          `Farstep cannot see ${repo} on GitHub. Check the name, or the GitHub App's access.`,
        );

      const project = yield* client.CreateProject({
        name,
        instructions: "",
        repositories:
          found === null
            ? []
            : [{ slug: found.repository.slug, defaultBranch: found.repository.defaultBranch }],
      });

      return yield* line(`${project.id}  orchestrator ${project.orchestratorId}`);
    }

    case "credentials": {
      for (const credential of yield* client.ListCredentials())
        yield* line(`${credential.id}  ${credential.provider.padEnd(26)} ${credential.status}`);

      return;
    }

    case "connect": {
      const [name = "", renew] = args;

      const local = {
        claude: { provider: "claude-subscription", label: "Claude", run: claudeToken },
        chatgpt: { provider: "codex-subscription", label: "ChatGPT", run: codexAuthFile },
        antigravity: {
          provider: "antigravity-subscription",
          label: "Antigravity",
          run: agyFolder,
        },
      } as const;

      if (name !== "claude" && name !== "chatgpt" && name !== "antigravity")
        return yield* line("usage: connect <claude|chatgpt|antigravity> [credentialId]");

      const { provider, label, run } = local[name];

      yield* line(`Opening the ${label} sign-in in your browser. Approve it there.`);

      const secret = yield* run({
        onUrl: (url) => console.log(`If the browser did not open, go to:\n${url}`),
      });

      // It goes in through the token sign-in: the server asks for it, then stores it.
      const fresh = { provider, label, method: "token" } as const;

      const last = yield* client
        .StartAuth(
          renew === undefined ? fresh : { ...fresh, credentialId: CredentialId.make(renew) },
        )
        .pipe(
          Stream.tap((step) =>
            AuthStep.guards.NeedInput(step)
              ? client.AuthInput({ sessionId: step.sessionId, text: secret })
              : Effect.void,
          ),
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.runLast,
        );

      return yield* line(
        Option.match(last, {
          onNone: () => "The server ended the sign-in with no result.",
          onSome: (step) =>
            AuthStep.guards.Done(step)
              ? `Connected: ${step.credential.id}`
              : AuthStep.guards.Failed(step)
                ? `Not connected: ${step.reason}`
                : "The server ended the sign-in with no result.",
        }),
      );
    }

    default:
      return yield* line(
        "commands: projects, threads <projectId>, send <threadId> <text>, watch <threadId>, land <threadId>, new-project <name> [owner/repo], credentials, connect <claude|chatgpt|antigravity> [credentialId]",
      );
  }
}).pipe(Effect.scoped, Effect.provide(protocol));

Effect.runPromise(program).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
