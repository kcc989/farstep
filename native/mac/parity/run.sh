#!/usr/bin/env bash
# Pixel parity: renders every main screen of the web app (in Chromium) and of this app
# (Rune, headless) at 1280x820, light and dark, against the dev Api's sample data, then
# diffs each pair. Writes web-*.png, native-*.png and diff-*.png to parity/out and a
# summary to parity/out/report.txt.
#
# Needs: bun, node with Playwright (npx playwright install chromium), and from the repo root
#   FARSTEP_DEV_TOKEN=devtoken bun scripts/dev-api.ts
#   VITE_API_URL=http://localhost:8787 bunx vite --port 5173   (in packages/web)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=parity/out
WEB=${WEB_URL:-http://localhost:5173}
mkdir -p "$OUT"
cargo build --quiet --bins

# scene name, web path
SCREENS=(
  "home /"
  "projects /projects"
  "chat /p/proj_farstep"
  "thread /p/proj_farstep/t/thr_safari"
  "memory /settings/memory"
  "app-general /settings/general"
  "account /settings/account"
  "team /settings/team"
  "tools /settings/tools"
  "automations /p/proj_farstep/automations"
  "review-agents /p/proj_farstep/review-agents"
  "general /p/proj_farstep/settings"
  "project-memory /p/proj_farstep/memory"
  "environment /p/proj_farstep/environment"
  "plugins /plugins/connections"
  "plugins-skills /plugins/skills"
  "plugins-hooks /plugins/plugins"
  "project-plugins /p/proj_farstep/plugins/connections"
  "project-skills /p/proj_farstep/plugins/skills"
  "project-changes /p/proj_farstep/plugins/changes"
  "advanced /p/proj_farstep/advanced"
  "controls /p/proj_farstep/controls"
  "approval /p/proj_farstep/t/thr_perm"
  "models /settings/models"
  "usage /settings/usage"
  "preferences /settings/preferences"
  "conversation /c/chat_safari"
)

node - "$WEB" "$OUT" "${SCREENS[@]}" <<'JS'
const { chromium } = require("playwright");
const [web, out, ...screens] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch();
  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: theme });
    await context.addInitScript(() => localStorage.setItem("farstep.token", "devtoken"));
    // Freeze the spinners and progress lines, which Rune draws still.
    await context.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "*,*::after{animation-play-state:paused!important;animation-delay:0s!important}";
      document.head.append(style);
    }));
    const page = await context.newPage();
    for (const screen of screens) {
      const [name, path] = screen.split(" ");
      await page.goto(web + path);
      await page.waitForTimeout(2000);
      await page.mouse.move(0, 819);
      await page.screenshot({ path: `${out}/web-${name}-${theme}.png` });
    }
    await context.close();
  }
  await browser.close();
})();
JS

: > "$OUT/report.txt"
for screen in "${SCREENS[@]}"; do
  name=${screen%% *}
  for theme in light dark; do
    ./target/debug/farstep-mac --scene "$name" --theme "$theme" --size 1280x820 --scale 1 \
      --snap "$OUT/native-$name-$theme.png" > /dev/null 2>&1
    result=$(./target/debug/pixdiff "$OUT/web-$name-$theme.png" "$OUT/native-$name-$theme.png" "$OUT/diff-$name-$theme.png")
    echo "$name $theme: $result" | tee -a "$OUT/report.txt"
  done
done
