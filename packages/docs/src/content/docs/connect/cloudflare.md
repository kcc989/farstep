---
title: Cloudflare
description: Sign in to Cloudflare one time, for deploys and for the cost of Farstep.
---

Farstep can put your projects live on Cloudflare, and [show what it costs](/deploy/usage/#see-the-cost-in-farstep). You sign in to Cloudflare one time for both. Projects can deploy to the account that runs Farstep, or to another one.

You must be an [admin](/deploy/people/) of the deployment.

## Connect

You can do this in the welcome flow, at **Choose where projects deploy**, or later:

1. Open **Settings > Tools > Cloudflare**.
2. Press **Connect Cloudflare**, then **Continue on Cloudflare**.
3. Pick your accounts and approve. To see the cost, include the account that runs Farstep.
4. Cloudflare sends you to a page on `docs.farstep.dev`. It shows the address of the Farstep that gets the access. Check that it is the address your Farstep named, then press **Continue**.
5. If you picked more than one account, choose in Farstep which one projects deploy to.

Farstep asks to change Workers, KV, R2, D1, Queues and Workers routes, and to read usage. You can turn off what you do not want: without Workers there are no deploys, and without Account Analytics there is no cost. To change this later, press **Connect again**.

The connection acts as you. If you lose access to the account, deploys and the cost stop until another admin connects.

If a project needs more, such as Containers, use [a token of its own](/agents/checks/).

## Turn on deploys for a project

Open **Project settings > Deploys** and choose **On**. The project can now use the account. This works for code stored in Farstep and for code on [GitHub](/connect/github/).

By default, each merge to the default branch runs the checks and then deploys. To choose other events, or to deploy only when you press **Deploy**, write the [actions](/agents/checks/) of the repository.

The page shows the last deploy of each repository and its live address. Press **Logs** to see each step.

## What a deploy runs

- If the repository has [`.farstep/ci.ts`](/agents/checks/), its actions.
- If not, the `deploy` script in `package.json`.
- If there is no such script, Wrangler, when there is a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file

With no `.farstep/ci.ts` file, the checks run first. If one fails, the deploy does not start.

## Who can use the connection

Agents never get the token. The proxy adds it only to a deploy step, and only in projects where deploys are on. Everyone on your Farstep can turn on deploys in their own projects, and their deploy steps can do what the connection allows. Deploys use the default branch, so anyone who can merge to it can change what goes live.

To stop all deploys and the cost report, press **Disconnect**. This ends the access on Cloudflare too. If you connected with a pasted token in an older version, also delete that token on Cloudflare.
