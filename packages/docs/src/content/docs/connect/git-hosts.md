---
title: GitLab and GitHub Enterprise
description: Connect a Git host other than github.com with an access token.
---

Farstep works with GitLab.com, a GitLab of your own, and GitHub Enterprise Server. Farstep must be able to reach the host from the internet. For github.com, [connect GitHub](/connect/github/).

You must be an [admin](/deploy/people/) of the deployment.

## Connect

1. Open **Settings > Tools > Other Git hosts**.
2. Choose the kind of host and give its address, such as `gitlab.example.com`.
3. Press **Make a token** and make an access token on the host.
   - **GitLab**: the scope `api`. Use the token of a group or of a bot user if you can.
   - **GitHub Enterprise**: a fine-grained token for the repositories that agents may use, with write access to contents, pull requests, issues, workflows and actions, and read access to checks and commit statuses.
4. Paste the token and press **Connect**. Farstep checks it and stores it encrypted.

Pull requests, comments and merges carry the name of the token's user. To replace a token, connect the same address again.

:::note
Every person on your deployment can use the repositories that the token reaches.
:::

## Add repositories to a project

In the web app, the hosts' repositories are in the same list as those of GitHub. The Mac app can only add repositories from github.com. To find another one, type its full name, such as `group/subgroup/app`, or paste its address. A project can have repositories on more than one host, but not two with the same name.

## What agents can do

A thread pushes its branch and opens a pull request, or a merge request on GitLab. The checks, the review comments, **Auto-fix** and **Merge** work as they do on GitHub. **Read GitHub** and **Change GitHub** in [Agent controls](/agents/controls/) apply to these hosts too.

Agents never see the token. Farstep adds it only to requests for the repositories of their project, and never to the parts of the host that hold keys, secrets or access settings.

## What is different from GitHub

- On GitLab, the project's own settings decide between a merge commit and a straight line. The [merge method](/use/review/#merge) that you ask for in the project chat decides only if the commits are squashed.
- The checks run on your host. Farstep's own pipelines and deploys are for repositories on github.com or stored in Farstep.
- The list of open issues, and automations that start on an issue or a pull request that someone else opened, are for github.com. Agents can still work with the issues of your host.
