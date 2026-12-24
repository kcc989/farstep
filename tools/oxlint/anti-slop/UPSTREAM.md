# anti-slop provenance

- Source: https://github.com/dmmulroy/anti-slop
- Commit: 63dbb09f73438e550a6991dc6d778f979ffbf183
- Copied from: `skills/install-anti-slop/assets/anti-slop/` by the bundled `install.mjs`
- To update: the skill `skills/install-anti-slop` of the source, which is not kept here
- Installed entry points: `index.ts` (generic rules), `effect/index.ts` (Effect rule group)
- Dependencies: `oxlint` and `@oxlint/plugins` pinned to the same exact version (1.98.0)
- Intentional deviations: none. All generic and Effect rules are `error`.
- Note: upstream README now recommends `cloudflare/oxlint-config`. The project spec
  requires anti-slop, so it stays.
