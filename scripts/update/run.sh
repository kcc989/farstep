#!/bin/bash
# An update from the app: the setup of the new version, in a temporary container in the owner's
# Cloudflare account. packages/server/src/builder/update.sh of the version BEFORE this one starts it,
# so keep reading what that one gives: /build/settings (the copy's .env), FARSTEP_REPOSITORY,
# FARSTEP_BRANCH, FARSTEP_VERSION, FARSTEP_VERSION_AT, FARSTEP_STAGE and UPDATE_TOKEN.
# Lines that start with "STEP " are shown to the person.
set -euo pipefail

cd /build/farstep
install -m 600 /build/settings .env

# Only the setup gets the sign-in, not the install scripts of packages.
token=$UPDATE_TOKEN
unset UPDATE_TOKEN

echo "STEP Installing the packages"
mkdir -p /build/bun
node -e '
const version = /^bun@([\d.]+)$/.exec(require("/build/farstep/package.json").packageManager)[1];
const url = `https://registry.npmjs.org/@oven/bun-linux-x64-baseline/-/bun-linux-x64-baseline-${version}.tgz`;
fetch(url).then(async (response) => {
  if (!response.ok) throw new Error(`npm answered HTTP ${response.status} for ${url}`);
  require("node:fs").writeFileSync("/build/bun.tgz", Buffer.from(await response.arrayBuffer()));
}).catch((error) => { console.error(String(error)); process.exit(1); });
'
tar -xzf /build/bun.tgz -C /build/bun --strip-components=1
ln -sf bun /build/bun/bin/bunx
export PATH="/build/bun/bin:$PATH"
bun install --frozen-lockfile

export CI=true FARSTEP_STEPS=1 FARSTEP_SETUP_COMMAND="the update"
CLOUDFLARE_API_TOKEN=$token bun scripts/setup.ts --stage "$FARSTEP_STAGE" --yes
