---
title: Linear
description: Let agents work on Linear issues, and start threads from Linear.
---

After you connect Linear, agents can read and change issues, and people can start a thread from Linear itself.

You must be an [admin](/deploy/people/) of the deployment and of the Linear workspace.

## Connect

1. In Farstep, open **Settings > Tools > Linear**. It shows a callback URL and a webhook URL.
2. In Linear, open **Settings > API > OAuth applications** and make a new application. Give it the name that people will mention, such as Farstep, and paste the callback URL.
3. Turn on **Webhooks** and paste the webhook URL. Select **Agent session events** and **App events**.
4. Copy the client ID, the client secret and the webhook signing secret to Farstep. Press **Save app**.
5. Press **Connect Linear**, then **Continue in Linear**, and approve the app.
6. Choose the project where your Linear requests start threads. If you do not choose, Farstep uses your first project.

The signing secret is optional, but without it nothing starts from Linear.

## Start a thread from Linear

Mention the app in a comment, or delegate an issue to it. A thread starts with the issue as its context. Its questions and its report go back to Linear, and your replies there go to the same thread.

The thread starts in a project of the person who asked. Farstep finds that person by their email address, so use the same one in Linear and in Farstep. Each person chooses their own project in **Settings > Tools > Linear**. A request from someone who is not on this Farstep starts in the project of the person who claimed the deployment.

## What agents can do

Agents act as the app, not as you. To limit them, set **Read Linear** and **Change Linear** in [Agent controls](/agents/controls/).

Linear works in the projects of every person on this Farstep, shared projects included. All agents act as the same app and see what it sees in Linear.
