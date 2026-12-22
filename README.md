# Farstep

A cloud-agent platform on Cloudflare: one orchestrator thread per project, worker
threads that each own a workspace, a branch and a PR, and four run modes for model
credentials. The user docs are in `packages/docs`; see `docs/` for the design.

## Deploy your own

Run your own copy on your own Cloudflare account (Workers Paid plan):

```sh
npx farstep       # signs in to Cloudflare in the browser, deploys, prints your claim link
```

No terminal? [Fork the repo](https://github.com/kcc989/farstep/fork) and let GitHub Actions deploy it. See
[docs/self-host.md](docs/self-host.md) for both paths, the token permissions
and what it costs.

## Develop

```sh
bun install
bun run check     # format, lint (anti-slop rules are errors), types, stack check, tests
bun run deploy    # alchemy deploy (needs Cloudflare credentials)
```

Stack: TypeScript strict, Effect 4, Effect RPC, Effect UI, Alchemy v2, oxlint, oxfmt.

## Packages

- `packages/contract`: the one RPC contract (Effect Schema + Effect RPC)
- `packages/server`: Api Worker and Durable Objects (threads, projects, credentials, owner)
- `packages/web`: the Effect UI client (also installable as an app)
- `packages/shell`: Tauri shell for desktop and mobile, loading the web build
- `native/mac`: the native Mac app in Rust with Rune (Casey's one exception to TypeScript and Effect UI; contract and tokens are generated from the TypeScript sources)
- `packages/cli`: a second client on the same contract
- `packages/install`: the `farstep` npm package (`npx farstep`): install, update and remove a copy
- `packages/docs`: the user docs site (Astro Starlight), deployed on its own with `bun run --cwd packages/docs deploy`
- `packages/design`: design tokens, the only place colors and type live

## First use

Open the claim link that the install printed (or the web URL and paste the
claim code). That claims the deployment and keeps an owner token on that
device (Settings shows it, for your other devices). Then sign in
to each credential under Settings and create a project.

See `docs/acceptance.md` for the acceptance checks.

## License

[Apache 2.0](LICENSE). [NOTICE](NOTICE) lists the work by others in this repository.
