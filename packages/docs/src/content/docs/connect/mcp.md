---
title: MCP connections
description: Give a project's agents tools from any MCP server, such as Sentry or your own.
---

An MCP connection gives agents the tools of another service. It belongs to one project, and every thread in the project can use it.

## Add a connection

1. Open **Project settings > MCP connections** and press **Add connection**.
2. Give it a short lowercase name, and paste the server's `https` address.
3. Under **Access**, choose how to sign in:
   - **Sign in with the browser, or none**: for most servers.
   - **Token**: paste the server's token.
   - **Sign in with my own OAuth app**: for a provider that lets no new apps register. Give the provider the redirect address that the form shows.
   - **App credentials, no person**: the app signs in as itself, with a client ID and secret.
4. If the connection asks you to sign in, press **Open sign-in page**, approve it, then press **I signed in**.

Farstep checks the connection and lists its tools. The token stays on the server. Agents reach the service through a gateway, which adds the token.

If a sign-in ends, threads skip those tools and continue without them. The connection shows **Sign in again**.

The names `memory`, `files`, `cards`, `artifacts`, `project`, `farstep` and `linear` belong to Farstep's own servers.

## Choose what agents may call

In [Agent controls](/agents/controls/), turn a connection off, or set one tool to **Allow**, **Ask** or **Off**.

## Use it in a chat

- Type `/` to run a prompt that the server offers.
- Type `@` to attach one of its resources.
- Some tools show an app in the conversation, with controls you can use. These work on the web and in the Mac app.
- A server can ask you a question. The form shows in the thread, and the agent gets the result after you answer.
- A server can offer skills. You approve each skill once per chat before an agent can load it.

## Many tools at once

You can connect many servers. When their tool descriptions get long, agents search for the tools they need and do not load all of them.

An agent can also write a small program that calls tools many times, for example to read 50 issues and count them by label. Only the result goes into the conversation. To turn this off, use **Run small programs** in Agent controls.

## Start a thread on an event

Some servers can send events. Under **Events** on the same page, choose an event and say what the thread should do. Farstep starts a thread each time it happens.
