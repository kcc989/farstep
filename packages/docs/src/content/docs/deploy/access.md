---
title: Cloudflare Access
description: Put a Cloudflare sign-in in front of your whole deployment.
---

Farstep has its own sign-in. Cloudflare Access adds a second one in front of it, so people outside your list cannot open the sign-in page at all. It is optional.

## Turn it on

1. In the Cloudflare dashboard, turn on **Zero Trust**. The free plan is enough.
2. If you deploy with an API token, add the permission **Access: Apps and Policies / Edit**.
3. Set `FARSTEP_ACCESS=on` and deploy. In `npx farstep`, answer yes to the Access question. In a fork, add it as a repository variable.

Members of your Cloudflare account can sign in. To let other people in, list their email addresses in `FARSTEP_ACCESS_EMAIL`, with commas between them, and deploy again.

To turn it off, set `FARSTEP_ACCESS=off` and deploy.

## Sign in once

People pass Access first and then sign in to Farstep. On a new phone or laptop, press **Continue with Cloudflare** on the sign-in page. You need no other device and no token.

Farstep learns which Cloudflare login is yours when you use it on a device that is signed in, such as the Mac app or a browser. This works by itself when you are the only person on your Farstep, or when your Cloudflare login has the same email address as your Farstep account. Otherwise, turn on **Continue with Cloudflare** in **Settings > Account**. A device that uses a service token cannot do this.

Anyone who can use your Cloudflare login can sign in to Farstep as you. To stop that, turn it off in **Settings > Account**. It stays off until you turn it on again.

## Apps and the command line

- **Mac app**: open **Settings > Account > Connection details** and press **Sign in with browser**, or use a service token.
- **Desktop and mobile apps**: make a service token in **Zero Trust > Access > Service credentials**. Paste its client ID and secret in **Settings > Account > Connection details**.
- **Command line**: set `FARSTEP_ACCESS_CLIENT_ID` and `FARSTEP_ACCESS_CLIENT_SECRET`.

## What stays open

GitHub, Linear and MCP servers must reach a few addresses without a sign-in. Those addresses check their own signature or one-time code.

Links to shared chats work only for people who pass Access.
