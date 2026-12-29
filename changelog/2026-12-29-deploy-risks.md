New: A check before the merge finds deploys that would fail or delete data

When a change has a preview, Farstep compares it with what is live now. The new check "Deploy risks" fails when the deploy after the merge would fail on its Durable Objects or delete their data, and when your Cloudflare token lacks a permission that the deploy asked for. The thread corrects what it can, and tells you what only you can do. Agents are also told when the preview did not deploy, so "passed" no longer hides it.
