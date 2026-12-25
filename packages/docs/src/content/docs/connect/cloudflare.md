---
title: Cloudflare
description: Connect the Cloudflare account that your projects deploy to.
---

Farstep can put your projects live on Cloudflare. You connect an account one time, and all projects can use it. It can be the account that runs Farstep, or another one.

If you allowed deploys when you ran `npx farstep`, the account that runs Farstep is connected already. Go to [Turn on deploys for a project](#turn-on-deploys-for-a-project).

You must be an [admin](/deploy/people/) of the deployment.

## Connect

You can do this in the welcome flow, at **Choose where projects deploy**, or later:

1. Open **Settings > Tools > Cloudflare**.
2. Press **Create a token on Cloudflare**. Cloudflare opens with the name and the permissions filled in.
3. Pick the account and create the token. Your role in the account must let you create account tokens.
4. Copy the token to Farstep and press **Connect**.

The token can change Workers, KV, R2, D1, Queues and Workers routes, and it can read usage and logs. If it is for the account that runs Farstep, the [cost on the Usage page](/deploy/usage/#see-the-cost-in-farstep) uses it too. If a project needs more, such as Containers, add the permission to the token on Cloudflare.

## Turn on deploys for a project

Open **Project settings > Advanced > Deploys**, in the browser or the Mac app, and press **Use** with the name of your account. The project can now use the account that is connected already: you do not need a new token. If no account is connected, an admin can connect it on the same page. This works for code stored in Farstep and for code on [GitHub](/connect/github/).

An agent that needs a preview can also ask you to turn deploys on: it sends you a card in the chat. Agents cannot connect an account.

By default, each merge to the default branch runs the checks and then deploys. To choose other events, or to deploy only when you press **Deploy**, write the [actions](/agents/checks/) of the repository.

The page shows the last deploy of each repository and its live address. In the browser, press **Logs** to see each step. In the Mac app, press **Details** when a deploy failed.

## What a deploy runs

- If the repository has [`.farstep/ci.ts`](/agents/checks/), its actions.
- If not, the `deploy` script in `package.json`.
- If there is no such script, Wrangler, when there is a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file, or `cf` when there is a `cloudflare.config.ts`

If the repository has none of these, press **Set it up with an agent** on the Deploys page. An agent then prepares the repository in a thread and makes a change that you can review. When a deploy fails, **Correct it with an agent** does the same with the error.

With no `.farstep/ci.ts` file, the checks run first. If one fails, the deploy does not start.

## Previews

When deploys are on, each open change also runs at an address of its own before you merge it. Press **Open** next to **Preview** on the change's card. Agents open it too, to prove that the change works. This works for changes in Farstep, and for GitHub pull requests from the same repository.

- A preview uses the same deploy as production, so there is nothing to set up. A repository with no `.farstep/ci.ts` needs a Wrangler file or `cloudflare.config.ts`.
- It has its own empty storage. It never gets the data, the secrets or the domain of production.
- It goes away when you merge or close the change.
- Everyone who has the address can open it. The address is hard to guess, but it has no sign-in.
- Containers do not work in a preview. A binding that cannot be kept apart, such as Hyperdrive, is left out.

If your app needs a key, add a test key in **Project settings > Advanced > Deploys > Previews**. Choose **One test key** to give all previews the same key. Choose **OpenRouter, with a limit** to give each preview a key of its own that can spend only a few dollars. For that, paste a management key from OpenRouter.

To add test data, look for the variable `FARSTEP_PREVIEW`. It is `true` in the deploy command and in the Worker of a preview, and it does not exist in production.

## Errors of the deployed app

Agents can read the errors of a preview and of production, with the commit that had them. Production keeps them only if its Wrangler file turns on `observability`. A Cloudflare token from before this feature cannot read logs: make a new one in **Settings > Tools > Cloudflare**. If the installer made the token, the next `npx farstep update` makes the new one.

## Who can use the token

Farstep keeps the token in a Worker of its own, and the rest of Farstep cannot read it. Agents never get it. The proxy adds it only to a deploy step, and only in projects where deploys are on. Everyone on your Farstep can turn on deploys in their own projects, and their deploy steps can do what the token allows. Deploys use the default branch, so anyone who can merge to it can change what goes live. The preview of a change can only touch its own Worker and storage.

A deploy step cannot use the token to change Farstep itself. Farstep refuses requests for its own Workers, storage and domain. If you give the token more permissions than the link fills in, Farstep does not guard those.

To stop all deploys, press **Disconnect**. Then delete the token on Cloudflare. If the installer set up the account, set `FARSTEP_DEPLOYS=off` in the `.env` file of your copy, run `npx farstep` again, and delete the token on Cloudflare.
