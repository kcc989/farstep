# Deploy your own copy

Anyone can run their own copy on their own Cloudflare account. Everything runs
in that account: five Workers, Durable Objects, two container images, R2 buckets,
two Artifacts namespaces and an AI Gateway. Nothing calls home, and no value in
this repository is tied to one owner.

There are two ways to deploy. Both end with the same claim link.

|     | Path                               | You need              |
| --- | ---------------------------------- | --------------------- |
| A   | `npx farstep` on your machine      | git, Node 20 or later |
| B   | Fork on GitHub, let Actions deploy | Only a browser        |

## Before you start

1. **A Cloudflare account on the Workers Paid plan** ($5 a month). Containers
   and Artifacts are not on the free plan. Usage above the plan's allowance
   is billed by Cloudflare: container time while a thread works, R2 storage,
   Durable Object requests. A light single-user setup stays near the base
   price. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
   [Containers pricing](https://developers.cloudflare.com/containers/pricing/) and
   [Artifacts pricing](https://developers.cloudflare.com/artifacts/platform/pricing/).
2. **R2 turned on** once in the dashboard (R2 > Get started). It has a free
   tier but asks for a payment method.
3. **A way to sign in.** Path A signs you in to Cloudflare in the browser, so
   you need nothing here. Path B (and anyone who prefers a token) needs an API
   token: open [API tokens](https://dash.cloudflare.com/profile/api-tokens) >
   Create Token > Create Custom Token, and give it these permissions on your
   account:

   | Permission                                                          | Why                                                   |
   | ------------------------------------------------------------------- | ----------------------------------------------------- |
   | Account / Workers Scripts / Edit                                    | The Api and Web Workers, Durable Objects, workers.dev |
   | Account / Containers / Edit                                         | The workspace image each thread runs in               |
   | Account / Workers R2 Storage / Edit                                 | Project files, setup cache, Mac app updates           |
   | Account / Artifacts / Edit                                          | Memory and stored code, kept as git repositories      |
   | Account / AI Gateway / Edit                                         | The gateway that logs model calls                     |
   | Account / Account Settings / Read                                   | Lets the deploy read the account                      |
   | Account / Account API Tokens / Edit                                 | Only if Farstep may show the cost or deploy           |
   | Account / Access: Apps and Policies / Edit                          | Only if you turn on Cloudflare Access                 |
   | Zone / Zone / Read, Zone / DNS / Edit, Zone / Workers Routes / Edit | Only for your own domain (that zone is enough)        |

   Keep the token private. It can change everything listed above.

4. **A name, if the account already has a Farstep.** Every resource name starts
   with the copy's name, so two copies with different names share nothing. See
   [Resource names](#resource-names).

## Path A: one command

```sh
npx farstep
```

It needs macOS or Linux, Node and git, not Docker, and gets Bun itself if yours is missing
or old. It asks for a name (default `farstep`), gets the code into
`~/.farstep/copies/<name>`, and runs `setup` there. Keep that folder: it holds
the copy's `.env`, and `update` and `remove` need it.

| Command              | What it does                                                        |
| -------------------- | ------------------------------------------------------------------- |
| `npx farstep`        | Installs a copy, or goes on with an install that stopped            |
| `npx farstep list`   | Lists the copies on this machine, with their accounts               |
| `npx farstep update` | Gets the newest version and deploys it. Asks nothing                |
| `npx farstep remove` | Shows what the copy has, asks you to type its name, then deletes it |

Options: `--name <name>`, `--ref <branch or tag>` (install), `--check` (run
every check, but do not deploy) and `--yes` (ask nothing; `remove` always asks).

### Update in the app

An admin can also update from the web app or the Mac app, on a phone too. **Settings > General >
Updates** says when a new version is out and what is new, and **Update Farstep** shows at the
foot of the sidebar. In the Mac app, the same place updates the app too: first the deployment, then a
restart of the app.

What is new comes from the files in `changelog/` that the running version does not have. Farstep reads
them from GitHub's archive of the two versions (`packages/server/src/lib/Changelog.ts`). A fork with no
changelog shows its commits.

A newer version with no new entry is not offered: it goes in with the next one that has something new.
For three hours after an update, the sidebar does not ask for the next one. Settings still has it.
**Restart** in the Mac app first looks for a newer build than the one it already has.

1. Press **Update**, then **Open Cloudflare**. Compare the code, and approve the sign-in there. It is
   the same sign-in as in the install, for the account that Farstep runs in.
2. Farstep starts a temporary container in your account, which gets the new version from GitHub and
   runs the same setup with your answers from the install. This takes 3 to 15 minutes.
3. The container and its Worker (`<name>-updater-<stage>-temp`) go away, and Farstep gives the access
   back to Cloudflare. Nothing that can change your account stays, unless you chose that it does.

**Stay signed in to Cloudflare**, in the same place, removes step 1 after the next update. It is off
at first. With it, the Vault Worker keeps the sign-in: sealed in its storage, never in an answer to
the apps or the agents, and never in the container, which gets only an access that ends by itself.
Know this before you turn it on:

- The sign-in can change the account that Farstep runs in, with all permissions in
  `packages/server/src/lib/cloudflare-scopes.json` that this copy uses.
- Each admin of this Farstep can then update it without an approval on Cloudflare. An update always
  installs the newest version of the repository that this copy came from.

You approve on Cloudflare again when the sign-in ended, or when a new version needs a permission that
it does not have. To remove it, turn the choice off: Farstep forgets it and tells Cloudflare to end it.

The images are built before anything changes, so an update that fails before that leaves the old
version as it was. The app says which of the two happened, and **Try again** starts from the beginning.

It works for a copy that `npx farstep` or `bun run setup` put there from an unchanged commit of GitHub, with
this version or a later one. A copy from GitHub Actions updates with **Sync fork**. The first update
to a version that has the button must still use `npx farstep update`.

After an update in the app, the copy on your machine is older than what runs. `npx farstep update` gets
the newest code first. `bun run setup` in a checkout stops when its code is older.

The object that keeps the update runs the old code until the apps stop asking it for a moment. So the
Vault Worker, which is the new one at once, says which version runs (`asRunning`).

The code: `packages/server/src/lib/Updates.ts` (the steps), `packages/server/src/builder/update.sh` and
`scripts/update/run.sh` (what runs in the container).

### Back up and restore

**Settings > General > Backups** makes a backup, by itself each day if you want, and restores it here or on
another copy. `npx farstep remove` also deletes the backups that are stored in the copy, so download one
first. How it works: [backups.md](backups.md).

To work in a checkout of your own instead (you need Bun 1.4.4 or later):

```sh
git clone https://github.com/kcc989/farstep && cd farstep
bun install
bun run setup
```

Both ways run the same setup. It stops, and changes nothing, when the account
already has a Farstep with that name that this folder did not deploy.

`setup` first asks two questions about your account: may Farstep show what it costs, and
may your projects deploy there. The default for both is no. Then it asks how to sign in. The default opens the Cloudflare sign-in
in your browser (Alchemy's OAuth login, the same device-code flow as
Cloudflare's own CLI). It asks only for what Farstep uses: Workers, containers,
R2, Artifacts, AI Gateway, Secrets Store (for the deploy's own state), DNS and
routes for your own domain, and Access. Only if you answered yes, it also asks to
create API tokens, and for what those tokens can hold (analytics for the cost; KV, D1,
Queues and Vectorize for deploys). The lists are in `packages/server/src/lib/cloudflare-scopes.json`. Approve it and pick
the account. The sign-in stays on your machine in an Alchemy profile
with the name of the copy, not in `.env`. Or paste an API token instead, which `setup` keeps in `.env`. Then `setup` creates a workers.dev subdomain if the account has none,
checks that R2 is on, asks once whether to set up your own domain or Cloudflare Access
now (both can come later), makes a claim
code, saves all of it in `.env` (git ignores it) and deploys. The first deploy
takes about 5 to 10 minutes. At the end it prints:

```
✓ Your Farstep is ready.

  Open this link to start. The device you open it on becomes the owner:

    https://<name>-web-prod-<id>.<subdomain>.workers.dev/#claim=<code>
```

A copy that already has an owner gets only its address there, for example after an
update. When `setup` cannot tell (Cloudflare Access is in front of it), it still
prints the link.

### How it builds without Docker

Agents work in a container image with git, Claude Code and Antigravity. Before
the deploy, `setup` starts one temporary container in your own Cloudflare
account, on Cloudflare's ready-made Debian image. That container builds the
workspace image, copies the image that pipelines run in, and saves both in your
account's private container registry as `<name>-workspace` and `<name>-sandbox`.
Then `setup` removes the temporary container and its Worker
(`<name>-image-builder-<stage>-temp`), also when the build fails or you press Ctrl+C.
The next runs use the saved images, and build again only when a new version
changes them. The code is `scripts/cloud-build.ts`.

Flags: `--stage <name>` (default `prod`), `--yes` (ask nothing, use `.env`
and the environment), `--check` (run every check and save `.env`, but do not
deploy), `--verbose` (show the whole log of the deploy, which else goes to `deploy.log`).

To update later: the button in the app, `npx farstep update`, or in your own checkout
`git pull && bun install && bun run setup`. Both reuse `.env`.

## Path B: fork and let GitHub Actions deploy

1. Fork [kcc989/farstep](https://github.com/kcc989/farstep/fork). In the fork, open Actions and turn workflows on.
2. Settings > Environments > New environment, with the name `prod`. Under **Deployment
   branches and tags**, choose **Selected branches and tags** and add `main`. Put the secrets
   there and not in the repository's own secrets: a workflow on any branch can read those, so an
   agent or a person who can push a branch could take the token. Add:
   - Secret `CLOUDFLARE_API_TOKEN`: the token from above.
   - Secret `FARSTEP_CLAIM_CODE`: any long random string, for example the
     output of `openssl rand -hex 12`. Keep it: you claim with it.

   Then Settings > Secrets and variables > Actions > Variables:
   - Variable `CLOUDFLARE_ACCOUNT_ID`, only if the token reaches several
     accounts: the ID of the one to use (dashboard > Workers & Pages, right
     column). Without it the deploy uses the token's one account.
   - Optional variable `FARSTEP_ACCESS=on` (see Cloudflare Access below).
   - Optional variables `FARSTEP_DOMAIN` and `FARSTEP_API_DOMAIN` (see Your own
     domain below).

3. Actions > CI > Run workflow on `main`. The run checks the code and deploys
   stage `prod`. Every later push to `main` deploys again, so "Sync fork"
   updates your copy.
4. The deploy log ends with the Web URL. Open `<Web URL>/#claim=<your code>`.

## First run: claim it

Open the claim link on the device you want as the first admin. It claims the
deployment, signs that device in and opens the app. Without
the link the app asks for the claim code. Nobody without the code can claim
it, so it does not matter who finds the workers.dev URL first.

A new deployment then opens the welcome flow (`/welcome`), which takes you to a
first answer in three steps:

1. Connect a model: sign in to at least one provider (Claude, ChatGPT,
   Antigravity or an OpenRouter key). This is the only step agents need.
2. Save your sign-in: your name and a passkey. Until there is a passkey, only
   the browser that opened the claim link can get in.
3. Start your first chat, from a suggested first message or your own.

GitHub and Linear, where projects deploy, and your preferences are beside the
steps, for when you have time. The flow reads what is set up from the
deployment, so another device shows the same progress. After you leave it, Home
shows a small card with what is next, until all is done or you close the card.

Then, in Settings > Account, add your email and a passkey, so you
can sign in on your other devices. To let others in, use Settings > Team:
each person gets their own space (see [people.md](people.md)).

## GitHub and Linear

Each deployment connects its own GitHub App and its own Linear app. Nothing is
shared with any other copy, and the keys stay in your Cloudflare account.

- **GitHub** (about 3 clicks, no keys to paste): Settings > Tools >
  GitHub > **Create on GitHub**. GitHub makes an App for your deployment from
  a manifest, then you install it on the repositories agents may use. App
  names are global on GitHub, so the suggested name has a random suffix;
  change it if you like. See [github.md](github.md).
- **Linear** (about 6 clicks): Linear has no manifest flow, so you make an
  OAuth app in Linear by hand. Settings > Tools > Linear shows the
  callback and webhook URLs to paste there; then paste the app's client ID and
  secrets back and press **Connect Linear**. See [linear.md](linear.md).

Both work on workers.dev, on your own domain and behind Cloudflare Access (the
deploy leaves `/github/*` and `/linear/*` on the Api open; the single-use
state and the webhook signatures guard them). The apps name the Api's
address, so set up your own domain first if you want one. If you move later:
in Settings > Tools, GitHub shows a notice and **Refresh** moves its
webhook; Linear shows the new URLs to paste in the Linear app's settings.

Without the GitHub App, a `GITHUB_TOKEN` secret (a personal token) in a
project environment still works.

## The Cloudflare account for projects

Farstep can put your projects live on Cloudflare. The setup asks if they may use the
account that runs Farstep, and if it may show the cost on the Usage page. For each yes it makes
a token and puts it on the `Vault` Worker, not in `.env`. Tokens that an older setup kept in
`.env` move there at the next `npx farstep update`. To change an answer, set `FARSTEP_COST` or
`FARSTEP_DEPLOYS` to `on` or `off` in `.env` and run the setup again. This works with the browser sign-in, or with
an API token that has Account API Tokens: Edit. If Cloudflare refuses, the setup goes on.

When a new version of Farstep needs a permission that the tokens lack, the next deploy makes new
ones and deletes the old ones. If your browser sign-in lacks the permission too, the setup opens
the browser for a new approval. The browser sign-in may only make tokens, so there the setup tells
you which one to delete. With GitHub Actions (path B), do this once:

1. Add **Account API Tokens: Edit** to the token in the secret `CLOUDFLARE_API_TOKEN` of the environment `prod`. An edit on
   Cloudflare does not change its value, so the secret stays the same.
2. Set the repository variables `FARSTEP_DEPLOYS` and `FARSTEP_COST` to `on` or `off`. Without
   them, the deploy leaves the tokens alone.

To get new tokens at any time, run Actions > CI > Run workflow with **Make new Cloudflare tokens**.
A token with Account API Tokens: Edit can make other tokens, so who can change the workflows on
`main` can get all that your account allows. A refusal is a warning in the run, and the
old token stays. A token that you pasted in the app stays the one for deploys until you press
**Disconnect**. Errors of deployed apps are read with the new one.

You can also connect an account in the app, this one or another. In the welcome flow, or in Settings > Tools >
Cloudflare, press **Create a token on Cloudflare**, pick the account, create the
token and paste it back. This token is not the one that deploys Farstep itself.
Then ask for deploys in the project chat of each project. See
[checks.md](checks.md).

## Optional

### Your own domain

Serve the app on your own hostname instead of workers.dev. The domain must
already be a zone in the same Cloudflare account (dashboard > Add a domain),
and the token needs the three Zone permissions from the table, for that zone.

| Setting              | What it does                                                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FARSTEP_DOMAIN`     | Where you open the app, such as `farstep.example.com`. The web app also serves the Api at `/api`, so the browser needs only this one.                                                               |
| `FARSTEP_API_DOMAIN` | Optional. The Api's own hostname, such as `api.farstep.example.com`. MCP sign-in callbacks, the MCP Apps sandbox and the desktop apps use it. Unset, the Api stays on workers.dev, which works too. |

`bun run setup` asks for both (leave blank to skip) and checks that the zone
exists. With Path B, set them as repo variables. Cloudflare creates the DNS
record and the certificate; a new certificate can take a few minutes. The
hostname must not have a DNS record already. The workers.dev URLs keep
working. To change the domain later, edit `.env` (or the variable) and run
`setup` again. Removing the variable leaves the domain attached; detach it in
the dashboard (Workers > the Worker > Settings > Domains & Routes).

### Resource names

Every Cloudflare resource starts with the stack name, `Farstep` by default
(`farstep-api-prod-…`, `farstep-memory`). `FARSTEP_NAME` changes it, and
`npx farstep` asks for it. Use another name to run a second copy in the same
account, for example to test a fresh install. Set it before the first deploy
only: a new name is a new deployment, with none of the old one's data.

### Cloudflare Access

Puts a Cloudflare sign-in in front of the Api and Web Workers, so only you reach the app
at all. Turn on Zero Trust (free) on the account, add Access: Apps and Policies
Edit to the token, then deploy with `FARSTEP_ACCESS=on` (answer yes in
`setup`, or set the repo variable). Account members can sign in, plus the
emails in `FARSTEP_ACCESS_EMAIL` (comma-separated; list everyone you invite). The desktop, mobile and Mac apps and the CLI
then need a service token (Zero Trust > Access > Service credentials), pasted
under Settings > Account > Connection details. See
[trust-boundaries.md](trust-boundaries.md).

### How much of the project chat each turn gets

Each turn of a project chat starts with the newest turns of that chat. Above `FARSTEP_RECENT_OVER`
tokens (60,000), Farstep saves the decisions of the oldest turns to memory and cuts those turns until
at most `FARSTEP_RECENT_KEEP` (25,000) stay. Set both and deploy. The second must be the smaller one,
else the defaults apply. See [architecture.md](architecture.md), "Context of the project chat".

### Email sign-in

Set `FARSTEP_EMAIL_FROM` (such as `Farstep <signin@example.com>`) to send
magic links and invite emails through Cloudflare Email Service. The domain
must be set up for sending there. See [people.md](people.md).

### The Mac app

The Mac app works with any deployment. On the web, open Settings > General > Mac app:

1. **Download** gets the latest signed, notarized build (macOS 13 or
   later). Move it to Applications.
2. **Open** opens a `farstep://connect` link that fills in your
   server and owner token (and the Access service token, if this browser has
   one saved). The app asks before it saves them.

The app updates itself from the same public feed. While it is open, it looks for a
new build every half hour. The build goes in when you quit the app, or when the
Mac has not been used for 15 minutes (the app opens again on the same chat).
**Settings > General > Updates** installs it at once.

## Remove it

```sh
npx farstep remove
```

In a checkout of your own, use `bun alchemy destroy --stage prod`. It lists what
it deletes and asks first.

This deletes what the deploy created, with all its data: the Workers,
Durable Objects, the container application, the buckets, the Artifacts
namespaces and the gateway. The two images in the container registry stay
(`<name>-workspace` and `<name>-sandbox`), and so do things you made by hand
(Zero Trust settings, service tokens, the API token). Delete those in the
dashboard.

## Why no "Deploy to Cloudflare" button

The button reads a Wrangler config file to know what to create. This project
has no Wrangler files: Alchemy declares everything in TypeScript, including
resources the button does not create (Artifacts namespaces, the AI Gateway,
Access applications). Path B is the closest thing: a fork, two secrets and one
click.

## When something fails

| Message                                              | Fix                                                                                                             |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The image build failed                               | The lines above the message say why. Run the command again: it starts a new build.                              |
| R2 is not turned on                                  | Dashboard > R2 > Get started, then run `setup` again.                                                           |
| A Containers or Artifacts error that names your plan | Move the account to Workers Paid.                                                                               |
| Authentication error (10000) during the deploy       | The token lacks a permission from the table above.                                                              |
| The app says "That claim code was not accepted"      | Use the code from `.env` (`FARSTEP_CLAIM_CODE`) or the repo secret.                                             |
| A custom domain error during the deploy              | The hostname has a DNS record already, its zone is in another account, or the token lacks the Zone permissions. |
| The app asks for an owner token on a new deploy      | Someone claimed it before the claim code was set. Destroy and deploy again with `setup`.                        |
