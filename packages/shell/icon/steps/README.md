# The logo before the groove

Farstep used this logo until 2026-12-24: one flat shape in Forest, with no groove and no second green.
The files stay here so that we can go back to it. No build reads them.

To go back:

1. Copy `mark.svg` and `mac.svg` to `packages/shell/icon`.
2. Copy `icon.svg`, `icon-maskable.svg` and `favicon.svg` to `packages/web/public`. Copy
   `favicon.svg` to `packages/docs/public` and `packages/site/public` too.
3. Copy `share.png` to `packages/site/public`.
4. In `packages/web/src/ui/Icons.ts` and `packages/site/src/app/Mark.astro`, draw the one path of
   `in-app.svg` in `var(--primary)`. In `native/mac/src/ui/parts.rs`, `mark` draws it in `p.primary`.
5. Run `bun scripts/native-gen.ts`, then `bun run icons` in `packages/shell`. Copy
   `packages/web/public/apple-touch-icon.png` to `packages/site/public`.
