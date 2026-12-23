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

The token can change Workers, KV, R2, D1, Queues and Workers routes, and it can read usage. If it is for the account that runs Farstep, the [cost on the Usage page](/deploy/usage/#see-the-cost-in-farstep) uses it too. If a project needs more, such as Containers, add the permission to the token on Cloudflare.

## Turn on deploys for a project

Open **Project settings > Deploys** and choose **On**. The project can now use the account. This works for code stored in Farstep and for code on [GitHub](/connect/github/).

By default, each merge to the default branch runs the checks and then deploys. To choose other events, or to deploy only when you press **Deploy**, write the [actions](/agents/checks/) of the repository.

The page shows the last deploy of each repository and its live address. Press **Logs** to see each step.

## What a deploy runs

- If the repository has [`.farstep/ci.ts`](/agents/checks/), its actions.
- If not, the `deploy` script in `package.json`.
- If there is no such script, Wrangler, when there is a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file

With no `.farstep/ci.ts` file, the checks run first. If one fails, the deploy does not start.

## Who can use the token

Farstep keeps the token in a Worker of its own, and the rest of Farstep cannot read it. Agents never get it. The proxy adds it only to a deploy step, and only in projects where deploys are on. Everyone on your Farstep can turn on deploys in their own projects, and their deploy steps can do what the token allows. Deploys use the default branch, so anyone who can merge to it can change what goes live.

A deploy step cannot use the token to change Farstep itself. Farstep refuses requests for its own Workers, storage and domain. If you give the token more permissions than the link fills in, Farstep does not guard those.

To stop all deploys, press **Disconnect**. Then delete the token on Cloudflare. If the installer set up the account, set `FARSTEP_DEPLOYS=off` in the `.env` file of your copy, run `npx farstep` again, and delete the token on Cloudflare.
