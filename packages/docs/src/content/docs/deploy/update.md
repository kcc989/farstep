---
title: Update or remove
description: Move your deployment to the newest version, or delete it.
---

## Update

**From your machine:**

```sh
npx farstep update
```

It uses the answers from the install. In a checkout of your own, run `git pull && bun install && bun run setup`.

**From a fork:** press **Sync fork** on GitHub. The push to `main` deploys the new version.

Your data stays. The [Mac app](/reference/apps/) updates itself.

## Check each deploy

A fork can test each new version with a real message. Make a device token in **Settings > Profile and sign-in > Devices** and add it to the repository as the secret `FARSTEP_TOKEN`. CI then sends one short message through each provider you connected, and fails if a chat does not answer. This uses a few hundred tokens of each plan.

## Remove

:::danger
This deletes your deployment and all its data: chats, projects, files, memory and code stored in Farstep. You cannot undo it. First clone the repositories you want to keep.
:::

```sh
npx farstep remove
```

It shows what it will delete and asks you to type the name of the copy. In a checkout of your own, run `bun alchemy destroy --stage prod`.

Things you made by hand stay until you delete them: the API token, service tokens, Zero Trust settings, and the GitHub and Linear apps.
