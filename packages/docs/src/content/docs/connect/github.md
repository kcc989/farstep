---
title: GitHub
description: Connect GitHub so that agents can clone, push and open pull requests.
---

Your deployment makes a GitHub App of its own. No key passes through anyone else, and no token enters a container.

You must be an [admin](/deploy/people/) of the deployment. If you want [your own domain](/deploy/domain/), set it up first, because the App stores the address.

## Connect

1. Open **Settings > Tools > GitHub**.
2. Choose your account or an organization, then press **Create on GitHub** and **Continue on GitHub**. App names are unique on all of GitHub, so keep the suggested name or choose your own.
3. On GitHub, press **Create GitHub App**.
4. Choose the repositories that agents may use, and press **Install**.

GitHub sends you back, and the installation shows in Settings.

GitHub installs the App only on the account that made it. To use an organization's repositories, make the App in that organization.

## Add repositories to a project

Choose repositories in the New project window, the **Context** tab or **Project settings**. To find one that is not in the list, type `owner/name` or paste its address. Agents can read any public repository, but they can push only where the App is installed.

To let the App use more repositories, press **Change access** in the same list.

## What agents can do

Agents use git and the `gh` command as usual. Farstep adds a token that lasts one hour after each request leaves the container. To limit agents, set **Read GitHub** and **Change GitHub** in [Agent controls](/agents/controls/).

The token reaches only the repositories of the agent's project. To let an agent work on another one, add it to the project.

A push that changes a GitHub Actions workflow waits for you, because a workflow can use the repository's secrets before you merge it. The agent asks in its thread, and your yes is good for that one commit.

:::note
Every person on your deployment can use the repositories that the App is installed on. Install it only on repositories that everyone may use.
:::

To run failed GitHub Actions jobs again, the App needs the **Actions: write** permission. New Apps have it. If your App is older, open the App's settings on GitHub, change the permission, and accept it for each installation.

## Use a personal token instead

Without the App, add a [network secret](/agents/environments/#network-secrets) with the name `GITHUB_TOKEN` to a project's environment. The **Add a GitHub token** button on that page fills in the rest.
