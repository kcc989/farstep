---
title: People and sign-in
description: Invite people to your deployment, choose how they sign in, and know what they share.
---

Several people can use one deployment. Each person has a private space with their own projects, chats, memory, model sign-ins and settings. Nobody can open another person's space, admins included. To work together, [share a project](/use/sharing/).

## Roles

| Role       | Can do                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Admin**  | Use their own space, invite and remove people, set up sign-in, connect GitHub and Linear, and manage the [organization keys](/deploy/organization/) |
| **Member** | Use their own space, and share projects                                                                                                             |

The person who claims the deployment is the first admin.

## Invite someone

1. Open **Settings > Team** and press **Invite someone**.
2. Enter their email address and choose a role.
3. Send them the link. It works once, for 7 days.

The link signs them in and asks them to add a passkey. If someone loses their devices, press **Manage** beside their name, then **New sign-in link**.

If you use [Cloudflare Access](/deploy/access/), also add their email there.

## Ways to sign in

| Method               | To turn it on                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Passkey**          | Always on. Each person adds one in **Settings > Account**.                                                                                                            |
| **Cloudflare**       | With [Cloudflare Access](/deploy/access/) only. Press **Continue with Cloudflare** on the sign-in page.                                                               |
| **Email link**       | Set [`FARSTEP_EMAIL_FROM`](/reference/settings/) and deploy.                                                                                                          |
| **GitHub or Google** | Make an OAuth app with that provider. Paste its client ID and secret in **Settings > Team > Sign-in methods and addresses**, which shows the callback address to use. |
| **Device token**     | Make one in **Settings > Account > Signed in on**, for an app or the command line.                                                                                    |

Nobody can sign up by themselves. A person must have an invite, and GitHub and Google sign in only the people whose email address matches.

A passkey belongs to one web address. If you move to a new domain, each person needs to add a new one.

Set up a way to sign in that works on a new phone before you need it: a passkey that your phone also has, or one of the methods between it and the device token. A device token needs another device that is signed in.

## What people share

- The GitHub App, and the repositories it is installed on
- The Linear connection
- [Shared projects](/use/sharing/), for the people in them

Everything else is private to each person.

## Remove someone

Press **Remove** beside their name. This signs them out on every device at once, and stops the agents and automations in their own projects. Shared projects go on. Their data stays in storage, but a new invite to the same address starts with an empty space.
