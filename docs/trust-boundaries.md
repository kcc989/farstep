# Trust boundaries

Each box is a component. The list under it is every secret it can read.
Anything not listed is not readable by that component.

```mermaid
flowchart LR
  subgraph Client["Clients (web, desktop, mobile, CLI)"]
    C["Effect UI / CLI<br/>reads: its device token"]
  end

  subgraph Edge["Cloudflare Workers runtime (trusted)"]
    W["Web Worker<br/>reads: nothing"]
    A["Api Worker<br/>reads: data key"]
    U["Users DO<br/>reads: hashes of device and outside agent tokens, OAuth client secrets, data key"]
    O["Owner DO<br/>reads: MCP tokens and refresh tokens, data key"]
    P["Project DO<br/>reads: network secrets, preview keys and production Worker bindings (encrypted at rest), data key"]
    T["Thread DO<br/>reads: the model credential of its turn, never a ChatGPT refresh token; MCP token on call (Mode A)"]
    K["Credential DO<br/>reads: credential + refresh token, data key"]
    V["Vault Worker<br/>reads: Cloudflare tokens, a key of its own"]
    E["Egress entrypoint<br/>reads: network secrets for listed hosts, on request"]
    Q["Programs Worker (agent-written code)<br/>reads: nothing"]
    M["McpGateway entrypoint<br/>reads: MCP token, on request"]
  end

  subgraph Box["Container (untrusted)"]
    X["Workspace + runner + vendor CLI<br/>reads: Mode B CLI subscription credential only"]
  end

  subgraph Ext["Outside"]
    G["GitHub"]
    L["Model providers"]
    S["MCP servers"]
  end

  C -- "RPC + device token" --> W --> A
  A --> P & T & K & U & O & V
  T -- "start, exec" --> X
  T -- "get access token" --> K
  T -- "program and tool results" --> Q
  X -- "all HTTP/HTTPS" --> E
  T -- "PR checks (GitHub API)" --> E
  X -- "mcp.farstep.internal" --> M
  E -- "adds secret" --> G & L
  M -- "adds token" --> S
  T -- "Mode A model call" --> L
  T -- "Mode A MCP call" --> S
```

A chat can also work in a folder on a person's Mac. Its commands run there, behind the sandbox of
macOS, and read no secret of Farstep: see [Folders on a Mac](mac-folders.md).

## Rules

1. A network secret never enters the container. `Egress` adds it after the request leaves
   the container, only for the hosts and paths of that secret (`goesTo` in `contract/src/Secrets.ts`), and
   checks protocol and host before it adds anything. A path with a coded slash counts as no match. Redirects return to the container without the secret.
2. Exception, Mode B only: the container that runs `claude` or `agy` gets that CLI's
   subscription credential, in the CLI process environment (Claude) or the CLI's own
   credential cache file (Antigravity). No other code in Farstep sends that credential
   anywhere.
3. A refresh token never leaves the `Credential` DO.
4. Credentials and secrets are encrypted at rest in DO storage with AES-GCM. The data key is
   a secret of the `Api` Worker. `Api` (with `Egress` and `McpGateway`), `Project`, `Owner`, `Users` and
   `Credential` use it, and `Backups`, which puts it in each backup. The Vault has a key of its own.
   A backup holds all sign-ins and secrets of the deployment, encrypted with the recovery key. Only the
   person who claimed the deployment can read that key, make a backup or restore one ([backups.md](backups.md)).
5. Each device has its own bearer token. The `Users` object stores only its SHA-256 hash.
6. Containers that run agents, checks or project code start with `enableInternet: false`, so DNS and non-HTTP traffic cannot carry
   data out. All threads of a project can start from one saved disk, the ready workspace. No agent runs in
   the container that makes it, which has no sign-in and pushes nothing (`Ready.ts`).
7. A program that the agent writes (code mode) runs in the `Programs` Worker, which has no
   secret, no network API for the program and no public URL. The `Thread` DO makes the
   program's tool calls, after the same gate as any other call.
8. Text and skills from an MCP server are not instructions from the owner. The prompt marks a
   server's own text as such, and a skill loads only after the owner approves it.
9. An artifact's page is untrusted code. It holds no token and has no network API. The
   `Project` DO makes its MCP calls: only tools the page declares, that the controls do not
   deny, and that the owner allowed for that page.
   A screen of an extension is the same, and a stranger wrote it. It can only ask for files, and the
   Api gives it those that the owner said yes to at the install, and one that the person opened with
   it ([extensions.md](extensions.md)).
10. A web page can come from anyone. The web fetch tool opens addresses that the agent did not write
    itself, and allowed hosts. Another address could carry data out, so [auto mode](auto-mode.md)
    checks it first: that is a model, and it can be wrong. A small model with no tools and no
    project data reads the page. A host that is open to this tool stays closed to commands and the
    browser.
11. The Cloudflare tokens are in the `Vault` Worker and nowhere else. It is a Worker of its own
    (`Vault.ts`, `vault/worker.ts`) with its own key, its own storage and no address. Only the
    Api is bound to it. The Api can ask for the status, the cost or a deploy step's request to be
    sent, and no answer has a token in it. So a fault in the rest of Farstep cannot read a token.
    One exception: a token that an admin pastes in the app passes through the Api one time.
12. The Vault adds the deploy token only to a request to `api.cloudflare.com` that `Egress` sends
    on from a deploy step, in a project that has deploys on. An agent's container and a check
    never get it. A deploy step runs the code of the default branch, so who can merge can use what
    the token allows. Each person on the deployment can turn deploys on in their own projects.
    The preview of a change runs code that nobody merged. So the Api marks its requests, and the
    Vault lets them pass `lib/PreviewGate.ts` first: they reach only names with the preview's own
    prefix, production's storage is replaced by empty storage, and all else is refused. The step
    cannot take the mark off. A preview gets the project's test keys, never a production secret.
    `Pipeline` issues a random generation for a project, repository and change, tied to one account.
    The Vault journals creation receipts separately for each generation (`PreviewResources.ts`).
    Neither an agent nor a deploy script supplies the journal or chooses a cleanup path. For a named
    Worker or Workflow, the gate checks absence before the first upload. Cleanup and direct step
    deletes require the recorded ID (creation time for buckets and indexes) and matching name.
    A prefix is not evidence. See [cleanup limits](checks.md#previews).
13. A deploy step cannot use the token against Farstep. The Vault refuses a request that names one
    of Farstep's own Workers or buckets, binds to one, takes over its domain, or changes the
    `alchemy-state-store` Worker, its two secrets, the workers.dev subdomain or API tokens
    (`lib/VaultGuard.ts`). It knows the resources that the token of the installer or of the link
    in the app can change. If a person adds other permissions to a pasted token, such as Access or
    DNS, the Vault does not guard those. Another Farstep in the same account is not guarded.
14. The token for the cost on the Usage page is a second one, with one permission, Account
    Analytics: Read. The Vault asks `api.cloudflare.com/client/v4/graphql` with it. Only admins
    see the answer or change the token.
    The deploy token also has Workers Observability: Edit, because Cloudflare wants it for a
    query of the logs. The Vault uses it for one question: the errors of Workers that the
    project's own pipelines deployed. The answer has no header, query string or visitor data.
15. The installer can make both tokens in the deployment's own account. It asks first, the default
    is no, and only a yes makes the sign-in ask for the permission to create tokens. It puts them
    on the Vault Worker as secrets, straight to Cloudflare: they are not in `.env` and not in
    Alchemy's state. A later deploy replaces a token whose permissions are not those of the code
    (`scripts/vault-tokens.ts`), also from GitHub Actions (`scripts/deploy-tokens.ts`), if the deploy's
    own token may make tokens. That right is as strong as the account, so it is not a default. An account that an admin connects in the app goes before the installer's.
16. What deploys Farstep itself stays with the person who runs the setup: the browser sign-in in
    an Alchemy profile in their home folder, or the API token they pasted, in the copy's `.env`.
    Who can read those files can change the account.
    An update from the app keeps no such access at first. An admin approves a sign-in on Cloudflare's
    page for each update. The Vault keeps it sealed, and gives it to a temporary container that runs only the
    setup of the new version from GitHub. At the end it deletes the container and revokes the access, also
    when the update failed. If an admin turns on "Stay signed in to Cloudflare", the Vault keeps a refresh
    token, sealed. The container never gets that, only an access that ends by itself. The temporary Worker's name is one that a deploy step
    cannot touch (rule 13). No tool of an agent starts an update.
17. A container cannot write under `.claude/` in the project's files, because hooks, plugins and
    settings there run in every thread. Agents change them only with `customize`
    ([agent-tools.md](agent-tools.md)), which needs a person's press or clear words for each change that later agents read or run.
18. A message in the person's name needs their eyes first. A button that an agent adds to the
    project chat waits for a yes, with its message in view, and `farstep.project.send` shows
    the text before each send. A message of an MCP App (`ui/message`) shows its text too, and
    goes through `SendMcpAppMessage`: the server puts the App's name on it, keeps its source
    as "app", and never reads it as a command. A tool call from an App's page follows the
    chat's controls, and "ask" puts the question in the chat. `change_merge` still follows the merge rule, whatever a
    message says.
19. An agent does not change the default branch of a repository by itself. `Egress` lets it write on
    a Git host only what a list allows, and only in the project's repositories, and a stored
    repository refuses the push. The key of a git step in the workspace cannot merge.
    A merge needs a person, the project's merge rule or a grant, and only a person changes the
    rule or gives a grant (see [merging](merging.md)).

20. In auto mode, a second model checks each call that is not plainly safe, against what the person
    asked for ([auto mode](auto-mode.md)). It can be wrong, so no rule above depends on it.
21. The web app loads no address that an agent or a repository wrote before the person presses
    it. So a picture in Markdown is a link (`components/Picture.ts`): each `Markdown.view` takes
    `pictureLinks()`.
22. Any program in a container can call the addresses that its agent can. So the controls of the
    chat are applied behind those addresses (`mcpBridge` in `Thread.ts`), and not only in the CLI. A reviewer
    runs the code of a change, so its container reaches only the few servers in `REVIEWER_SERVERS`.
23. A guard refuses a request that it cannot read as the host will read it: an address with codes
    in place of letters, a packed body, or settings with a key given twice.
24. A stored secret goes only to the hosts that it was written for. A new host needs the value again.
    A key that a person pastes in the chat goes to the environment with `GiveSecret`. It is in no message,
    log or answer, and `bun scripts/local-server.ts check` looks for it in all of them.
25. An agent outside Farstep has tokens of its own kind, which open only `/mcp`. It reaches the projects that
    a person picked, never as an admin, and none of its words count as the owner's yes
    ([outside-agents.md](outside-agents.md)).
26. A project's agent writes to another project only after the person's yes to that message or to that
    pair, and never from or to a shared project. The words of the other agent are not the owner's
    ([project-messages.md](project-messages.md)).
27. A side chat only reads: files under `/workspace`, the changes of the thread, and web search. It has
    no command, no write and no page to fetch, because an address can carry text out. An answer that the
    person sends to the main chat counts there as an agent's words, never as the person's yes
    ([architecture.md](architecture.md#side-chat)).

## Canary

`bun scripts/acceptance.ts probe` checks that a network secret is not in the container, with no
agent and no model sign-in.
It stores a random canary for `example.com`, starts a container, searches the process
environment and the disk for the canary, and calls `example.com` (listed) and `example.org`
(unlisted). It passes only if the canary is not found and `Egress` refuses `example.org`
with 403 and `x-farstep-denied`.

## Cloudflare Access

An outer gate in front of the app's own sign-in (see [people.md](people.md)), on for prod since 2026-12-20. With
`FARSTEP_ACCESS=on` (CI's default in the main repository; a fork has it off; the repo variable
`FARSTEP_ACCESS` changes it), Alchemy creates two Access applications:

- **`<name>`** (the deployment name, FARSTEP_NAME): Worker-level destinations for the Api and web Workers, so every
  URL they answer on (workers.dev and preview URLs) needs a sign-in. Policies:
  members of the Cloudflare account, plus the comma-separated emails in
  `FARSTEP_ACCESS_EMAIL` (allow); any service token of the account (non_identity). CORS preflights
  pass through.
- **`<name>` public callbacks**: hostname rules (they win over Worker rules)
  that bypass Access for `/mcp/callback`, `/mcp/client.json`, `/mcp/events/*`, `/github/*` and `/linear/*` (redirects and webhooks), `/hooks/*` (error
  reports; the key in the path is the check, and an agent gets the text as data), `/feedback/*` (its key is public: all it can do is add an item
  that a model with no tools reads, [feedback.md](feedback.md)), `/mcp`, `/oauth/*` but for the consent route and `/.well-known/*`
  (the OAuth and MCP server for [outside agents](outside-agents.md)) and the MCP Apps
  sandbox page on the Api host. Each checks its own secret or serves static HTML.

The browser reaches the Api through the web Worker at `/api` (a service
binding), so one Access cookie on the web origin covers both. The Mac app signs in
with the browser (Settings > Account > Connection details): it listens on a one-time
127.0.0.1 port and opens the web Worker's `/connect` page behind Access; after
the owner presses Connect, the page sends the Access JWT (from the
`Cf-Access-Jwt-Assertion` header) and the owner token to that port with the
app's state, and the app sends the JWT as `cf-access-token` until it expires.
The desktop and mobile apps (Settings > Account > Connection details), the Mac app
(`accessClientId` / `accessClientSecret` in its config, or the env vars) and
the CLI (`FARSTEP_ACCESS_CLIENT_ID` / `FARSTEP_ACCESS_CLIENT_SECRET`) send a
service token instead. Shared thread links are for people who pass Access while it
is on.

A saved sign-in (device token, Access JWT, service token) belongs to one server. The Mac app keeps
it by deployment: an address that a link, a web app or the person names gets it only when it has the
same origin or brought the same token (`renew` and `serve_at` in `native/mac/src/deployments.rs`).
The web app puts it aside when the person enters another server (`setApiUrl` in `client/Session.ts`).

## People

Each person's requests act only in their own space, or in the organization's space for a
shared project that they are in. The Api resolves the
device token to a person (the `Users` Durable Object), then puts that person's
space in the request's context. Every RPC handler runs behind one guard that
checks the project, thread and credential ids in the payload against those
spaces and answers "not found" otherwise; admin-only calls (`ADMIN_ONLY` in `Api.ts`:
people, sign-in methods, Git hosts, Linear, Cloudflare, updates and the
organization's limit) also need the admin role. Owner
objects are reached only through a stub that reads the space from that
context, and with no space it fails rather than fall back to the first one.
Internal calls (egress, MCP gateway, project files, upcalls) act in the space
of the project they come from.

Turning it on: Zero Trust enabled on the account, the deploy token given
**Access: Apps and Policies Edit**, a service token made in Zero Trust for the
apps, then the repo variable set and a deploy run. Test deployments stay without
Access (they don't set the variable).
