# Connect Cloudflare (OAuth)

One sign-in gives Farstep what it needs on Cloudflare: deploys of projects, and the usage
behind the cost on the Usage page.

## How it works

1. An admin presses **Connect Cloudflare**. The Api makes a one-time key and a PKCE verifier,
   and keeps both for 15 minutes.
2. Cloudflare asks the person to approve the scopes, and returns to
   `https://docs.farstep.dev/oauth/cloudflare/`. Cloudflare allows a fixed list of return
   addresses only, so all copies of Farstep share this page (`packages/docs/src/pages/oauth`).
3. `state` holds the one-time key and the origin of that Farstep's Api. The page shows the
   origin. When the person presses Continue, it goes to `/cloudflare/callback` there.
4. The Api trades the code and the verifier for tokens, and the `Owner` DO keeps them sealed.
   It refreshes the access token under a lock, because a refresh token works once.

A token that was pasted before this sign-in existed still deploys. It has no usage access.

## The client on Cloudflare

All copies of Farstep use one OAuth client. The owner of `farstep.dev` makes it in
**Manage Account > OAuth clients**:

| Field                       | Value                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Response type               | `code`                                                                                                                                                             |
| Grant types                 | `authorization_code`, `refresh_token`                                                                                                                              |
| Token authentication method | `none` (PKCE)                                                                                                                                                      |
| Redirect URL                | `https://docs.farstep.dev/oauth/cloudflare/`, with the slash at the end                                                                                            |
| Client URL                  | `https://docs.farstep.dev`                                                                                                                                         |
| Required scope              | `account-settings.read`                                                                                                                                            |
| Optional scopes             | `account-analytics.read`, `workers-scripts.write`, `workers-kv-storage.write`, `workers-r2.write`, `d1.write`, `queues.write`, `workers-routes.write`, `zone.read` |

The scopes are `SCOPES` in `packages/server/src/lib/CloudflareSignIn.ts`. Change both together.

A new client is private: only members of its account can approve it. Test it that way. Then
verify the domain and make the client public. That cannot be undone.

Set the client ID as `FARSTEP_CLOUDFLARE_CLIENT_ID` (a repo variable for CI, or `.env`). It is
not a secret.
