---
title: Update or remove
description: Move your deployment to the newest version, or delete it.
---

## Update

**In the app:** when a new version is out, **Update Farstep** shows at the foot of the sidebar for admins. **Settings > General > Updates** says what is new.

1. Open **Settings > General** and press **Update**.
2. Press **Open Cloudflare**, compare the code and approve the sign-in. Pick the account that Farstep runs in.
3. Wait 3 to 15 minutes. You can close the app. Farstep can stop answering for a moment, and agents go on after it.

Farstep gives the access back to Cloudflare at the end. If an update fails, the app says whether something changed, and you can try again.

**To approve only one time,** turn on **Stay signed in to Cloudflare** in the same place. You approve the next update, and the ones after it start when you press **Update**. Farstep then keeps a sign-in that can change your Cloudflare account, and each admin can update without Cloudflare. Agents cannot read it. Cloudflare can ask you again later, for example when a new version needs one more permission. Turn it off to remove the sign-in.

The button works for a copy that you installed with `npx farstep` or `bun run setup`. If you do not see it, update one time from your machine.

**From your machine:**

```sh
npx farstep update
```

It uses the answers from the install. In a checkout of your own, run `git pull && bun install && bun run setup`.

**From a fork:** press **Sync fork** on GitHub. The push to `main` deploys the new version.

Your data stays. The [Mac app](/reference/apps/) updates itself when you quit it or leave your Mac. To do it at once, use the same **Update** button. It updates the deployment first, and then asks for a restart of the app.

## When the app and the deployment do not match

The Mac app and your deployment update at different times, and both go on working. If something needs the newer version, the foot of the sidebar says which one is older.

## Check each deploy

A fork can test each new version with a real message. Make a device token in **Settings > Account > Signed in on** and add it to the repository as the secret `FARSTEP_TOKEN`. CI then sends one short message through each provider you connected, and fails if a chat does not answer. This uses a few hundred tokens of each plan.

## Remove

:::danger
This deletes your deployment and all its data: chats, projects, files, memory and code stored in Farstep. You cannot undo it. Backups that are stored in it go too. First [download a backup](/deploy/backups/).
:::

```sh
npx farstep remove
```

It shows what it will delete and asks you to type the name of the copy. In a checkout of your own, run `bun alchemy destroy --stage prod`.

Things you made by hand stay until you delete them: the API token, service tokens, Zero Trust settings, and the GitHub and Linear apps.
