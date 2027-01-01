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

The token can change Workers, KV, R2, D1, Queues, Vectorize, the Secrets Store and Workers routes, and it can read usage and logs. If it is for the account that runs Farstep, the [cost on the Usage page](/deploy/usage/#see-the-cost-in-farstep) uses it too. If a project needs more, such as Containers, add the permission to the token on Cloudflare.

## Turn on deploys for a project

Ask in the project chat, such as "put this project live". You get a card, and **Allow** turns deploys on. The project can now use the account that is connected already: you do not need a new token. This works for code stored in Farstep and for code on [GitHub](/connect/github/). Agents cannot connect an account.

By default, each merge to the default branch runs the checks and then deploys. To choose other events, or to deploy only when you say so, ask for it: an agent then writes the [actions](/agents/checks/) of the repository.

The project chat tells you the live address after a deploy, and what went wrong when one fails. To see each step in the browser, open **Project settings > General** and press **Checks** beside the repository. To stop deploys of the project, press **Turn off** under **Deploys** on the same page.

## What a deploy runs

- If the repository has [`.farstep/ci.ts`](/agents/checks/), its actions.
- If not, the `deploy` script in `package.json`.
- If there is no such script, Wrangler, when there is a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file, or `cf` when there is a `cloudflare.config.ts`

If the repository has none of these, ask in the project chat. An agent then prepares the repository in a thread and makes a change that you can review.

With no `.farstep/ci.ts` file, the checks run first. If one fails, the deploy does not start.

## Production Worker secrets

1. Connect Cloudflare and turn on deploys for the project. In a shared project, the person who shared it or an admin manages production secrets.
2. Open **Project settings > Environment > Production Worker secrets**. Choose **Add a production secret**. Select the repository, enter the exact deployed Worker name (including any Alchemy stage or suffix), and name the binding, for example `MAIL_API_KEY`. Paste the value only in **Value** and save. Do not use chat, Variables or Network secrets.
3. Read `env.MAIL_API_KEY` in the Worker’s `fetch` handler. With Alchemy, leave the value out of the stack and state. Use your usual Alchemy deploy command in a `deploy: true` step. Farstep adds a Cloudflare `secret_text` binding when Alchemy or Wrangler uploads the script or a version. A binding of the same name in the upload is replaced. A deploy that skips the upload does not apply the change.
4. **Replace** changes the next upload. **Remove** stops Farstep from adding the value. Delete the binding in Cloudflare too, and revoke the old key at its source. Older Worker versions can still have it.

Unlike GitHub Actions secrets, these are not available to shell commands, even in a deploy. Farstep encrypts values and lists names only. They are tied to the project, repository, default branch, Cloudflare account and Worker. If the target changes, set the secret again. There are two scopes: production and separate [preview test keys](#previews), not arbitrary named environments or GitHub approval rules.

Trust everyone who can change the live Worker or merge to the default branch. Worker code can read and disclose a binding, including in logs. Projects using one Cloudflare account share its deploy permissions: use distinct Worker names and separate accounts for mutually untrusted deployments.

## Previews

When deploys are on, each open change also runs at an address of its own before you merge it. Press **Open** next to **Preview** on the change's card. Agents open it too, to prove that the change works. This works for changes in Farstep, and for GitHub pull requests from the same repository.

- A preview uses the same deploy as production, so there is nothing to set up. A repository with no `.farstep/ci.ts` needs a Wrangler file or `cloudflare.config.ts`.
- It has its own empty storage, Durable Objects and Vectorize indexes. It never gets the data, the secrets or the domain of production.
- The card shows which commit the preview runs. When the change has a newer commit, the card says that the preview is out of date.
- Alchemy can keep its state in Cloudflare with `Cloudflare.state()`. Add `--yes` to the deploy command, so that it can make the state store. Each preview gets a state store of its own.
- Vectorize and the Secrets Store need the permissions **Vectorize: Edit** and **Secrets Store: Edit**. If you made your token before December 29, 2026, add them to the token on Cloudflare.
- It goes away when you merge or close the change.
- Everyone who has the address can open it. The address is hard to guess, but it has no sign-in.
- Containers do not work in a preview. A binding that cannot be kept apart, such as Hyperdrive, is left out. An address that your build writes into the files of a web app is still the one of production.

If your app needs a key, add a test key in **Project settings > Environment** in the browser. It is there while deploys are on. Choose **One test key** to give all previews the same key. Choose **OpenRouter, with a limit** to give each preview a key of its own that can spend only a few dollars. For that, paste a management key from OpenRouter.

To add test data, look for the variable `FARSTEP_PREVIEW`. It is `true` in the deploy command and in the Worker of a preview, and it does not exist in production.

## Production deploys

Agents read the logs of production deploys, so you do not have to paste them. When the cause of a failed deploy is gone, such as a missing permission of the token, write "deploy it again", or let the agent ask you with a card.

Agents can also open your live site, at its workers.dev address or its custom domain. They can only look: requests that change something are refused, unless you add the host under [Network access](/agents/environments/#network-access) or the access is **Full**.

## Errors and CPU time of the deployed app

Agents can read the errors of a preview and of production, with the commit that had them, and the CPU time of each Worker. Production keeps them only if its Wrangler file turns on `observability`. A Cloudflare token from before this feature cannot read logs: make a new one in **Settings > Tools > Cloudflare**. If the installer made the token, the next `npx farstep update` makes the new one.

## Who can use the token

Farstep keeps the token in a Worker of its own, and the rest of Farstep cannot read it. Agents never get it. The proxy adds it only to a deploy step, and only in projects where deploys are on. Everyone on your Farstep can turn on deploys in their own projects, and their deploy steps can do what the token allows. Deploys use the default branch, so anyone who can merge to it can change what goes live. The preview of a change can only touch its own Worker and storage.

A deploy step cannot use the token to change Farstep itself. Farstep refuses requests for its own Workers, storage and domain. If you give the token more permissions than the link fills in, Farstep does not guard those.

To stop all deploys, press **Disconnect**. Then delete the token on Cloudflare. If the installer set up the account, set `FARSTEP_DEPLOYS=off` in the `.env` file of your copy, run `npx farstep` again, and delete the token on Cloudflare.
