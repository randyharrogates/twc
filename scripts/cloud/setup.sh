#!/usr/bin/env bash
# Prepares a fresh Claude Code cloud machine for this repo's install, checks and
# tests. Run by the SessionStart hook in .claude/settings.json. Safe to run twice.
set -euo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

step() {
  local name="$1" start=$SECONDS
  shift
  "$@"
  echo "[setup] ${name}: $((SECONDS - start))s"
}

check_node() {
  # Vite 8 needs Node 20.19+ or 22.12+.
  node -e '
    const [a, b] = process.versions.node.split(".").map(Number);
    if (!((a === 20 && b >= 19) || (a === 22 && b >= 12) || a > 22)) {
      console.error(`[setup] Node ${process.versions.node} is too old for Vite 8.`);
      process.exit(1);
    }'
}

# npm checks every downloaded package against the sha512 in package-lock.json.
# The stamp makes a second run on an unchanged lock file do nothing.
install_deps() {
  local stamp=node_modules/.cloud-setup-lock
  local want
  want="$(sha256sum package-lock.json | cut -d' ' -f1)"
  if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then
    echo "[setup] dependencies already match package-lock.json"
    return
  fi
  npm ci --no-audit --no-fund
  echo "$want" > "$stamp"
}

# The browser is preinstalled on cloud machines; nothing is downloaded here.
check_browser() {
  node scripts/verify/browser.mjs ||
    echo "[setup] warning: no Chromium found, so 'npm run verify' will not run."
}

step "node version" check_node
step "npm packages" install_deps
step "browser" check_browser
echo "[setup] done in ${SECONDS}s"
