---
title: Deployment settings
description: Every setting you can give a deployment, and where to put it.
---

From your machine, settings are in `~/.farstep/copies/<name>/.env`, which `npx farstep` writes. Edit the file, then run `npx farstep update`. In a fork, they are secrets and variables of the environment `prod`. A change needs a new deploy.

| Setting                 | Kind     | What it does                                                                                                                                         |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Secret   | The [token](/start/deploy/#api-token-permissions) for the deploy. Not needed with the browser sign-in.                                               |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | The account to deploy to. Not needed when the token reaches one account.                                                                             |
| `FARSTEP_CLAIM_CODE`    | Secret   | The code that claims a new deployment                                                                                                                |
| `FARSTEP_DOMAIN`        | Variable | [Your own hostname](/deploy/domain/) for the app                                                                                                     |
| `FARSTEP_API_DOMAIN`    | Variable | Your own hostname for the server                                                                                                                     |
| `FARSTEP_ACCESS`        | Variable | `on` turns on [Cloudflare Access](/deploy/access/)                                                                                                   |
| `FARSTEP_ACCESS_EMAIL`  | Variable | Email addresses that Access lets in, with commas between them                                                                                        |
| `FARSTEP_EMAIL_FROM`    | Variable | The sender of sign-in and invite emails, such as `Farstep <signin@example.com>`. Set up the domain in Cloudflare Email Service first.                |
| `FARSTEP_COST`          | Variable | `on` makes the token that lets Farstep [show its cost](/deploy/usage/#see-the-cost-in-farstep). `off` makes none.                                    |
| `FARSTEP_DEPLOYS`       | Variable | `on` makes the token that lets projects [deploy to this account](/connect/cloudflare/). `off` makes none.                                            |
| `FARSTEP_RECENT_OVER`   | Variable | The size of the recent turns, in tokens, above which a project chat saves its oldest decisions to memory and cuts those turns. The default is 60000. |
| `FARSTEP_RECENT_KEEP`   | Variable | How many tokens of recent turns stay after that. The default is 25000.                                                                               |
| `FARSTEP_NAME`          | Variable | The start of every Cloudflare resource name. The default is `Farstep`.                                                                               |

:::caution
Set `FARSTEP_NAME` before the first deploy, and never change it. A new name makes a new, empty deployment beside the old one.
:::

For the check after each deploy, a fork can also use:

| Setting                          | Kind     | What it does                                                                |
| -------------------------------- | -------- | --------------------------------------------------------------------------- |
| `FARSTEP_TOKEN`                  | Secret   | A device token. It turns on the [check](/deploy/update/#check-each-deploy). |
| `FARSTEP_ACCESS_CLIENT_ID`       | Secret   | A service token's client ID, if you use Access                              |
| `FARSTEP_ACCESS_CLIENT_SECRET`   | Secret   | The service token's client secret                                           |
| `FARSTEP_DEPLOY_CHECK`           | Variable | `off` skips the check                                                       |
| `FARSTEP_DEPLOY_CHECK_PROVIDERS` | Variable | The providers to check, such as `openrouter-key,codex-subscription`         |

## Setup options

| Option           | What it does                                             |
| ---------------- | -------------------------------------------------------- |
| `--stage <name>` | Deploys under another stage name. The default is `prod`. |
| `--yes`          | Asks nothing, and reads `.env` and the environment       |
| `--check`        | Runs every check and saves `.env`, but does not deploy   |
