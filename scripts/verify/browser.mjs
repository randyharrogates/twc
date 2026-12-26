// Finds a Chromium for the pinned Playwright: its own build, else the one a
// cloud machine ships. CHROMIUM_PATH overrides both.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export function findChromium() {
  const candidates = [process.env.CHROMIUM_PATH, chromium.executablePath(), '/opt/pw-browsers/chromium'];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = findChromium();
  if (!found) {
    console.error('No Chromium. On your own machine: npx playwright install chromium');
    process.exit(1);
  }
  console.log(`[setup] chromium: ${found}`);
}
