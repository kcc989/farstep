---
title: Backups
description: Make a backup of your deployment, go back to it, or move to another deployment.
---

A backup is one encrypted file with everything in your deployment: chats, projects, files, memory, code stored in Farstep, settings, sign-ins and people. Only the person who set Farstep up can make, download and restore backups.

## Make a backup

1. Open **Settings > General > Backups** and press **Back up now**. You and the agents can go on with your work.
2. Under **Save your recovery key**, press **Show**. Keep the key in a password manager.
3. Press **Download** to keep a copy outside your Cloudflare account.

**Back up every day** makes one each day and keeps the newest 7. Backups that you make yourself stay until you remove them. They use R2 storage in your Cloudflare account.

:::caution
A backup opens only with its recovery key. Nobody can get a lost key back for you. A person who has the file and the key has all your sign-ins and secrets, so keep them in different places.
:::

## Go back to a backup

1. Press **Restore** beside the backup in the web app. The Mac app opens it in your browser.
2. Read what is replaced, and press **Restore**.

Farstep first makes a backup of what is there now, so you can go back. Then it closes for everyone until the restore ends, which can take some minutes. The page opens again by itself.

After it:

- Everything is as it was at the time of the backup. What came after that is gone, and people that you removed since then are back.
- Agents do not go on by themselves. Send a message to continue. The chat names each message that waited.
- Work in a workspace that no agent pushed is lost. Code on GitHub or another Git host does not change.
- Devices that are signed in stay signed in.

If a restore stops halfway, the page offers **Try again** and **Put back what was here**.

## Move to another deployment

1. Download a backup, and copy the recovery key.
2. [Deploy](/start/deploy/) the other Farstep, of the same or a newer version, and open its claim link.
3. There, open **Settings > General > Backups**, press **Choose a file**, and give the file and the key.

Then do these steps by hand, because they belong to the old address or account:

- Sign in with the device that you restored on, and add your passkey again. A passkey works only for one web address.
- Turn on the automations that you want. They are off, so that the two deployments do not do the same work.
- Connect Cloudflare again for deploys and for the cost.
- Set the webhook address of your GitHub App and your Linear app to the new deployment.
- Connect an MCP server or a model provider again if it asks you to.
