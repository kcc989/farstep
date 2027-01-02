---
title: MCP connections
description: Give your agents tools from any MCP server, such as Sentry or your own.
---

An MCP connection gives agents the tools of another service. You own it: you connect a service and sign in once, and each of your projects can use it.

## Add a connection

1. Open **Plugins** in the sidebar, and press **Add connection**.
2. Give it a name, such as `Lore News`, and paste the server's `https` address. Use up to 40 letters (A–Z or a–z), digits, spaces or hyphens. Tools use hyphens in place of spaces, so `Lore News` and `lore-news` count as the same name.
3. Leave **Access** on **Detect automatically** and press **Add connection**. Farstep checks the server. If it needs OAuth, Farstep prepares a sign-in link. If it allows public access, the tools appear without sign-in.

   If the provider gives you credentials instead, choose one of these options before adding the connection:
   - **Token**: paste the server's token.
   - **Sign in with my own OAuth app**: for a provider that lets no new apps register. Give the provider the redirect address that the form shows.
   - **App credentials, no person**: the app signs in as itself, with a client ID and secret.

4. If asked, press **Open sign-in page** and approve access in the browser. Return to Farstep. The connection updates automatically. If you cancel or the link expires, press **Sign in** to try again.

Farstep checks the connection and lists its tools. The token stays on the server. Agents reach the service through a gateway, which adds the token.

If a sign-in ends, threads skip those tools and continue without them. The connection shows **Sign in again**.

The names `memory`, `files`, `cards`, `artifacts`, `project`, `farstep` and `linear` belong to Farstep's own servers.

## Choose what a project uses

Open **Project settings > Plugins**.

- **All of mine**: agents in the project use every connection you have, also ones you add later. New projects start this way.
- **Only what I choose**: the project gets a gateway. Turn on the connections it may use, and choose the tools of each one. Agents do not see the other tools, and Farstep refuses calls to them. A connection you add later starts off.

A **shared project** never gets all of your connections. Turn on single ones for it. Everyone in the project then acts with your sign-in. Only you can change your part, and it ends when you leave the project.

To make an agent ask before it uses a tool, set the tool to **Ask** in [Agent controls](/agents/controls/).

:::note
In older versions a connection belonged to one project. Those connections moved to you with their sign-ins, and each of those projects still uses only its own.
:::

## Use it in a chat

- Type `/` to run a prompt that the server offers.
- Type `@` to attach one of its resources.
- Some tools show an app in the conversation, with controls you can use. These work on the web and in the Mac app.
- When an app wants to send a message to the agent, Farstep shows you the text first. It goes only after you press **Send**, and the chat shows which app it is from.
- An app follows the same tool rules as the agent. If a tool asks first, the question shows in the chat. Allow it, then use the app again.
- A server can ask you a question. The form shows in the thread, and the agent gets the result after you answer.
- A server can offer skills. You approve each skill once per chat before an agent can load it.

## Many tools at once

You can connect many servers. When their tool descriptions get long, agents search for the tools they need and do not load all of them.

An agent can also write a small program that calls tools many times, for example to read 50 issues and count them by label. Only the result goes into the conversation. To turn this off, use **Run small programs** in Agent controls.

## Start a thread on an event

Some servers can send events, such as a new issue. Make an [automation](/use/automations/#events-of-a-connected-server) that starts when the server reports one.
