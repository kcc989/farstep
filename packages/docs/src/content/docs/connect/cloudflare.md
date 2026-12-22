---
title: Cloudflare
description: Connect the Cloudflare account that your projects deploy to.
---

Farstep can put your projects live on Cloudflare. You connect an account one time, and all projects can use it. It can be the account that runs Farstep, or another one.

You must be an [admin](/deploy/people/) of the deployment.

## Connect

You can do this in the welcome flow, at **Choose where projects deploy**, or later:

1. Open **Settings > Integrations > Cloudflare**.
2. Press **Create a token on Cloudflare**. Cloudflare opens with the name and the permissions filled in.
3. Pick the account and create the token. Your role in the account must let you create account tokens.
4. Copy the token to Farstep and press **Connect**.

The token can change Workers, KV, R2, D1, Queues and Workers routes. If a project needs more, such as Containers, add the permission to the token on Cloudflare.

## Turn on deploys for a project

Open **Project settings > Deploys** and choose when it deploys:

| Choice                  | What happens                                                  |
| ----------------------- | ------------------------------------------------------------- |
| **Off**                 | The project does not use the account.                         |
| **When I press Deploy** | Nothing deploys until a person presses **Deploy**.            |
| **After each merge**    | Each merge to the default branch runs the checks and deploys. |

This works for code stored in Farstep and for code on [GitHub](/connect/github/).

The page shows the last deploy of each repository and its live address. Press **Logs** to see each step.

## What a deploy runs

- If the repository has [`.farstep/ci.ts`](/agents/checks/), its deploy steps.
- If not, the `deploy` script in `package.json`.
- If there is no such script, Wrangler, when there is a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file

The checks run first. If one fails, the deploy does not start.

## Who can use the token

Agents never get the token. The proxy adds it only to a deploy step, and only in projects where deploys are on. Everyone on your Farstep can turn on deploys in their own projects, and their deploy steps can do what the token allows. Deploys use the default branch, so anyone who can merge to it can change what goes live.

To stop all deploys, press **Disconnect**. Then delete the token on Cloudflare.
