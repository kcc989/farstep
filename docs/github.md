# GitHub integration

Agents reach GitHub through a GitHub App that each deployment makes for itself.
Nothing is hard-coded: a self-hosted Farstep makes its own App.

## Set up

1. Settings > Integrations > GitHub. Enter an App name (GitHub names are global, so
   pick another if it is taken), choose your account or an organization, press
   **Create on GitHub**, then **Continue on GitHub**.
2. On GitHub, press **Create GitHub App**. GitHub sends you back; Farstep saves the
   App's key and opens the install page.
3. Pick the account and the repositories agents may use, press **Install**. GitHub
   sends you back again and the installation shows in Settings.

The Api paths `/github/*` stay open behind Cloudflare Access (the manifest flow's
single-use state and the webhook signature are the checks).

## How it works

- The App's private key, webhook secret and client secret are sealed in the Owner
  Durable Object. The Api mints installation tokens (1 hour) and caches them per isolate.
- Containers never hold a token. `gh` gets the placeholder `GH_TOKEN=farstep-egress`;
  Egress replaces the Authorization header on github.com, api.github.com and
  uploads.github.com with the installation token for the repository owner in the
  path (else the project's first repository's owner).
- Without an installation for that owner, an environment `GITHUB_TOKEN` secret
  (a personal token) still works as before.
- Agent controls: **Read GitHub** (`github`) off sends requests without a token;
  **Change GitHub** (`github_write`) not allowed refuses pushes, REST writes and
  GraphQL mutations with a 403. Without a rule, plan mode reads only and ask modes
  refuse writes (the proxy cannot wait for an answer). The thread's own steps
  (clone, WIP push, open and merge its PR) carry a per-thread system key and pass.
- Webhooks: installation events refresh the installation list. Other events are
  accepted and counted for now (issue and PR mentions to threads come later).
