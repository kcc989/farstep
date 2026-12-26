# Deploy check

After each deploy of stage prod, CI sends one real message per signed-in provider
and fails the run when a chat does not answer. It is `bun scripts/acceptance.ts smoke`,
through the same RPC contract as every client. Before the deploy, the same check runs on a server in
the CI job itself ([local-server.md](local-server.md)).

## What one check does

1. Makes a chat named `Deploy check (<provider>)` and sets its model to the provider's small default model.
2. Opens the chat's live stream (`WatchThread`), then sends `Reply with this exact text and nothing else: farstep-<random>`.
3. Passes when all of these are true:
   - The thread goes to Working (a turn was scheduled and ran).
   - A reply with the random text arrives on the open stream (entries come live, not on the next connection).
   - The thread goes back to Idle before the time limit (2 min for OpenRouter, Codex and an Anthropic API key; 6 min for the Claude and Antigravity subscriptions, which start a container).
4. Deletes the chat (`DeleteProject`), pass or fail.

All providers run at the same time. A credential that needs a new sign-in is listed
and not checked. With no credential signed in, the check still sends a message and
wants the turn to run and to end with the notice that asks for a credential.

The result is a table in the run's summary: provider, model, pass or fail, time to the
first step, time to the reply, and the notices the chat showed.

## Set it up

Add the secrets to the environment `prod` (Settings > Environments), and the variables to the
repository (Settings > Secrets and variables > Actions):

| Name                             | Kind     | Value                                                                |
| -------------------------------- | -------- | -------------------------------------------------------------------- |
| `FARSTEP_TOKEN`                  | secret   | The owner token of the deployment.                                   |
| `FARSTEP_ACCESS_CLIENT_ID`       | secret   | Only behind Cloudflare Access: a service token's client ID.          |
| `FARSTEP_ACCESS_CLIENT_SECRET`   | secret   | Only behind Cloudflare Access: the service token's client secret.    |
| `FARSTEP_DEPLOY_CHECK`           | variable | Optional. `off` skips the check.                                     |
| `FARSTEP_DEPLOY_CHECK_PROVIDERS` | variable | Optional. A comma list, such as `openrouter-key,codex-subscription`. |

Without `FARSTEP_TOKEN` the deploy runs as before and the run shows a notice that the
deployment was not checked.

Each check uses a few hundred tokens of each provider's plan. The check adds about
one minute to a deploy run when a container provider is signed in.

## Limits

- A Durable Object that is busy keeps its old code for up to 5 minutes after a deploy. The check's chats are new, so their threads run the new code; the owner and project objects can still be on the old code.
- The check does not start a worker thread or open a pull request. `bun scripts/acceptance.ts matrix <owner/repo>` does that, by hand.

## Run it by hand

```sh
FARSTEP_API=https://… FARSTEP_TOKEN=… bun scripts/acceptance.ts smoke
```

`FARSTEP_SMOKE_MODEL_CLAUDE`, `_CODEX`, `_ANTIGRAVITY`, `_OPENROUTER` and `_ANTHROPIC` set the model for one provider.

A [test deployment](test-deployments.md) (label `diag` on a pull request) runs the same check on its own
stage. With the `OPENROUTER_API_KEY` secret it stores that key first, so the check gets a real reply.
