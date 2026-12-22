---
title: MCP connections
description: Give a project's agents tools from any MCP server, such as Sentry or your own.
---

An MCP connection gives agents the tools of another service. It belongs to one project, and every thread in the project can use it.

## Add a connection

1. Open **Project settings > MCP connections** and press **Add connection**.
2. Give it a short lowercase name, and paste the server's `https` address.
3. If the server needs a token, paste it. If it uses OAuth, or needs no sign-in, leave the token empty.
4. For OAuth, press **Open sign-in page**, approve it, then press **I signed in**.

Farstep checks the connection and lists its tools. The token stays on the server. Agents reach the service through a gateway, which adds the token.

If a sign-in ends, threads skip those tools and continue without them. The connection shows **Sign in again**.

The names `memory`, `files`, `cards`, `artifacts`, `farstep` and `linear` belong to Farstep's own servers. MCP connections do not work with Antigravity.

## Choose what agents may call

In [Agent controls](/agents/controls/), turn a connection off, or set one tool to **Allow**, **Ask** or **Off**.

## Use it in a chat

- Type `/` to run a prompt that the server offers.
- Type `@` to attach one of its resources.
- Some tools show an app in the conversation, with controls you can use. These work on the web and in the Mac app.
- A server can ask you a question. The form shows in the thread.

## Many tools at once

You can connect many servers. When their tool descriptions get long, agents search for the tools they need and do not load all of them.

An agent can also write a small program that calls tools many times, for example to read 50 issues and count them by label. Only the result goes into the conversation. To turn this off, use **Run small programs** in Agent controls.

## Start a thread on an event

Some servers can send events. Under **Events** on the same page, choose an event and say what the thread should do. Farstep starts a thread each time it happens.
