# The real server on your machine

```sh
bun scripts/local-server.ts          # start it, print the address and the token, stop with Ctrl+C
bun scripts/local-server.ts check    # start it, send a message, give a key, stop it
```

It needs no account, no key and no network, and it costs nothing. It starts in about 15 seconds. Each
start is a new, empty Farstep. A change of the code loads again by itself. The log of the server is
`test-results/local-server.log`.

`check` runs `scripts/acceptance.ts smoke`, the check that also follows a deploy
([deploy-check.md](deploy-check.md)). CI runs it for each pull request, and a deploy waits for it. The
unit tests never start the Workers and Durable Objects, so they also pass when no agent can answer.

Then it runs `acceptance.ts resolved`: a message to a resolved thread must open it and get an answer.

Then it runs `acceptance.ts fallback`. A second key says that its plan is used up. A thread on it must stop while
no sign-in is in the order, and go on with the first key when that one is.

Then it runs `acceptance.ts signed-out`. The provider refuses a key in a turn. After a new key on the same sign-in, the
turn must run again, once.

Then it runs `acceptance.ts workflow`: the project chat starts a workflow ([workflows.md](workflows.md)), a person
saves it and runs it again, and the chat gets both results.

Then it runs `acceptance.ts secret`. The model asks for a key, and the check gives it as the apps do. After
that it looks for the key in the chat, in the inbox and its history, in all that the model was sent (`MODEL-WAS-SENT` in the log), in
the rest of the log and in each file of the storage. It must be in none of them. It does the same with a key
that is typed as an answer, as an older app can.

Last, it runs `scripts/backup-check.ts`: a backup, and a restore over changed data ([backups.md](backups.md)).

CI runs these in two jobs beside each other, each with a server of its own: `check agents` has all but the
backup, and `check backup` has only that. The deploy waits for both.

## What is real

| Real                                                                     | Stand-in                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| All Workers and Durable Objects, in Cloudflare's runtime (`alchemy dev`) | The model: `scripts/stand-in-agents.js`, in the place of OpenRouter |
| Storage, buckets, the web app and the API                                | Docker: it says that there is no container                          |
| Farstep's own agent (`adapter/Pi.ts`) and the turn driver                | Cloudflare's API: `scripts/local-server/no-cloud.ts`                |
| Git, for memory and stored code                                          | Artifacts: `scripts/local-server/artifacts.ts`, on folders here     |

- **Nothing can reach a Cloudflare account.** Alchemy gets no token, no `.env` and none of your
  settings, and each of its requests that would leave the machine is refused. So the log has the error
  "The local server asks nothing of api.cloudflare.com" for the small models of Workers AI. That is as
  it should be.
- **The model** is put into the package `pi-ai` in `node_modules` and taken out at the end. It answers
  only requests with the key of the local server. When a run was killed, what is left there does
  nothing, and the next start or `bun install --force` removes it.
- **Artifacts** has no local version, so its client in `node_modules` is changed in the same way.

## Limits

- No workspaces: no commands, no Claude Code or Antigravity, no merges and no
  previews. A [test deployment](test-deployments.md) has them.
- One model is on offer, and it says "Stand-in", or the text that a message asks for with "Reply with this exact text and
  nothing else: …".
- `check` finds a server that is broken. It does not find a wrong detail: for that, put the decision
  in a small file with a test.
