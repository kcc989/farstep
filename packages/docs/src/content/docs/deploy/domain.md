---
title: Your own domain
description: Serve Farstep on your own hostname in place of workers.dev.
---

The domain must already be in the same Cloudflare account. If you deploy with an API token, it needs the three [Zone permissions](/start/deploy/#api-token-permissions).

| Setting              | What it does                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `FARSTEP_DOMAIN`     | The address where you open the app, such as `farstep.example.com`                                                        |
| `FARSTEP_API_DOMAIN` | Optional. The server's own address, such as `api.farstep.example.com`. GitHub, Linear, MCP sign-ins and the apps use it. |

Use hostnames that have no DNS record yet. Cloudflare makes the record and the certificate.

- **From your machine**: run `npx farstep` and answer the question about your domain. To change it later, edit `~/.farstep/copies/<name>/.env` and run `npx farstep update`.
- **From a fork**: add the settings as repository variables and run the CI workflow.

A new certificate can take a few minutes. The workers.dev addresses continue to work.

## After you change the domain

- Open the new address and press **Use my sign-in from** your old one. Then add a new passkey there.
- If you set or changed `FARSTEP_API_DOMAIN`, open **Settings > Tools**. Press **Refresh** for GitHub. For Linear, copy the new addresses into your Linear application.

If you remove the setting, the domain stays connected. Disconnect it in the Cloudflare dashboard, in the Worker's **Settings > Domains & Routes**.
