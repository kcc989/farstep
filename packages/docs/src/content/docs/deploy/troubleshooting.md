---
title: Troubleshooting
description: Fix a deploy that fails, a sign-in that does not work, or a thread that stops.
---

## Deploy

| Message                                              | What to do                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The image build failed                               | Run `npx farstep` again: it starts a new build. If it fails again, the lines above the message say why.      |
| This account already has a Farstep named …           | Choose another name with `npx farstep --name <name>`, or [update](/deploy/update/) the copy you have.        |
| R2 is not turned on                                  | In the dashboard, open **R2 > Get started**. Then run the setup again.                                       |
| A Containers or Artifacts error that names your plan | Move the account to Workers Paid.                                                                            |
| Authentication error (10000)                         | The token does not have a [permission it needs](/start/deploy/#api-token-permissions).                       |
| A custom domain error                                | The hostname has a DNS record already, its zone is in another account, or the token has no Zone permissions. |

## Sign-in to Farstep

| Problem                                       | What to do                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "That claim code was not accepted"            | Use the code in `~/.farstep/copies/<name>/.env` (`FARSTEP_CLAIM_CODE`), or the secret of the environment `prod` in a fork.                                                                                                                                                                                                |
| A new deployment asks for a token, not a code | It was claimed before the claim code was set. [Remove it](/deploy/update/#remove) and deploy again with the setup.                                                                                                                                                                                                        |
| A passkey does not work after a domain change | Sign in another way, then add a new passkey on the new address.                                                                                                                                                                                                                                                           |
| "This web address is new to Farstep"          | Set the address as [`FARSTEP_DOMAIN`](/deploy/domain/) and deploy, or sign in there once with a device token.                                                                                                                                                                                                             |
| You cannot sign in on a new phone             | With Cloudflare Access, press [Continue with Cloudflare](/deploy/access/#sign-in-once). If that button is not there, turn it on in **Settings > Account** on a device that is signed in. Without Access, make a token there in **Settings > Account > Signed in on** and paste it on the phone. Then add a passkey there. |
| You lost all your devices                     | Ask an admin for a **New sign-in link** in **Settings > Team**.                                                                                                                                                                                                                                                           |

## Threads

| Problem                                        | What to do                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| "Sign in to Claude again", or another provider | Sign in from the card. The thread continues where it stopped.                                           |
| The agent cannot reach a host                  | Allow the host in the project chat. See [Network access](/agents/environments/#network-access).         |
| The agent cannot push to GitHub                | Install the App on that repository, and check **Change GitHub** in [Agent controls](/agents/controls/). |
| Tests fail because a tool is missing           | Ask in the project chat to add it to the [setup script](/agents/environments/#setup-script).            |
| Every new thread is slow to start              | Check that the setup script ends within five minutes. A longer script is not cached.                    |
| The agent forgets what you said earlier        | The context is almost full. Use `/compact`, or start a new thread.                                      |

## ChatGPT shows no device code page

Turn on device code sign-in in ChatGPT, under **Settings > Security**, then press **Connect** again.

## Get help

Open an [issue on GitHub](https://github.com/kcc989/farstep/issues). Say what you did, what you expected and what happened. Do not include tokens or keys.
