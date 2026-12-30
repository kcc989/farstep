# GitHub integration

Agents reach GitHub through a GitHub App that each deployment makes for itself.
Nothing is hard-coded: a self-hosted Farstep makes its own App.

## Set up

1. Settings > Tools > GitHub. Keep the suggested App name or enter your own
   (GitHub names are global, so the suggestion has a random suffix), choose your account or an organization, press
   **Create on GitHub**, then **Continue on GitHub**.
2. On GitHub, press **Create GitHub App**. GitHub sends you back; Farstep saves the
   App's key and opens the install page.
3. Pick the account and the repositories agents may use, press **Install**. GitHub
   sends you back again and the installation shows in Settings.

The Api paths `/github/*` stay open behind Cloudflare Access (the manifest flow's
single-use state and the webhook signature are the checks).

The App's homepage on GitHub is your deployment's web address. Its webhook,
callback and setup URLs name the Api's address when the App was made. After a
move to a new domain (`FARSTEP_API_DOMAIN`), Settings shows a notice; press
**Refresh** and Farstep points the App's webhook at the new address
(`PATCH /app/hook/config`). The callback and setup URLs are only used while
making and installing the App; change them in the App's settings on GitHub
if you install it again.

## Choose repositories

New project, a project's Context panel and Project settings share one picker. It
lists every repository the App may use, the last pushed first. Threads branch from the
repository's default branch on GitHub, and their pull requests go to it. Type `owner/name` or paste a GitHub
address to find one that is not in the list, such as a public repository.

- With no App yet, the picker shows **Connect GitHub** to an admin: the same steps as
  above, and the list fills in when they are done.
- **Change access** opens the installation on GitHub, where you choose which
  repositories the App may use.
- The App is private to the account that made it, so GitHub installs it on that account
  only. To use an organization's repositories, make the App in the organization.

## Other Git hosts

GitHub Enterprise Server and GitLab have no App. An admin gives each host an access token
(Settings > Tools > Other Git hosts); the Owner object keeps it sealed under `git-hosts`.

- `Repository.server` names the host; without it a repository is on github.com.
- `lib/GitServers.ts` has one place for each kind of host: its API address, the
  Authorization header and `classify`, which decides if a request gets the token. It gets
  it only for the project's repositories and only for the parts that agents work on: the
  token of an admin could otherwise make new tokens.
- `lib/GitLabHost.ts` and `lib/GitHubHost.ts` are the two adapters behind `Host`
  (`lib/GitHost.ts`). A new kind of host is one more adapter and one more kind in `GitServers`.
- A change, a review and a pipeline name their repository by its slug, so a project cannot
  have the same slug on two hosts.
- Not there yet: webhooks (a thread asks for the state of its own changes), issues in the
  `issue_*` tools, Farstep's own pipelines and deploys, and a page for hosts in the Mac app.

## How it works

- The list comes from `GET /installation/repositories` for each installation (at most
  1000 repositories for each account; archived ones are left out). A lookup by name asks
  GitHub for that repository, and whether the App is installed on it.

- The App's private key, webhook secret and client secret are sealed in the Owner
  Durable Object. The Api mints installation tokens (1 hour) and caches them per isolate.
- The token for a project's threads reaches only the project's repositories. An agent that needs
  another repository needs it in the project. Public data of others stays readable.
- That token cannot change files in `.github/workflows`, because a workflow runs with the
  repository's secrets when it is pushed, before anyone merges it. When GitHub refuses such a push,
  auto mode reads the change, and the owner gets a card only when it sees a risk or is not sure
  ([auto-mode.md](auto-mode.md#pushes-that-change-workflows)). A yes of either one is good for that
  one commit: `Egress` then sends the push with a token that may change workflows. A merge by Farstep uses such a token too. The tokens
  of other Git hosts come from an admin and have the permissions that the admin gave.
- Containers never hold a token. `gh` gets the placeholder `GH_TOKEN=farstep-egress`;
  Egress replaces the Authorization header on github.com, api.github.com and
  uploads.github.com with the token for the repository owner in the
  path (else the project's first repository's owner).
- Without an installation for that owner, an environment `GITHUB_TOKEN` secret
  (a personal token) still works as before.
- Agent controls: **Read GitHub** (`github`) off sends requests without a token;
  **Change GitHub** (`github_write`) not allowed refuses pushes, REST writes and
  GraphQL mutations with a 403. Without a rule, both are
  allowed. An "ask" rule refuses writes (the proxy cannot wait for an answer). Farstep's own steps
  (clone, push the thread's branch, open and merge its PR) pass (see [merging.md](merging.md)).
- A comment that mentions the App starts work: see [below](#work-from-a-comment).
- Webhooks: installation events refresh the installation list. A merged pull
  request starts the `merge` actions of its repository when the project has deploys on
  (see [checks.md](checks.md)). A pull request that
  someone merges, closes or opens again on GitHub changes its thread: the thread reads the
  pull request from the host (`lookAtPulls`, `lib/PullNews.ts`). After a merge it is resolved.
  After a close without a merge its change is "Closed", nothing offers to merge it, and the
  agent reads that with its next message. New work then gets a new pull request.
- A deployment without the App, GitLab and GitHub Enterprise send no webhook. So the project
  also asks the hosts when someone looks at its threads, at most every 2 minutes, and a
  thread asks when it is opened, at most every minute.

## Work from a comment

`@the-app` in a comment on an issue, on a pull request, on a line of code or in the text of a review
is a message to an agent (`lib/GitHubMention.ts`). The name is the App's slug, which Settings shows.
A quote, code and a hidden comment do not count, and neither does an edit or a bot.

**Who may.** Anyone can comment on a public repository. So the Api asks GitHub if the writer has write
access, and compares the user's number too, because a login can change hands. No answer is a no. A
person without that access gets no reply at all, or anyone could make the App write comments.

An agent has the project's tools, connections and plan, which is more than write access to code gives.
So at first only the account that made the App may do it, in projects of the first space. The switch
in Project settings > General (`githubComments`) opens a project to everyone with write access. Shared
projects do not take part, as for Linear.

**Where it goes.** To the thread that made the pull request, or that an earlier comment on the same
issue started. Else a new thread starts, in the first project with the repository that lets the writer
in. Auto-fix leaves such a comment alone (`takeComment`). When the writer may not start work, auto-fix
of the thread still reads a team member's comment, as before.

**What the agent reads.** The comment is a request, with the source `github`: never a person's own
words, so it cannot allow a merge or a setting. The issue's title and text are a block of data.

**The answer.** An eyes reaction at once, and a comment when the thread stops (`replyToGithub`). It goes
out through the thread's Egress, so **Change GitHub** in Agent controls counts.

- In a private repository it is the agent's last message, but only when the owner wrote nothing in the
  thread after the comment (`saidIn`).
- In a public one it has only how it ended and the pull request's link. The agent writes an answer to a
  question itself, and knows that everybody can read it.
- What a card asks the owner never goes to GitHub.
- "Done." needs a report with the outcome `done`. When a person stopped the work, the answer says that.
- A comment is saved as waiting before its thread has it. So the end of an earlier turn answers it only
  when the thread got the message and it waits no more (`saidTo`).

Limits: 30 comments an hour for each person, and those of `countStart` for new threads.
GitLab and GitHub Enterprise send no webhook, so this is only for github.com.
