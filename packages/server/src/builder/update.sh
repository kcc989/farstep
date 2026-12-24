#!/bin/bash
# The first part of an update from the app (lib/Updates.ts), in the temporary container. It only
# gets the code of the new version, whose own scripts/update/run.sh does the rest.
set -euo pipefail

echo "STEP Getting the new version"
mkdir -p /build/farstep
node -e '
const [url, file] = process.argv.slice(1);
fetch(url).then(async (response) => {
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status} for ${url}`);
  require("node:fs").writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}).catch((error) => { console.error(String(error)); process.exit(1); });
' "https://codeload.github.com/$FARSTEP_REPOSITORY/tar.gz/$FARSTEP_VERSION" /build/code.tgz
tar -xzf /build/code.tgz -C /build/farstep --strip-components=1
exec bash /build/farstep/scripts/update/run.sh
