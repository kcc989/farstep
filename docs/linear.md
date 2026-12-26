# Linear integration

Agents work in Linear as a Linear OAuth app that each deployment makes for itself
(`actor=app`): in Linear they show up as the app, and people can mention the app or
delegate an issue to it to start a thread.

## Set up

1. Settings > Tools > Linear shows a callback URL and a webhook URL.
2. In Linear, open Settings > API > OAuth applications > New (Linear workspace
   admins only). Give it a name people will mention (for example Farstep), paste the
   callback URL under Callback URLs.
3. Turn on Webhooks, paste the webhook URL, and tick **Agent session events** (and
   **App events**, so revoking the app reaches Farstep). Create the app.
4. Paste the client ID, client secret and webhook signing secret into Farstep and
   press **Save app**. The signing secret is optional; without it nothing starts
   from Linear.
5. Press **Connect Linear**, then **Continue in Linear**, and approve the app for
   the workspace. Linear sends you back; the workspace shows in Settings.
6. Optional: pick the project where your mentions and delegations start threads
   (your first project otherwise). Each person picks their own; a Linear user is
   matched to a person here by email address.

The Api paths `/linear/*` stay open behind Cloudflare Access (the single-use
OAuth state and the webhook signature are the checks).

The URLs name the Api's address. After a move to a new domain
(`FARSTEP_API_DOMAIN`), Settings shows the new callback and webhook URLs: edit
the app in Linear (Settings > API), paste them, and press **I changed them**.
Linear has no API to change them for you.

## How it works

- Scopes: `read`, `write`, `app:assignable`, `app:mentionable`. The client secret,
  webhook secret, access token and refresh token are sealed in the Owner Durable
  Object. Access tokens last 24 hours; the Api and Project refresh them 5 minutes
  early (Linear gives the old refresh token a 30 minute grace, so two refreshes at
  once are safe).
- Agents get the built-in MCP server `linear`: the MCP gateway forwards it to
  Linear's own server (`https://mcp.linear.app/mcp`) with the app's token. The name
  `linear` is reserved for MCP connections.
- Containers get `LINEAR_API_KEY=farstep-egress`. A request to `api.linear.app`
  with that placeholder in `Authorization` gets the real token from Egress, and
  `api.linear.app` is reachable from every network policy while Linear is connected.
- Agent controls: **Read Linear** (`linear`) off hides the server and sends API
  requests without a token. **Change Linear** (`linear_write`) not allowed refuses
  MCP tools that are not `get_`/`list_`/`search_`/`fetch_`/`read_`/`find_` (as a tool error) and GraphQL
  mutations (403), except `agentActivityCreate`/`agentSessionUpdate`, which only
  report on the agent's own session. Without a rule, both are allowed;
  an "ask" rule refuses writes, as for GitHub.
- Webhooks (`Linear-Signature`, HMAC-SHA256 hex of the body; deliveries older than
  a minute are refused):
  - Agent session `created`: Farstep posts a thought within seconds, starts a
    worker thread with Linear's prompt context (in a conversation project, the
    next message), and links the session to the thread.
  - `prompted`: the follow-up goes to the same thread; the stop signal stops it.
  - When the thread stops for the owner, its report (or the question) goes back
    to the session as a response, error or elicitation.
  - `OAuthApp` `revoked`: Farstep signs out of the workspace.
