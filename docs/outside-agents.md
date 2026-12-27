# Outside agents

An agent outside Farstep, such as Claude Code on a laptop, can give work to projects here and read what
came of it. Each deployment is an MCP server at `/mcp` and the OAuth server for that address. There is
no central one.

| Part                                       | Where                                                         |
| ------------------------------------------ | ------------------------------------------------------------- |
| Paths, and what the consent page exchanges | `contract/OutsideAgent.ts`                                    |
| Registration, codes and tokens             | `lib/OutsideAgents.ts`, stored in `Users`                     |
| The routes                                 | `outsideRoute`, `consentRoute` and `outsideMcp` in `Api.ts`   |
| The tools                                  | `lib/OutsideMcp.ts`                                           |
| The limits, and who started a thread       | `outsideStart`, `outsideSend` in `Project.ts`                 |
| The page that asks the person              | `components/ConnectAgent.ts` (web only: the browser opens it) |
| Settings > Account > Outside agents        | `components/OutsideAgents.ts`, `native/mac/src/ui/account.rs` |

## Signing in

1. `/mcp` answers 401 and names `/.well-known/oauth-protected-resource/mcp`, which names the OAuth server.
2. The agent registers itself at `/oauth/register`. Anyone can, so nothing is stored: the client id is
   the registration, signed by this deployment.
3. `/oauth/authorize` sends the browser to `/connect-agent` in the web app. The person signs in there if
   needed, picks the projects and presses Connect.
4. The agent trades the code for tokens at `/oauth/token`, with PKCE (S256 only).

An access token holds for one hour, a refresh token for 90 days. Each refresh gives a new pair. A refresh
token that comes again more than a minute after its use counts as stolen, and disconnects the agent.
`/oauth/revoke` lets an agent sign itself out.

A request to authorize that is not right shows text and never sends the browser on. As anyone can
register, each deployment would else be a link to any site.

The agent chooses its own name, and nobody checks it. So the page says where the access goes: a host, or
an app on this device.

## What it can reach

- Only `/mcp`. Its tokens are in tables of their own and are no device tokens, and a device token does not
  open `/mcp`.
- Only the projects that the person picked, and only while they are open to that person. Both are
  checked at each call. A change in the settings works at once, and so does Disconnect.
- Tools: `list_projects`, `list_threads`, `read_thread`, `start_thread`, `send_message` and `stop_thread`
  (only for a thread that it started). None merges, deploys, answers a card or changes a setting.
- Limits: 5 starts in 15 minutes and 30 messages an hour in each project. Its starts count in the 60
  an hour of the project. The same start again within 10 minutes gives the same thread.

## Its words are not the owner's

Each message has the source `outside`, and `fromOutside` puts a line above it that says so to the agent
that reads it. The checks that look for the owner's yes (`MergeWords`, `SettingWords`, `AutoMode`) count
only entries without `relayed`. A message from outside does not answer an open question.

The merge rule of the project still holds. If it merges finished work by itself, it does so for a thread
that an outside agent started.

## Not there

- A sign-in without a browser, for a machine with no person.
- Client ID Metadata Documents. Clients register themselves.
