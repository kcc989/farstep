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

People pass Access first and then sign in to Farstep. To use one login for both, open **Settings > Account** and turn on **Continue with Cloudflare**. After that, the sign-in page has a button with that name on every phone and laptop where you pass Access.

It is for you only: each person turns it on for themselves. Anyone who can use your Cloudflare login can then sign in to Farstep as you.

## Apps and the command line

- **Mac app**: open **Settings > Account > Connection details** and press **Sign in with browser**, or use a service token.
- **Desktop and mobile apps**: make a service token in **Zero Trust > Access > Service credentials**. Paste its client ID and secret in **Settings > Account > Connection details**.
- **Command line**: set `FARSTEP_ACCESS_CLIENT_ID` and `FARSTEP_ACCESS_CLIENT_SECRET`.

## What stays open

GitHub, Linear and MCP servers must reach a few addresses without a sign-in. Those addresses check their own signature or one-time code.

Links to shared chats work only for people who pass Access.
